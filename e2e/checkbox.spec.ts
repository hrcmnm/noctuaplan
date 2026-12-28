import { expect, readProject, test } from './fixtures'

test('custom checkbox columns reflect clicks immediately', async ({ page }) => {
  await page.goto('/')
  const yaml = `schema_version: 1
project:
  name: Checkbox Test
  start_date: "2027-01-04"
  currency: €
  calendar:
    workdays: [mon, tue, wed, thu, fri]
  columns:
    - {id: safety, name: Safety, type: checkbox}
tasks:
  - {id: a, name: Task A, status: not_started, duration: 2, custom: {safety: true}}
`
  await page.locator('nav input[type=file]').setInputFiles({ name: 'checkbox.yaml', mimeType: 'application/yaml', buffer: Buffer.from(yaml) })
  await expect(page).toHaveURL(/#checkbox-test$/)
  const box = page.locator('.col-custom-safety input[type=checkbox]').first()
  await expect(box).toBeChecked()

  await box.click()
  await expect(box).not.toBeChecked()
  await expect.poll(async () => (await readProject('checkbox-test')).text).not.toMatch(/custom:/)

  await page.keyboard.press('Control+z')
  await expect(box).toBeChecked()

  await box.click()
  await expect(box).not.toBeChecked()
  await box.click()
  await expect(box).toBeChecked()
})
