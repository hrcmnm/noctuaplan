import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'

/** Every test fails on a console error, an uncaught error or an off-site request. */
export const test = base.extend<{ hygiene: void }>({
  hygiene: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = []
      page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`))
      page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`))
      page.on('request', (r) => {
        if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(baseURL!).origin) problems.push(`external request: ${r.url()}`)
      })
      await use()
      expect(problems).toEqual([])
    },
    { auto: true },
  ],
})
export { expect }

export interface SavedTask {
  id: string
  parent_id?: string
  name: string
  start?: string
  end?: string
  baseline_start?: string
}

export const readProject = async (slug: string) => {
  const text = await readFile(`/data/projects/${slug}.yaml`, 'utf8')
  return { text, tasks: (parse(text) as { tasks: SavedTask[] }).tasks }
}

export const row = (page: Page, name: string): Locator => page.locator('.line').filter({ has: page.locator('.col-name', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) })
export const cell = (page: Page, name: string, column: string) => row(page, name).locator(`.col-${column}`)
export const bar = (page: Page, name: string) => page.locator(`g.bar[data-task="${name}"]`)
export const saved = (page: Page) => expect(page.getByRole('status')).toHaveText('Saved')

/** A fixed plan starting on Monday 2027-01-04: Design > Build are critical, Docs has slack. */
const plan = (name: string) => `schema_version: 1
project:
  name: ${name}
  start_date: "2027-01-04"
  currency: €
  calendar: {workdays: [mon, tue, wed, thu, fri]}
tasks:
  - {id: phase, name: Phase}
  - {id: design, parent_id: phase, name: Design, duration: 2, notes: "Line one, with a comma"}
  - {id: build, parent_id: phase, name: Build, duration: 3, predecessors: [{id: design}]}
  - {id: docs, parent_id: phase, name: Docs, duration: 1, assignee: Ann, status: in_progress}
`

/** Imports the plan through the sidebar and waits until it is on screen. */
export async function loadPlan(page: Page, name: string) {
  await page.clock.setFixedTime(new Date('2027-01-04T12:00:00Z'))
  await page.goto('/')
  await expect(page.getByRole('application', { name: 'Task sheet' })).toBeVisible()
  await page.locator('nav input[type=file]').setInputFiles({ name: 'plan.yaml', mimeType: 'application/yaml', buffer: Buffer.from(plan(name)) })
  const slug = name.toLowerCase().replaceAll(' ', '-')
  await expect(page).toHaveURL(new RegExp(`#${slug}$`))
  await expect(cell(page, 'Build', 'start')).toHaveText('2027-01-06')
  return slug
}

/** Drags a task bar sideways by whole days on the day-zoom timeline. */
export async function dragBar(page: Page, name: string, days: number) {
  const box = (await bar(page, name).locator('rect.task').boundingBox())!
  const x = box.x + 10
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + days * 28, y, { steps: 8 })
  await page.mouse.up()
}

export interface SavedFile {
  name: string
  text: string
}

export async function mockSaveFilePicker(page: Page) {
  await page.addInitScript(() => {
    const state = window as unknown as {
      __noctuaplanSaved: { name: string; text: string }[]
      showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<{
        createWritable(): Promise<{ write(data: string | Blob): Promise<void>; close(): Promise<void> }>
      }>
    }
    state.__noctuaplanSaved = []
    state.showSaveFilePicker = async (options) => ({
      createWritable: async () => ({
        write: async (data) => {
          state.__noctuaplanSaved.push({ name: options?.suggestedName ?? '', text: typeof data === 'string' ? data : await data.text() })
        },
        close: async () => {},
      }),
    })
  })
}

export const savedFiles = (page: Page) =>
  page.evaluate(() => (window as unknown as { __noctuaplanSaved: { name: string; text: string }[] }).__noctuaplanSaved)

export async function exportProject(page: Page, format: RegExp): Promise<SavedFile> {
  await page.getByRole('button', { name: 'Export project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: format }).check()
  await dialog.getByRole('button', { name: 'Export' }).click()
  await expect.poll(async () => (await savedFiles(page)).length).toBeGreaterThan(0)
  return (await savedFiles(page)).at(-1)!
}
