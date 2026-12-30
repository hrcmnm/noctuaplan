import { expect, test } from './fixtures'

// This spec is intentionally skipped in the main browser-test run. task
// test-e2e restarts the NoctuaPlan container once that run has created vault
// state, then runs this file with VAULT_RESTART_AFTER=1.
test.skip(process.env.VAULT_RESTART_AFTER !== '1', 'runs only after the NoctuaPlan container restart')

test('after a server restart the vault is locked again and encrypted settings survive', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('application', { name: 'Task sheet' })).toBeVisible()
  await page.getByRole('button', { name: 'SSH check' }).click()
  await page.getByRole('button', { name: 'Git Sync' }).click()
  const window = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Git Sync' }) })
  await expect(window.getByRole('heading', { name: 'Unlock plugin settings' })).toBeVisible()
  await window.getByLabel('Password', { exact: true }).fill('correct-horse')
  await window.getByRole('button', { name: 'Unlock' }).click()
  const frame = page.frameLocator('iframe[title="Git Sync"]')
  await expect(frame.locator('#url')).toHaveValue('ssh://git@git:9001/sshcheck.git')
  await expect(frame.locator('#branch')).toHaveValue('main')
  await expect(frame.locator('#path')).toHaveValue('project.yaml')
  await expect(frame.locator('#author-name')).toHaveValue('E2E Author')
  await expect(frame.locator('#key-state')).toContainText('SSH private key stored')
})
