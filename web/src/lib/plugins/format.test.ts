import { describe, expect, it } from 'vitest'
import { doc, task } from '../fixtures'
import type { DocDiff } from './diff'
import { formatDiff } from './format'

const baseDiff: DocDiff = { project: [], added: [], removed: [], changed: [], reordered: false, empty: false }

describe('formatDiff', () => {
  it('uses human labels and readable status, parent, predecessor and custom values', () => {
    const before = doc([task('a', { name: 'Board bring-up' }), task('b', { name: 'Write firmware' })], ['2027-01-01'])
    const after = structuredClone(before)
    after.project.columns = [{ id: 'tracker_key', name: 'Tracker key', type: 'text' }]
    const diff: DocDiff = {
      ...baseDiff,
      changed: [{
        id: 'b',
        name: 'Write firmware',
        fields: [
          { field: 'status', before: 'in_progress', after: 'complete' },
          { field: 'parent_id', before: 'a', after: undefined },
          { field: 'predecessors', before: undefined, after: [{ id: 'a', type: 'FS', lag: 2 }] },
          { field: 'custom.tracker_key', before: undefined, after: 'TRK-1' },
        ],
      }],
    }
    const formatted = formatDiff(diff, before, after)
    const lines = formatted.changed.entries[0].lines
    expect(lines[0]).toMatchObject({ label: 'Status', before: { text: 'In Progress' }, after: { text: 'Complete' } })
    expect(lines[1]).toMatchObject({ label: 'Parent', before: { text: 'Board bring-up' }, after: { text: '—' } })
    expect(lines[2].after.text).toBe('Board bring-up FS +2d')
    expect(lines[3]).toMatchObject({ label: 'Tracker key', after: { text: 'TRK-1' } })
  })

  it('formats calendar and columns as text rather than JSON', () => {
    const before = doc([])
    const after = structuredClone(before)
    after.project.columns = [{ id: 'tracker_key', name: 'Tracker key', type: 'text' }]
    const diff: DocDiff = {
      ...baseDiff,
      project: [
        { field: 'calendar', before: before.project.calendar, after: after.project.calendar },
        { field: 'columns', before: undefined, after: after.project.columns },
      ],
    }
    const formatted = formatDiff(diff, before, after)
    expect(formatted.project[0].label).toBe('Calendar')
    expect(formatted.project[0].after.text).toContain('Workdays: Monday, Tuesday, Wednesday, Thursday, Friday')
    expect(formatted.project[0].after.text).not.toContain('{')
    expect(formatted.project[1].label).toBe('Columns')
    expect(formatted.project[1].after.text).toBe('Tracker key (text)')
  })

  it('shows every non-empty field for added and removed tasks, including zero, false and notes', () => {
    const before = doc([task('parent', { name: 'Parent task' })])
    const added = task('new', {
      name: 'New work',
      parent_id: 'parent',
      status: 'blocked',
      assignee: 'Ann',
      duration: 2,
      percent_complete: 0,
      est_cost: 1200,
      est_hours: 5,
      predecessors: [{ id: 'parent', type: 'FS', lag: 2 }],
      notes: 'First line\nSecond line',
      custom: { tracker_key: 'TRK-2', done: false },
    })
    const after = { ...structuredClone(before), tasks: [...before.tasks, added] }
    after.project.columns = [
      { id: 'tracker_key', name: 'Tracker key', type: 'text' },
      { id: 'done', name: 'Done', type: 'checkbox' },
    ]
    const formatted = formatDiff({ ...baseDiff, added: [added] }, before, after)
    const entry = formatted.added.entries[0]
    const lines = new Map(entry.lines.map((line) => [line.label, line.value]))
    expect(formatted.added.title).toBe('Added task (1)')
    expect(lines.get('ID')?.text).toBe('new')
    expect(lines.get('Parent')?.text).toBe('Parent task')
    expect(lines.get('Status')?.text).toBe('Blocked')
    expect(lines.get('Duration')?.text).toBe('2 days')
    expect(lines.get('Percent complete')?.text).toBe('0%')
    expect(lines.get('Estimated cost')?.text).toBe('€1,200')
    expect(lines.get('Estimated hours')?.text).toBe('5 h')
    expect(lines.get('Predecessors')?.text).toBe('Parent task FS +2d')
    expect(lines.get('Tracker key')?.text).toBe('TRK-2')
    expect(lines.get('Done')?.text).toBe('No')
    expect(lines.get('Notes')).toMatchObject({ text: 'First line\nSecond line', long: true })
    expect(entry.lines.some((line) => line.label === 'Start no earlier than')).toBe(false)
  })

  it('caps each task section at the limit and pluralizes headings', () => {
    const before = doc([])
    const added = [task('a'), task('b'), task('c')]
    const formatted = formatDiff({ ...baseDiff, added }, before, doc(added), 2)
    expect(formatted.added.title).toBe('Added tasks (3)')
    expect(formatted.added.entries).toHaveLength(2)
    expect(formatted.added.hidden).toBe(1)
    expect(formatted.hidden).toBe(1)
  })
})
