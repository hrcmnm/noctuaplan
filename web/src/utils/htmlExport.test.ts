import { describe, expect, it } from 'vitest'
import { dep, doc, task } from '../lib/fixtures'
import { computeSchedule } from '../lib/schedule'
import type { Doc } from '../lib/types'
import { exportHTML } from './htmlExport'

interface Model {
  columns: { key: string; title: string; kind: string; visible: boolean; defaultVisible: boolean }[]
  rows: {
    id: string
    wbs: string
    name: string
    status: string
    summary: boolean
    milestone: boolean
    critical: boolean
    baselineStart: string | null
    baselineEnd: string | null
    cells: Record<string, string>
    hasNotes: boolean
    notesHTML: string | null
  }[]
  links: { pred: string; succ: string; type: string; critical: boolean }[]
  start: string
  end: string
  today: string
  defaultPxPerDay: number
  workingWeekdays: number[]
  holidayDays: number[]
}

const parseModel = (html: string): Model => {
  const match = /<script id="noctuaplan-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)
  expect(match).not.toBeNull()
  return JSON.parse(match![1]) as Model
}

const render = (d: Doc, options: Parameters<typeof exportHTML>[2] = {}) =>
  exportHTML(d, computeSchedule(d), { generatedAt: new Date('2027-01-05T12:34:00Z'), today: '2027-01-05', ...options })

describe('HTML export', () => {
  it('writes a self-contained interactive report shell', () => {
    const d = doc([task('a', { name: 'Design', assignee: 'Ann', duration: 2 }), task('b', { name: 'Build', duration: 3, status: 'blocked' })])
    d.project.name = 'Board bring-up'
    d.project.description = 'A <test> project'
    const html = render(d)
    expect(html).toMatch(/^<!doctype html>/i)
    expect(html).toContain('<title>Board bring-up · NoctuaPlan</title>')
    expect(html).toContain('A &lt;test&gt; project')
    expect(html).toContain('<style>')
    expect(html).toContain('id="grid-pane"')
    expect(html).toContain('id="gantt-pane"')
    expect(html).toContain('id="notes-drawer"')
    expect(html).toContain('data-view="split"')
    expect(html).toContain('id="filter-search"')
    expect(html).toContain('id="columns-popup"')
    expect(html).toContain('Exported from NoctuaPlan on 2027-01-05 12:34 UTC.')
    expect(html).not.toMatch(/<script[^>]+src=/)
    expect(html).not.toMatch(/<link\b/)
  })

  it('embeds the rows, columns, links and calendar for the viewer', () => {
    const d = doc([task('a', { name: 'Design', assignee: 'Ann', duration: 2 }), task('b', { name: 'Build', duration: 3, status: 'blocked' })])
    const model = parseModel(render(d))
    expect(model.rows.map((row) => [row.wbs, row.name, row.status])).toEqual([
      ['1', 'Design', 'not_started'],
      ['2', 'Build', 'blocked'],
    ])
    expect(model.rows[0].cells.start).toBe('2027-01-04')
    expect(model.rows[0].cells.cost).toBe('')
    expect(model.columns.some((column) => column.title === 'Task Name' && column.kind === 'name')).toBe(true)
    expect(model.columns.some((column) => column.title === 'Status' && column.kind === 'status')).toBe(true)
    expect(model.columns.some((column) => column.title === 'Notes' && column.kind === 'notes')).toBe(true)
    expect(model.start).toBe('2027-01-04')
    expect(model.end).toBe('2027-01-06')
    expect(model.workingWeekdays).toEqual([0, 1, 2, 3, 4])
    expect(model.today).toBe('2027-01-05')
    expect(model.defaultPxPerDay).toBe(28)
  })

  it('escapes task text and notes, and links notes from the model', () => {
    const d = doc([task('a', { name: '<img src=x onerror=alert(1)>', notes: '<b>note</b>\nline two' })])
    const html = render(d)
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('</script><script>')
    const model = parseModel(html)
    expect(model.rows[0].name).toBe('<img src=x onerror=alert(1)>')
    expect(model.rows[0].hasNotes).toBe(true)
    expect(model.rows[0].notesHTML).toBe('<pre>&lt;b&gt;note&lt;/b&gt;\nline two</pre>')
  })

  it('uses the provided notes renderer', () => {
    const d = doc([task('a', { name: 'Task', notes: '**bold**' })])
    const model = parseModel(render(d, { renderNotes: (markdown) => `<p class="md">${markdown}</p>` }))
    expect(model.rows[0].notesHTML).toBe('<p class="md">**bold**</p>')
  })

  it('includes hidden schedule columns, custom columns and checkbox values', () => {
    const d = doc([task('a', { custom: { safety: true } })])
    d.project.columns = [{ id: 'safety', name: 'Safety Review', type: 'checkbox' }]
    const model = parseModel(render(d))
    for (const title of ['Early Start', 'Early Finish', 'Late Start', 'Late Finish', 'Total Float', 'Safety Review']) {
      expect(model.columns.some((column) => column.title === title)).toBe(true)
    }
    expect(model.columns.find((column) => column.title === 'Safety Review')).toMatchObject({ kind: 'checkbox' })
    expect(model.columns.find((column) => column.key === 'early_start')).toMatchObject({ visible: false, defaultVisible: false })
    expect(model.rows[0].cells['custom:safety']).toBe('true')

    const withPrefs = parseModel(render(d, { columnPrefs: { order: ['assignee'], hidden: { assignee: true }, widths: {} } }))
    expect(withPrefs.columns[0]).toMatchObject({ key: 'assignee', visible: false, defaultVisible: true })
  })

  it('carries links, baselines, milestones, summaries and critical flags', () => {
    const d = doc([
      task('phase', { name: 'Phase' }),
      task('design', { parent_id: 'phase', name: 'Design', duration: 2, baseline_start: '2027-01-04', baseline_end: '2027-01-05' }),
      task('build', { parent_id: 'phase', name: 'Build', duration: 2, predecessors: [dep('design')] }),
      task('ship', { parent_id: 'phase', name: 'Ship', duration: 0, predecessors: [dep('build')] }),
    ])
    const model = parseModel(render(d))
    const byName = (name: string) => model.rows.find((row) => row.name === name)!
    expect(byName('Phase').summary).toBe(true)
    expect(byName('Ship').milestone).toBe(true)
    expect(byName('Design')).toMatchObject({ baselineStart: '2027-01-04', baselineEnd: '2027-01-05', critical: true })
    expect(model.links[0]).toMatchObject({ pred: 'design', succ: 'build', type: 'FS', critical: true })
  })

  it('lists project details and ignores loops with a warning', () => {
    const d = doc([task('a', { predecessors: [dep('b')] }), task('b', { predecessors: [dep('a')] })], ['2027-01-06'])
    d.project.calendar.holidays![0].name = 'Epiphany'
    d.project.columns = [{ id: 'risk', name: 'Risk', type: 'dropdown', options: ['Low', 'High'] }]
    const html = render(d)
    expect(html).toContain('Working days:')
    expect(html).toContain('Mon, Tue, Wed, Thu, Fri')
    expect(html).toContain('2027-01-06')
    expect(html).toContain('Epiphany')
    expect(html).toContain('Risk')
    expect(html).toContain('Low, High')
    expect(html).toContain('Circular dependencies ignored:')
    expect(parseModel(html).holidayDays).toHaveLength(1)
  })
})
