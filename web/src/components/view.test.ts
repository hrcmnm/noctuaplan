import { cleanup, screen, within } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp } from './test-app'

afterEach(cleanup)

describe('columns', () => {
  it('hides and restores columns with the picker, which never hides the task name', async () => {
    const { user, sheet } = await renderApp()
    await user.click(screen.getByRole('button', { name: 'Columns' }))
    const assignee = screen.getByRole('checkbox', { name: 'Assignee' })
    await user.click(assignee)
    expect(sheet.querySelector('.col-assignee')).toBeNull()
    expect(JSON.parse(localStorage.getItem('noctuaplan.prefs')!).columns.hidden.assignee).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Reset columns' }))
    expect(sheet.querySelector('.col-assignee')).not.toBeNull()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Task Name' }).disabled).toBe(true)
  })
})

describe('filtering', () => {
  it('filters by text and by assignee', async () => {
    const { user, names, sheet } = await renderApp()
    const search = screen.getByRole('searchbox', { name: 'Filter tasks' })
    await user.type(search, 'bui')
    expect(names()).toEqual(['Build'])
    await user.clear(search)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by assignee' }), 'Ann')
    expect(names()).toEqual(['Design'])
    await user.type(search, 'zzz')
    expect(within(sheet).getByText('No task matches the filter.')).toBeTruthy()
  })

  it('shows and changes status', async () => {
    const { user, cell, editor } = await renderApp()
    expect(cell('Build', 'status').textContent!.trim()).toBe('Blocked')
    await user.dblClick(cell('Build', 'status'))
    await user.selectOptions(editor()!, 'complete')
    expect(cell('Build', 'status').textContent!.trim()).toBe('Complete')
  })
})

describe('theme', () => {
  it('starts dark and cycles through system and light, remembering the choice', async () => {
    const { user } = await renderApp()
    const theme = () => document.documentElement.dataset.theme
    await user.click(screen.getByRole('button', { name: 'Theme: dark' }))
    // The stubbed system preference is light.
    expect([localStorage.getItem('noctuaplan.theme'), theme()]).toEqual(['system', 'light'])
    await user.click(screen.getByRole('button', { name: 'Theme: system' }))
    expect([localStorage.getItem('noctuaplan.theme'), theme()]).toEqual(['light', 'light'])
    await user.click(screen.getByRole('button', { name: 'Theme: light' }))
    expect([localStorage.getItem('noctuaplan.theme'), theme()]).toEqual(['dark', 'dark'])
  })
})
