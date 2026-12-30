import { dragBar, expect, loadPlan, readProject, test } from './fixtures'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FrameLocator, Locator, Page } from '@playwright/test'

const control = 'http://git:9000'
const password = 'correct-horse'
const httpURL = 'http://git:9000/httpcheck.git'
const sshURL = 'ssh://git@git:9001/sshcheck.git'
const privateKey = `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACC8kbpNWuq2mQPAUL/ZvRdoJLsa9TIbmA9t9aPLmM6UjgAAAJiv77wKr++8
CgAAAAtzc2gtZWQyNTUxOQAAACC8kbpNWuq2mQPAUL/ZvRdoJLsa9TIbmA9t9aPLmM6Ujg
AAAEAh4+4YU2PIi9oKL+W3x+s1SwFDM7ydIX3795mj4OMS7ryRuk1a6raZA8BQv9m9F2gk
uxr1MhuYD231o8uYzpSOAAAAEWUyZS1vcGVucGF0aC10ZXN0AQIDBA==
-----END OPENSSH PRIVATE KEY-----
`

async function gitControl(path: string, body?: unknown) {
  const res = await fetch(control + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new Error(`git control ${path}: ${res.status} ${await res.text()}`)
  const type = res.headers.get('content-type') ?? ''
  return type.includes('json') ? res.json() : res.text()
}

async function createRepo(name: string, mode?: string, format?: 'sha1' | 'sha256') {
  await gitControl('/control/create', { name, ...(mode ? { mode } : {}), ...(format ? { format } : {}) })
}

async function createRef(name: string, kind: 'branch' | 'tag' | 'annotated-tag', ref: string) {
  await gitControl('/control/ref', { name, kind, ref })
}

async function writeRemote(name: string, content: string, message: string) {
  await gitControl('/control/write', { name, path: 'project.yaml', content, message })
}

async function logMessages(name: string): Promise<string[]> {
  const text = (await gitControl(`/control/log?name=${encodeURIComponent(name)}`)) as string
  return text.trim().split('\n').filter(Boolean).map((line) => line.split('> ').slice(1).join('> '))
}

async function createVault(page: Page) {
  await page.getByRole('button', { name: 'Git Sync' }).click()
  const window = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Git Sync' }) })
  await expect(window.getByRole('heading', { name: 'Create a vault password' })).toBeVisible()
  await window.getByLabel('Password', { exact: true }).fill(password)
  await window.getByLabel('Repeat password').fill(password)
  await window.getByRole('button', { name: 'Create vault' }).click()
  await expect(window.locator('iframe[title="Git Sync"]')).toBeVisible()
}

function gitFrame(page: Page): FrameLocator {
  return page.frameLocator('iframe[title="Git Sync"]')
}

async function fillSettings(frame: FrameLocator, url: string) {
  await frame.locator('#url').fill(url)
  await frame.locator('#branch').fill('main')
  await frame.locator('#path').fill('project.yaml')
  await frame.locator('#author-name').fill('E2E Author')
  await frame.locator('#author-email').fill('e2e@example.com')
  await frame.locator('#message').fill('Update the e2e plan')
}

async function authenticate(frame: FrameLocator) {
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
  await frame.locator('#auth-user').fill('gituser')
  await frame.locator('#auth-pass').fill('gitpass')
  await frame.getByRole('button', { name: 'Retry' }).click()
}

test('git sync uses the encrypted vault, HTTP credential modal, conflict popup and three-way pull review', async ({ page }) => {
  await createRepo('httpcheck.git')
  const slug = await loadPlan(page, 'HTTP check')
  await createVault(page)
  const frame = gitFrame(page)
  await fillSettings(frame, httpURL)

  await frame.getByRole('button', { name: 'Push to git' }).click()
  await authenticate(frame)
  await expect(frame.locator('#outcome')).toContainText('Pushed', { timeout: 20000 })
  expect((await logMessages('httpcheck.git'))[0]).toBe('Update the e2e plan')

  const beforeConflict = (await readProject(slug)).text
  const changed = beforeConflict.replace('name: HTTP check', 'name: HTTP check remote')
  await writeRemote('httpcheck.git', changed, 'Remote edit')
  await frame.getByRole('button', { name: 'Push to git' }).click()
  const conflict = page.locator('dialog').filter({ hasText: 'The file in git has changes this project has not pulled' })
  await expect(conflict).toContainText('The file in git has changes this project has not pulled')
  await conflict.getByRole('button', { name: 'OK' }).click()
  expect((await logMessages('httpcheck.git'))[0]).toBe('Remote edit')

  // A cancel leaves both sides alone; overwrite applies the remote document in one undo step.
  await frame.getByRole('button', { name: 'Pull from git' }).click()
  await expect(page.getByRole('button', { name: 'Overwrite this project' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Import as new project' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pull rejected')
  expect((await readProject(slug)).text).toBe(beforeConflict)

  await frame.getByRole('button', { name: 'Pull from git' }).click()
  await page.getByRole('button', { name: 'Overwrite this project' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pull applied', { timeout: 20000 })
  expect((await readProject(slug)).text).toContain('name: HTTP check remote')

  // Import as a new project opens the imported copy and never modifies the original.
  const overwrittenOriginal = (await readProject(slug)).text
  const importedVersion = overwrittenOriginal.replace('name: HTTP check remote', 'name: HTTP imported copy')
  await writeRemote('httpcheck.git', importedVersion, 'Prepare import copy')
  await frame.getByRole('button', { name: 'Pull from git' }).click()
  await page.getByRole('button', { name: 'Import as new project' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pull imported', { timeout: 20000 })
  await expect(page).not.toHaveURL(new RegExp(`#${slug}$`))
  expect((await readProject(slug)).text).toBe(overwrittenOriginal)
  await page.getByRole('button', { name: 'Close plugin' }).click()
})

test('git sync uploads an SSH key through a real file chooser and trusts the host key', async ({ page }) => {
  await createRepo('sshcheck.git')
  const slug = await loadPlan(page, 'SSH check')
  void slug
  await page.getByRole('button', { name: 'Git Sync' }).click()
  const frame = gitFrame(page)
  await expect(frame.locator('#url')).toBeVisible()
  await fillSettings(frame, sshURL)

  const chooserEvent = page.waitForEvent('filechooser')
  await frame.getByRole('button', { name: 'Choose key file…' }).click()
  const chooser = await chooserEvent
  await chooser.setFiles({ name: 'id_ed25519', mimeType: 'application/octet-stream', buffer: Buffer.from(privateKey) })
  await expect(frame.locator('#outcome')).toContainText('SSH key stored encrypted')

  await frame.getByRole('button', { name: 'Push to git' }).click()
  await expect(frame.getByRole('heading', { name: 'Trust this host?' })).toBeVisible()
  await expect(frame.locator('#modal')).toContainText('SHA256:')
  await frame.getByRole('button', { name: 'Trust and retry' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pushed', { timeout: 20000 })
  expect((await logMessages('sshcheck.git'))[0]).toBe('Update the e2e plan')

  // The vault ciphertext must not expose the URL, password or key material in the data volume.
  const scan = async (dir: string): Promise<string> => {
    let out = ''
    for (const entry of await readdir(dir)) {
      const file = join(dir, entry)
      const info = await stat(file)
      out += info.isDirectory() ? await scan(file) : await readFile(file, 'utf8').catch(() => '')
    }
    return out
  }
  const allData = await scan('/data')
  expect(allData).not.toContain(privateKey.slice(100, 180))
  expect(allData).not.toContain(password)
  expect(allData).not.toContain(httpURL)
  expect(allData).not.toContain(sshURL)
})


test('public repositories browse without credentials, while push and private connect authenticate', async ({ page }) => {
  await page.addInitScript(() => { if (window === window.top) localStorage.setItem('noctuaplan.theme', 'dark') })
  await createRepo('publiccheck.git', 'public401')
  const slug = await loadPlan(page, 'Public check')
  const original = (await readProject(slug)).text
  await writeRemote('publiccheck.git', original.replace('name: Public check', 'name: Public check remote'), 'Public initial')
  await createRef('publiccheck.git', 'branch', 'feature')
  await createRef('publiccheck.git', 'tag', 'v-public')

  await page.getByRole('button', { name: 'Git Sync' }).click()
  const frame = gitFrame(page)
  await expect(frame.locator('#url')).toBeVisible()
  await frame.locator('#url').fill('http://git:9000/publiccheck.git')
  await frame.getByRole('button', { name: 'Connect' }).click()
  await expect(frame.locator('#ref-select')).toBeVisible({ timeout: 20000 })
  await expect(frame.locator('#auth-user')).toHaveCount(0)

  const select = frame.locator('#ref-select')
  await expect(select.locator('option[value="branch:feature"]')).toHaveCount(1)
  await expect(select.locator('option[value="tag:v-public"]')).toHaveCount(1)
  await select.selectOption('branch:feature')
  await expect(frame.locator('#outcome')).toContainText('Repository files loaded', { timeout: 20000 })
  await select.selectOption('tag:v-public')
  await expect(frame.locator('#outcome')).toContainText('Repository files loaded', { timeout: 20000 })
  await expect(frame.locator('#push')).toBeDisabled()
  await expect(frame.locator('#tag-readonly')).toBeVisible()
  await select.selectOption('branch:main')
  await expect(frame.locator('#outcome')).toContainText('Repository files loaded', { timeout: 20000 })
  await expect(frame.locator('#push')).toBeEnabled()

  await frame.locator('.tree-file', { hasText: 'project.yaml' }).first().click()
  await expect(frame.locator('#path')).toHaveValue('project.yaml')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.screenshot({ path: '/results/connect.png' })
  await frame.locator('#author-name').fill('E2E Author')
  await frame.locator('#author-email').fill('e2e@example.com')
  await frame.locator('#message').fill('Update public plan')

  await frame.getByRole('button', { name: 'Pull from git' }).click()
  await page.getByRole('button', { name: 'Overwrite this project' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pull applied', { timeout: 20000 })
  await page.getByRole('button', { name: 'Close plugin' }).click()
  await dragBar(page, 'Build', 1)
  await page.getByRole('button', { name: 'Git Sync' }).click()
  await expect(frame.locator('#url')).toHaveValue('http://git:9000/publiccheck.git')
  await frame.locator('#message').fill('Update public plan')
  await frame.getByRole('button', { name: 'Push to git' }).click()
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
  await frame.locator('#auth-user').fill('gituser')
  await frame.locator('#auth-pass').fill('wrong')
  await frame.getByRole('button', { name: 'Retry' }).click()
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
  await frame.locator('#auth-user').fill('gituser')
  await frame.locator('#auth-pass').fill('gitpass')
  await frame.getByRole('button', { name: 'Retry' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pushed', { timeout: 20000 })
  expect((await logMessages('publiccheck.git'))[0]).toBe('Update public plan')

  await page.getByRole('button', { name: 'Close plugin' }).click()
  await dragBar(page, 'Build', 1)
  await page.getByRole('button', { name: 'Git Sync' }).click()
  await frame.locator('#message').fill('Update public plan again')
  await frame.getByRole('button', { name: 'Push to git' }).click()
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
  await frame.getByRole('button', { name: 'Cancel' }).click()
  const cancelMessage = page.locator('dialog').filter({ hasText: 'Pushing needs a username and access token' })
  await expect(cancelMessage).toBeVisible()
  await cancelMessage.getByRole('button', { name: 'OK' }).click()

  await frame.locator('#url').fill(httpURL)
  await frame.getByRole('button', { name: 'Connect' }).click()
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
})

test('sha256 public repositories connect, pull and push', async ({ page }) => {
  await createRepo('sha256check.git', 'public401', 'sha256')
  const slug = await loadPlan(page, 'SHA256 public check')
  const original = (await readProject(slug)).text
  await writeRemote('sha256check.git', original.replace('name: SHA256 public check', 'name: SHA256 remote'), 'SHA256 initial')

  await page.getByRole('button', { name: 'Git Sync' }).click()
  const frame = gitFrame(page)
  await expect(frame.locator('#url')).toBeVisible()
  await frame.locator('#url').fill('http://git:9000/sha256check.git')
  await frame.getByRole('button', { name: 'Connect' }).click()
  await expect(frame.locator('#ref-select')).toBeVisible({ timeout: 20000 })
  await expect(frame.locator('#auth-user')).toHaveCount(0)
  await frame.locator('.tree-file', { hasText: 'project.yaml' }).first().click()
  await expect(frame.locator('#path')).toHaveValue('project.yaml')
  await frame.locator('#author-name').fill('E2E Author')
  await frame.locator('#author-email').fill('e2e@example.com')
  await frame.locator('#message').fill('Update the SHA256 plan')

  await frame.getByRole('button', { name: 'Pull from git' }).click()
  await page.getByRole('button', { name: 'Overwrite this project' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pull applied', { timeout: 20000 })
  await page.getByRole('button', { name: 'Close plugin' }).click()
  await dragBar(page, 'Build', 1)
  await page.getByRole('button', { name: 'Git Sync' }).click()
  await frame.locator('#message').fill('Update the SHA256 plan')
  await frame.getByRole('button', { name: 'Push to git' }).click()
  await expect(frame.getByRole('heading', { name: 'Git credentials' })).toBeVisible()
  await frame.locator('#auth-user').fill('gituser')
  await frame.locator('#auth-pass').fill('gitpass')
  await frame.getByRole('button', { name: 'Retry' }).click()
  await expect(frame.locator('#outcome')).toContainText('Pushed', { timeout: 20000 })
  expect((await logMessages('sha256check.git'))[0]).toBe('Update the SHA256 plan')
  const pushed = (await gitControl(`/control/file?name=${encodeURIComponent('sha256check.git')}&path=${encodeURIComponent('project.yaml')}`)) as string
  expect(pushed).toContain('name: SHA256 remote')
  expect(pushed).not.toBe(original)
})


test('plugin window resizes in all directions without reloading the plugin', async ({ page }) => {
  await page.addInitScript(() => { if (window === window.top) localStorage.setItem('noctuaplan.theme', 'dark') })
  await loadPlan(page, 'Resize check')
  await page.getByRole('button', { name: 'Git Sync' }).click()
  const dialog = page.locator('dialog.plugin-window')
  const frame = gitFrame(page)
  await expect(frame.locator('#message')).toBeVisible()
  await frame.locator('#message').fill('typed text survives resizing')

  const boxOf = async (locator: Locator) => {
    const box = await locator.boundingBox()
    if (!box) throw new Error('missing bounding box')
    return box
  }
  const iframeBox = () => boxOf(page.locator('iframe[title="Git Sync"]'))
  const initialIframe = await iframeBox()

  const expectClose = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2)
  const dragHandle = async (direction: string, dx: number, dy: number) => {
    const before = await boxOf(dialog)
    const handleBox = await boxOf(dialog.locator(`[data-resize="${direction}"]`))
    const x = handleBox.x + handleBox.width / 2
    const y = handleBox.y + handleBox.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 8 })
    await page.mouse.up()
    const after = await boxOf(dialog)
    const widthDelta = direction.includes('e') ? dx : direction.includes('w') ? -dx : 0
    const heightDelta = direction.includes('s') ? dy : direction.includes('n') ? -dy : 0
    expectClose(after.width, before.width + widthDelta)
    expectClose(after.height, before.height + heightDelta)
    if (direction.includes('e')) expectClose(after.x, before.x)
    if (direction.includes('w')) expectClose(after.x + after.width, before.x + before.width)
    if (direction.includes('s')) expectClose(after.y, before.y)
    if (direction.includes('n')) expectClose(after.y + after.height, before.y + before.height)
    return after
  }

  // West and northwest deliberately move inward, passing over the iframe surface.
  for (const [direction, dx, dy] of [
    ['n', 0, -50],
    ['s', 0, 50],
    ['e', 90, 0],
    ['w', 90, 0],
    ['ne', 80, -50],
    ['nw', 80, 50],
    ['se', 90, 50],
    ['sw', -80, 50],
  ] as const) {
    await dragHandle(direction, dx, dy)
    await expect(frame.locator('#message')).toHaveValue('typed text survives resizing')
    await page.locator('.plugin-window header').dblclick()
    await expect(dialog).not.toHaveClass(/resized/)
  }

  await dragHandle('se', 180, 100)
  const enlargedIframe = await iframeBox()
  expect(enlargedIframe.width).toBeGreaterThan(initialIframe.width + 150)
  expect(enlargedIframe.height).toBeGreaterThan(initialIframe.height + 70)
  await expect(frame.locator('#message')).toHaveValue('typed text survives resizing')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.screenshot({ path: '/results/resize.png' })
})
