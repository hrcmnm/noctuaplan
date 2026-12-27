import { cleanup, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp } from './test-app'

afterEach(cleanup)

describe('keyboard hierarchy shortcuts', () => {
  it('indents with Tab and outdents with Shift+Tab', async () => {
    const { user, cell, wbs } = await renderApp()
    await user.click(cell('Build', 'name'))
    await user.keyboard('{Tab}')
    expect(wbs()).toEqual(['1', '1.1', '2'])
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(wbs()).toEqual(['1', '2', '3'])
  })

  it.each([['{Insert}'], ['{Control>}{Enter}{/Control}'], ['{Meta>}{Enter}{/Meta}']])('adds a row below with %s', async (keys) => {
    const { user, cell, names, editor } = await renderApp()
    await user.click(cell('Design', 'name'))
    await user.keyboard(keys)
    expect(names()).toHaveLength(4)
    expect(editor()!.value).toBe('New task')
    await user.keyboard('{Escape}')
    expect(names()).toEqual(['Design', 'New task', 'Build', 'Ship'])
  })

  it('moves between cells with the arrows', async () => {
    const { user, cell, editor } = await renderApp()
    await user.click(cell('Design', 'name'))
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(editor()!.value).toBe('Build')
  })

  it('deletes after confirmation only', async () => {
    const { user, cell, names, dialog } = await renderApp()
    await user.click(cell('Build', 'name'))
    await user.keyboard('{Delete}')
    await user.click(dialog().getByRole('button', { name: 'Cancel' }))
    expect(names()).toHaveLength(3)
    await user.click(cell('Build', 'name'))
    await user.keyboard('{Delete}')
    await user.click(dialog().getByRole('button', { name: 'Delete' }))
    expect(names()).toEqual(['Design', 'Ship'])
  })

  it('walks the undo and redo stack with Ctrl+Z and Ctrl+Y', async () => {
    const { user, cell, wbs, names, save } = await renderApp()
    await user.click(cell('Build', 'name'))
    await user.keyboard('{Tab}')
    await user.keyboard('{Insert}{Escape}')
    expect(names()).toHaveLength(4)
    await user.keyboard('{Control>}z{/Control}')
    expect(names()).toHaveLength(3)
    await user.keyboard('{Control>}z{/Control}')
    expect(wbs()).toEqual(['1', '2', '3'])
    await user.keyboard('{Control>}y{/Control}{Control>}y{/Control}')
    expect(names()).toHaveLength(4)
    await waitFor(() => expect(save.mock.lastCall![1].tasks).toHaveLength(4))
  })
})
