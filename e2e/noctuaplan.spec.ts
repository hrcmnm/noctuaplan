import { bar, cell, dragBar, expect, exportProject, mockSaveFilePicker, loadPlan, readProject, row, saved, test } from './fixtures'

test('first boot seeds the sample, and new work survives a reload and is on disk', async ({ page }) => {
  expect((await readProject('sample-project')).tasks.length).toBeGreaterThan(20)

  await page.goto('/')
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('Boot check')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(page).toHaveURL(/#boot-check$/)

  const sheet = page.getByRole('application', { name: 'Task sheet' })
  const editor = sheet.locator('.editor input')
  for (const [name, indents] of [['Alpha', 0], ['Beta', 1], ['Gamma', 1]] as const) {
    await page.getByRole('button', { name: 'Add task' }).click()
    await editor.fill(name)
    await editor.press('Enter')
    for (let i = 0; i < indents; i++) await sheet.press('Tab')
  }
  const expected = [['1', 'Alpha'], ['1.1', 'Beta'], ['1.1.1', 'Gamma']]
  const onScreen = () => page.locator('.line').evaluateAll((rows) => rows.map((r) => ['.col-wbs', '.col-name'].map((c) => r.querySelector(c)!.textContent!.trim())))
  await expect.poll(onScreen).toEqual(expected)
  await saved(page)

  await page.reload()
  await expect.poll(onScreen).toEqual(expected)
  const [alpha, beta, gamma] = (await readProject('boot-check')).tasks
  expect([alpha.name, beta.name, gamma.name]).toEqual(['Alpha', 'Beta', 'Gamma'])
  expect([alpha.parent_id, beta.parent_id, gamma.parent_id]).toEqual([undefined, alpha.id, beta.id])
})

test('dragging a bar moves the task and its successor, and the critical path is highlighted', async ({ page }) => {
  const slug = await loadPlan(page, 'Drag check')
  const successor = async () => (await bar(page, 'Build').locator('rect.task').boundingBox())!.x
  const before = await successor()

  await dragBar(page, 'Design', 3)
  await expect(cell(page, 'Design', 'start')).toHaveText('2027-01-07')
  await expect(cell(page, 'Design', 'end')).toHaveText('2027-01-08')
  await expect(cell(page, 'Build', 'start')).toHaveText('2027-01-11')
  // Wednesday 6 to Monday 11 is five calendar days of 28 px.
  expect((await successor()) - before).toBeCloseTo(5 * 28, 0)
  await saved(page)
  expect((await readProject(slug)).tasks.map((t) => t.start)).toEqual([undefined, '2027-01-07', '2027-01-11', '2027-01-04'])

  await expect(page.locator('g.bar.critical')).toHaveCount(0)
  await page.getByRole('checkbox', { name: 'Highlight Critical Path' }).check()
  await expect(bar(page, 'Design')).toHaveClass(/critical/)
  await expect(bar(page, 'Build')).toHaveClass(/critical/)
  await expect(bar(page, 'Docs')).not.toHaveClass(/critical/)
  await expect(page.locator('g.link.critical')).toHaveCount(1)
  await expect(row(page, 'Build')).toHaveClass(/critical/)
})

test('a baseline stays put when a task moves, and Ctrl+Z restores everything', async ({ page }) => {
  const slug = await loadPlan(page, 'Baseline check')
  await expect(page.locator('rect.baseline')).toHaveCount(0)
  await page.getByRole('button', { name: 'Set baseline' }).click()
  await expect(page.locator('rect.baseline')).toHaveCount(4)
  await saved(page)
  const original = (await readProject(slug)).text

  // One baseline per row, in row order: Design is the second.
  const baseline = page.locator('rect.baseline').nth(1)
  const [baselineX, barX] = [await baseline.getAttribute('x'), (await bar(page, 'Design').locator('rect.task').getAttribute('x'))!]
  await dragBar(page, 'Design', 2)
  await expect(cell(page, 'Design', 'start')).toHaveText('2027-01-06')
  await expect(cell(page, 'Design', 'baseline_start')).toHaveText('2027-01-04')
  await expect(baseline).toHaveAttribute('x', baselineX!)
  await expect(bar(page, 'Design').locator('rect.task')).toHaveAttribute('x', String(Number(barX) + 2 * 28))
  await saved(page)
  expect((await readProject(slug)).text).not.toBe(original)

  await page.keyboard.press('Control+z')
  await expect(cell(page, 'Design', 'start')).toHaveText('2027-01-04')
  await expect(cell(page, 'Build', 'start')).toHaveText('2027-01-06')
  await saved(page)
  await expect.poll(async () => (await readProject(slug)).text).toBe(original)
})

test('zoom slider, presets, buttons and Ctrl+wheel over the Gantt scale the timeline continuously', async ({ page }) => {
  await loadPlan(page, 'Zoom check')
  const percent = page.locator('.zoom-level')
  const preset = page.getByRole('combobox', { name: 'Zoom preset' })
  await expect(percent).toHaveText('100%')
  await expect(preset).toHaveValue('day')
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await expect(percent).toHaveText('80%')
  await expect(preset).toHaveValue('custom')
  await preset.selectOption('week')
  await expect(percent).toHaveText('36%')
  await preset.selectOption('year')
  await expect(percent).toHaveText('4%')
  await preset.selectOption('day')
  await expect(percent).toHaveText('100%')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(percent).toHaveText('125%')
  await preset.selectOption('day')

  const box = (await page.locator('.pane.gantt').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 120)
  await page.keyboard.up('Control')
  await expect(percent).not.toHaveText('100%')
})

test('Export HTML saves an interactive self-contained report', async ({ page }) => {
  await mockSaveFilePicker(page)
  const slug = await loadPlan(page, 'HTML report')
  const file = await exportProject(page, /HTML report/)
  expect(file.name).toBe(`${slug}.html`)
  const html = file.text
  expect(html).toContain('<title>HTML report · NoctuaPlan</title>')
  expect(html).toContain('id="noctuaplan-data"')
  expect(html).not.toMatch(/<script[^>]+src=/)

  const viewer = await page.context().newPage()
  await viewer.setContent(html)
  await expect(viewer.locator('table.grid tbody tr')).toHaveCount(4)
  await expect(viewer.locator('svg.gantt g.bar[data-task="Design"]')).toHaveCount(1)

  await viewer.getByRole('button', { name: 'Grid Only' }).click()
  await expect(viewer.locator('#workspace')).toHaveClass(/view-grid/)

  await viewer.locator('tr[data-id="design"] [data-notes]').click()
  await expect(viewer.locator('#notes-drawer')).toBeVisible()
  await expect(viewer.locator('#notes-body')).toContainText('Line one, with a comma')
  await viewer.locator('#close-notes').click()
  await expect(viewer.locator('#notes-drawer')).toBeHidden()

  await viewer.getByRole('checkbox', { name: 'Highlight Critical Path' }).check()
  await expect(viewer.locator('svg.gantt g.bar[data-task="Design"]')).toHaveClass(/critical/)
  await viewer.getByRole('button', { name: 'Zoom out' }).click()
  await expect(viewer.locator('#zoom-level')).toHaveText('80%')
  await viewer.getByRole('searchbox', { name: 'Filter tasks' }).fill('Build')
  await expect(viewer.locator('table.grid tbody tr')).toHaveCount(2)
  await viewer.close()
})

test('Export project saves exactly the file on disk', async ({ page }) => {
  await mockSaveFilePicker(page)
  const slug = await loadPlan(page, 'Export check')
  const file = await exportProject(page, /Project file/)
  expect(file.name).toBe(`${slug}.yaml`)
  expect(file.text).toBe((await readProject(slug)).text)
})

for (const [theme, background] of [['dark', 'rgb(30, 30, 30)'], ['light', 'rgb(255, 255, 255)']]) {
  test(`the ${theme} theme works through every panel without console errors`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('noctuaplan.theme', value), theme)
    await loadPlan(page, `Theme ${theme}`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.locator('body')).toHaveCSS('background-color', background)

    await page.getByRole('checkbox', { name: 'Highlight Critical Path' }).check()
    for (const view of ['Grid Only', 'Gantt Only', 'Split View']) await page.getByRole('button', { name: view }).click()
    for (const value of ['0', '50', '100']) {
      await page.getByRole('slider', { name: 'Gantt zoom' }).evaluate((element, v) => {
        const input = element as HTMLInputElement
        input.value = v
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, value)
    }
    await page.getByRole('button', { name: 'Columns' }).click()
    await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
    await page.getByRole('button', { name: 'Project settings' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    await row(page, 'Design').getByRole('button', { name: 'Open notes' }).click()
    await expect(page.getByRole('textbox', { name: 'Notes in Markdown' })).toHaveValue('Line one, with a comma')
    await page.getByRole('button', { name: 'Preview' }).click()
    await expect(page.getByRole('complementary', { name: 'Task notes' }).getByText('Line one, with a comma')).toBeVisible()
  })
}
