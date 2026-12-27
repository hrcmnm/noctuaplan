import { cleanup, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp } from './test-app'

afterEach(cleanup)

describe('inline cell editing', () => {
  it('opens with Enter, commits with Enter and saves', async () => {
    const { user, cell, editor, names, save } = await renderApp()
    await user.click(cell('Design', 'name'))
    await user.keyboard('{Enter}')
    expect(editor()!.value).toBe('Design')
    await user.clear(editor()!)
    await user.type(editor()!, 'Sketch{Enter}')
    expect(editor()).toBeNull()
    expect(names()).toEqual(['Sketch', 'Build', 'Ship'])
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save.mock.lastCall![1].tasks[0].name).toBe('Sketch')
  })

  it('reverts with Escape and saves nothing', async () => {
    const { user, cell, editor, names, save } = await renderApp()
    await user.dblClick(cell('Design', 'name'))
    await user.type(editor()!, ' changed{Escape}')
    expect(editor()).toBeNull()
    expect(names()[0]).toBe('Design')
    expect(save).not.toHaveBeenCalled()
  })

  it('starts editing when you just type', async () => {
    const { user, cell, editor } = await renderApp()
    await user.click(cell('Design', 'duration'))
    await user.keyboard('4')
    expect(editor()!.value).toBe('4')
    await user.keyboard('{Enter}')
    expect(cell('Design', 'duration').textContent!.trim()).toBe('4d')
  })

  it.each([
    ['duration', 'abc', /Duration must be a number/],
    ['duration', '-3', /Duration must be a number/],
    ['percent', '150', /% Complete must be a number from 0 to 100/],
    ['predecessors', '9', /There is no task "9"/],
  ])('rejects invalid input in %s: %s', async (column, input, message) => {
    const { user, cell, editor, toasts, save } = await renderApp()
    const before = cell('Build', column).textContent
    await user.dblClick(cell('Build', column))
    await user.clear(editor()!)
    await user.type(editor()!, `${input}{Enter}`)
    expect(toasts().join()).toMatch(message)
    expect(cell('Build', column).textContent).toBe(before)
    expect(save).not.toHaveBeenCalled()
  })

  it('accepts only real dates in a date cell', async () => {
    const { user, cell, editor } = await renderApp()
    await user.dblClick(cell('Design', 'start'))
    expect(editor()!.type).toBe('date')
    // A date input drops anything that is not a date.
    await user.type(editor()!, '2027-13-99')
    expect(editor()!.value).not.toContain('13-99')
    await user.keyboard('{Escape}')
    expect(cell('Design', 'start').textContent!.trim()).toBe('2027-01-04')
  })

  it('rejects a circular dependency', async () => {
    const { user, cell, editor, toasts } = await renderApp()
    for (const [name, row] of [['Build', '1'], ['Design', '2']]) {
      await user.dblClick(cell(name, 'predecessors'))
      await user.type(editor()!, `${row}{Enter}`)
    }
    expect(toasts().join()).toMatch(/Circular dependency rejected/)
    expect(cell('Design', 'predecessors').textContent!.trim()).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
