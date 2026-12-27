import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { dep, doc, task } from '../lib/fixtures'
import { computeSchedule } from '../lib/schedule'
import type { Doc } from '../lib/types'
import { exportHTML } from './htmlExport'

const plan = () =>
  doc(
    [
      task('phase', { name: 'Phase' }),
      task('design', { parent_id: 'phase', name: 'Design', duration: 2, notes: 'Line one, with a comma' }),
      task('build', { parent_id: 'phase', name: 'Build', duration: 3, predecessors: [dep('design')] }),
      task('docs', { parent_id: 'phase', name: 'Docs', duration: 1, assignee: 'Ann', status: 'in_progress' }),
    ],
    ['2027-01-06'],
  )

const load = (d: Doc = plan()) => {
  const html = exportHTML(d, computeSchedule(d), { generatedAt: new Date('2027-01-05T12:34:00Z'), today: '2027-01-05' })
  return new JSDOM(html, { runScripts: 'dangerously', url: 'https://report.test/' })
}

const click = (dom: JSDOM, element: Element) => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))

describe('HTML export viewer', () => {
  it('renders the grid and Gantt from the embedded data', () => {
    const dom = load()
    const document = dom.window.document
    expect([...document.querySelectorAll('table.grid tbody tr')].map((row) => row.getAttribute('data-id'))).toEqual(['phase', 'design', 'build', 'docs'])
    expect(document.querySelector('svg.gantt')).not.toBeNull()
    expect(document.querySelector('svg.gantt g.bar[data-task="Design"]')).not.toBeNull()
    expect(document.getElementById('notes-drawer')!.hidden).toBe(true)
    expect(document.querySelector('[data-view="split"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('svg.gantt .off').length).toBeGreaterThan(0)
  })

  it('switches between split, grid and Gantt views', () => {
    const dom = load()
    const document = dom.window.document
    const workspace = document.getElementById('workspace')!
    const grid = document.querySelector('[data-view="grid"]')!
    click(dom, grid)
    expect(workspace.classList.contains('view-grid')).toBe(true)
    expect(grid.getAttribute('aria-pressed')).toBe('true')
    click(dom, document.querySelector('[data-view="gantt"]')!)
    expect(workspace.classList.contains('view-gantt')).toBe(true)
    click(dom, document.querySelector('[data-view="split"]')!)
    expect(workspace.classList.contains('view-split')).toBe(true)
  })

  it('filters rows by text and assignee, keeping ancestors', () => {
    const dom = load()
    const document = dom.window.document
    const search = document.getElementById('filter-search') as HTMLInputElement
    const rows = () => [...document.querySelectorAll('table.grid tbody tr')].map((row) => row.getAttribute('data-id'))
    search.value = 'Build'
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    expect(rows()).toEqual(['phase', 'build'])
    expect(document.querySelector('svg.gantt g.bar[data-task="Design"]')).toBeNull()
    search.value = ''
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    expect(rows()).toEqual(['phase', 'design', 'build', 'docs'])

    const assignee = document.getElementById('filter-assignee') as HTMLSelectElement
    assignee.value = 'Ann'
    assignee.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    expect(rows()).toEqual(['phase', 'docs'])
  })

  it('opens and closes the notes drawer from the grid and the Gantt', () => {
    const dom = load()
    const document = dom.window.document
    const drawer = document.getElementById('notes-drawer')!
    click(dom, document.querySelector('tr[data-id="design"] [data-notes]')!)
    expect(drawer.hidden).toBe(false)
    expect(document.getElementById('notes-title')!.textContent).toBe('Design')
    expect(document.getElementById('notes-body')!.innerHTML).toContain('Line one, with a comma')
    click(dom, document.getElementById('close-notes')!)
    expect(drawer.hidden).toBe(true)

    click(dom, document.querySelector('svg.gantt g.bar[data-task="Build"]')!)
    expect(drawer.hidden).toBe(false)
    expect(document.getElementById('notes-title')!.textContent).toBe('Build')
    expect(document.getElementById('notes-body')!.textContent).toContain('No notes yet.')
  })

  it('toggles the critical path and changes the timeline zoom', () => {
    const dom = load()
    const document = dom.window.document
    const critical = document.getElementById('critical') as HTMLInputElement
    critical.checked = true
    critical.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    expect(document.querySelector('tr[data-id="design"]')!.className).toContain('critical')
    expect(document.querySelector('svg.gantt g.bar[data-task="Design"]')!.getAttribute('class')).toContain('critical')
    expect(document.querySelector('svg.gantt .link.critical')).not.toBeNull()

    const width = document.querySelector('svg.gantt')!.getAttribute('width')
    click(dom, document.getElementById('zoom-out')!)
    expect(document.querySelector('svg.gantt')!.getAttribute('width')).not.toBe(width)
  })

  it('zooms continuously with the slider, +/- buttons and Ctrl+wheel only over the Gantt', () => {
    const dom = load()
    const document = dom.window.document
    const slider = document.getElementById('zoom-slider') as HTMLInputElement
    const preset = document.getElementById('zoom-preset') as HTMLSelectElement
    const label = document.getElementById('zoom-level')!
    const zoomIn = document.getElementById('zoom-in') as HTMLButtonElement
    const zoomOut = document.getElementById('zoom-out') as HTMLButtonElement
    expect(label.textContent).toBe('100%')
    expect(preset.value).toBe('day')
    expect(zoomIn.disabled).toBe(false)
    expect(zoomOut.disabled).toBe(false)
    const width = document.querySelector('svg.gantt')!.getAttribute('width')
    click(dom, zoomOut)
    expect(label.textContent).toBe('80%')
    expect(preset.value).toBe('custom')
    expect(document.querySelector('svg.gantt')!.getAttribute('width')).not.toBe(width)
    preset.value = 'week'
    preset.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    expect(label.textContent).toBe('36%')
    preset.value = 'day'
    preset.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    expect(label.textContent).toBe('100%')

    slider.value = '100'
    slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    expect(label.textContent).toBe('400%')
    expect(zoomIn.disabled).toBe(true)

    const ganttWheel = new dom.window.WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true })
    document.getElementById('gantt-pane')!.dispatchEvent(ganttWheel)
    expect(ganttWheel.defaultPrevented).toBe(true)
    expect(label.textContent).not.toBe('400%')
    const after = label.textContent

    const gridWheel = new dom.window.WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true })
    document.getElementById('grid-pane')!.dispatchEvent(gridWheel)
    expect(label.textContent).toBe(after)
  })

  it('hides columns, collapses summaries, toggles the theme and sidebar', () => {
    const dom = load()
    const document = dom.window.document
    const assignee = document.querySelector('[data-column="assignee"]') as HTMLInputElement
    assignee.checked = false
    assignee.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    expect([...document.querySelectorAll('table.grid thead th')].map((th) => th.textContent)).not.toContain('Assignee')

    click(dom, document.querySelector('[data-toggle="phase"]')!)
    expect([...document.querySelectorAll('table.grid tbody tr')].map((row) => row.getAttribute('data-id'))).toEqual(['phase'])
    expect(document.querySelectorAll('svg.gantt g.bar').length).toBe(1)

    const theme = document.getElementById('theme-toggle')!
    const before = document.documentElement.dataset.theme
    click(dom, theme)
    expect(document.documentElement.dataset.theme).not.toBe(before)

    click(dom, document.getElementById('toggle-sidebar')!)
    expect(document.getElementById('sidebar')!.classList.contains('closed')).toBe(true)
  })
})
