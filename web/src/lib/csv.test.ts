import { describe, expect, it } from 'vitest'
import { exportCSV, importCSV, parseCSV, toCSV } from './csv'
import { dep, doc, task } from './fixtures'
import { computeSchedule } from './schedule'

describe('CSV', () => {
  it('parses quoting, BOM, CRLF and semicolons', () => {
    expect(parseCSV('\uFEFFa,b\r\n"x, ""y""\nz",2\r\n\r\n')).toEqual([['a', 'b'], ['x, "y"\nz', '2']])
    expect(parseCSV('a;b\n1,5;2')).toEqual([['a', 'b'], ['1,5', '2']])
  })

  it('neutralizes spreadsheet formulas in text, not numbers', () => {
    expect(toCSV([['=1+1', '@x', -2]])).toBe("'=1+1,'@x,-2\r\n")
  })

  it('round-trips hierarchy, dependencies, values and custom columns', () => {
    const original = doc([
      task('p', { name: 'Phase' }),
      task('a', { parent_id: 'p', name: '=cmd', duration: 3, est_cost: 12.5, assignee: 'Ann', status: 'in_review', notes: 'two\nlines', custom: { r: 'High' } }),
      task('b', { parent_id: 'p', name: 'B', duration: 0, predecessors: [dep('a', 'FS', 1)] }),
      task('c', { name: 'C', start_no_earlier_than: '2027-02-01' }),
    ])
    original.project.columns = [{ id: 'r', name: 'Risk', type: 'text' }]
    const before = computeSchedule(original)
    const { doc: imported, warnings } = importCSV(exportCSV(original, before), 'Copy')
    expect(warnings).toEqual([])
    const after = computeSchedule(imported)
    const view = (s: typeof before) => [...s.tasks.values()].map((c) => [c.wbs, c.start, c.end, c.duration, c.cost])
    expect(view(after)).toEqual(view(before))
    expect(imported.tasks[1]).toMatchObject({ name: '=cmd', assignee: 'Ann', status: 'in_review', notes: 'two\nlines' })
    expect(Object.values(imported.tasks[1].custom!)).toEqual(['High'])
    expect(imported.tasks[2].predecessors).toEqual([{ id: imported.tasks[1].id, type: 'FS', lag: 1 }])
  })

  it('reads spreadsheet-style headers, indentation and US dates, and reports problems', () => {
    const { doc: d, warnings } = importCSV('Task Name,Start,Finish,Predecessors,% Complete\nTop,,,,\n  Child,1/4/2027,1/8/2027,,50%\n  Other,,,9,\n', 'X')
    expect(d.tasks[1]).toMatchObject({ parent_id: d.tasks[0].id, duration: 5, percent_complete: 50, start_no_earlier_than: '2027-01-04' })
    expect(warnings).toHaveLength(1)
  })
})
