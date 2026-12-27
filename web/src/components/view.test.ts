import { cleanup, screen, within } from '@testing-library/svelte'
import { tick } from 'svelte'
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

describe('zoom', () => {
  it('zooms continuously with the slider, +/- buttons and Ctrl+wheel over the Gantt only', async () => {
    const { user } = await renderApp()
    const slider = screen.getByRole('slider', { name: 'Gantt zoom' }) as HTMLInputElement
    const preset = screen.getByRole('combobox', { name: 'Zoom preset' }) as HTMLSelectElement
    const percent = () => document.querySelector('.zoom-level')!.textContent
    expect(percent()).toBe('100%')
    expect(preset.value).toBe('day')
    await user.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(percent()).toBe('80%')
    expect(preset.value).toBe('custom')
    await user.selectOptions(preset, 'week')
    expect(percent()).toBe('36%')
    await user.selectOptions(preset, 'day')
    expect(percent()).toBe('100%')
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(percent()).toBe('125%')

    slider.value = '100'
    slider.dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick()
    expect(percent()).toBe('400%')

    const gantt = document.querySelector('.pane.gantt')!
    const wheel = new window.WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true })
    gantt.dispatchEvent(wheel)
    await tick()
    expect(wheel.defaultPrevented).toBe(true)
    expect(percent()).not.toBe('400%')
    const after = percent()

    const grid = document.querySelector('.pane.grid')!
    const gridWheel = new window.WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true })
    grid.dispatchEvent(gridWheel)
    await tick()
    expect(gridWheel.defaultPrevented).toBe(false)
    expect(percent()).toBe(after)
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
