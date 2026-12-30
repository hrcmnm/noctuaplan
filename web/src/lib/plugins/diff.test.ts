import { describe, expect, it } from 'vitest'
import { doc, task } from '../fixtures'
import { diffDocs } from './diff'
import type { Doc, Task } from '../types'

const withColumns = (d: Doc): Doc => ({ ...d, project: { ...d.project, columns: [{ id: 'tracker_key', name: 'Tracker key', type: 'text' }] } })
const clone = <T,>(value: T): T => structuredClone(value)

describe('diffDocs', () => {
  it('is empty for identical documents and ignores computed leaf dates', () => {
    const base = doc([task('a')])
    const changedDates = clone(base)
    changedDates.tasks[0].start = '2027-01-04'
    changedDates.tasks[0].end = '2027-01-05'
    expect(diffDocs(base, changedDates).empty).toBe(true)
  })

  it('reports project scalar, calendar and column changes', () => {
    const before = doc([])
    const after = clone(before)
    after.project.name = 'Renamed'
    after.project.description = 'New'
    after.project.calendar.workdays = ['mon', 'tue']
    after.project.columns = [{ id: 'x', name: 'X', type: 'text' }]
    const diff = diffDocs(before, after)
    expect(diff.project.map((f) => f.field)).toEqual(['name', 'description', 'calendar', 'columns'])
    expect(diff.empty).toBe(false)
  })

  it('reports added, removed and changed tasks with before and after values', () => {
    const before = doc([task('keep', { name: 'Old', assignee: 'Ann' }), task('gone')])
    const after = doc([task('keep', { name: 'New', assignee: 'Ann', percent_complete: 40 }), task('new', { status: 'blocked' })])
    const diff = diffDocs(before, after)
    expect(diff.added.map((t) => t.id)).toEqual(['new'])
    expect(diff.removed.map((t) => t.id)).toEqual(['gone'])
    expect(diff.changed).toHaveLength(1)
    expect(diff.changed[0].fields).toEqual([
      { field: 'name', before: 'Old', after: 'New' },
      { field: 'percent_complete', before: undefined, after: 40 },
    ])
  })

  it('compares custom values under custom.<column>', () => {
    const before = withColumns(doc([task('a', { custom: { tracker_key: 'TRK-1' } })]))
    const after = withColumns(doc([task('a', { custom: { tracker_key: 'TRK-2' } })]))
    const diff = diffDocs(before, after)
    expect(diff.changed[0].fields).toEqual([{ field: 'custom.tracker_key', before: 'TRK-1', after: 'TRK-2' }])
  })

  it('detects reordering only for the relative order of common tasks', () => {
    const before = doc([task('a'), task('b'), task('c')])
    expect(diffDocs(before, doc([task('c'), task('a'), task('b')])).reordered).toBe(true)
    expect(diffDocs(before, doc([task('a'), task('new'), task('b'), task('c')])).reordered).toBe(false)
  })

  it('ignores rolled-up fields on summary rows', () => {
    const before = doc([task('sum'), task('child', { parent_id: 'sum' })])
    const after = clone(before)
    after.tasks[0].duration = 99
    after.tasks[0].percent_complete = 99
    expect(diffDocs(before, after).empty).toBe(true)
  })

  it('compares dependencies structurally rather than by object identity', () => {
    const before = doc([task('a'), task('b', { predecessors: [{ id: 'a', type: 'FS' }] })])
    const same = clone(before)
    expect(diffDocs(before, same).empty).toBe(true)
    const changed = clone(before)
    changed.tasks[1].predecessors![0].lag = 2
    expect(diffDocs(before, changed).changed[0].fields.map((f) => f.field)).toEqual(['predecessors'])
  })

  it('returns arrays even when task input objects are reused', () => {
    const shared: Task = task('a')
    const diff = diffDocs(doc([shared]), doc([shared]))
    expect(diff).toMatchObject({ project: [], added: [], removed: [], changed: [], reordered: false, empty: true })
  })
})
