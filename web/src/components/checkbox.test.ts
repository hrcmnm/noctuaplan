import { cleanup, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp, sampleDoc } from './test-app'

afterEach(cleanup)

describe('custom checkbox columns', () => {
  it('reflects clicks immediately and undo restores the previous value', async () => {
    const d = sampleDoc()
    d.project.columns = [{ id: 'safety', name: 'Safety Review', type: 'checkbox' }]
    d.tasks[0].custom = { safety: true }
    const { user, cell } = await renderApp(d)
    const box = () => within(cell('Design', 'custom-safety')).getByRole<HTMLInputElement>('checkbox', { name: 'Safety Review' })
    expect(box().checked).toBe(true)

    await user.click(box())
    expect(box().checked).toBe(false)

    await user.click(box())
    expect(box().checked).toBe(true)

    await user.keyboard('{Control>}z{/Control}')
    expect(box().checked).toBe(false)
  })
})
