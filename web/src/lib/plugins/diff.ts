import { forSave } from '../edit'
import { computeSchedule } from '../schedule'
import type { Doc, Task } from '../types'

export interface FieldChange {
  field: string
  before: unknown
  after: unknown
}

export interface DocDiff {
  project: FieldChange[]
  added: Task[]
  removed: Task[]
  changed: { id: string; name: string; fields: FieldChange[] }[]
  reordered: boolean
  empty: boolean
}

const scalarProjectFields = ['name', 'description', 'start_date', 'currency'] as const
const taskFields = ['parent_id', 'name', 'status', 'assignee', 'duration', 'start_no_earlier_than', 'percent_complete', 'est_cost', 'est_hours', 'baseline_start', 'baseline_end', 'predecessors', 'notes'] as const

function stable(value: unknown): string {
  if (value === undefined) return ''
  if (Array.isArray(value)) return JSON.stringify(value.map(stable))
  if (value && typeof value === 'object') {
    return JSON.stringify(Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)])))
  }
  return JSON.stringify(value)
}

function same(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b)
}

/** Returns the saved form without derived dates, the form plugin changes are reviewed in. */
export function normalized(doc: Doc): Doc {
  const copy = structuredClone(doc)
  const saved = forSave(copy, computeSchedule(copy))
  return { ...saved, tasks: saved.tasks.map((task) => {
    const { start, end, ...rest } = task
    return rest
  }) }
}

function pushProject(diff: FieldChange[], field: string, before: unknown, after: unknown) {
  if (!same(before, after)) diff.push({ field, before, after })
}

export function diffDocs(beforeDoc: Doc, afterDoc: Doc): DocDiff {
  const before = normalized(beforeDoc)
  const after = normalized(afterDoc)
  const project: FieldChange[] = []
  for (const field of scalarProjectFields) pushProject(project, field, before.project[field], after.project[field])
  pushProject(project, 'calendar', before.project.calendar, after.project.calendar)
  pushProject(project, 'columns', before.project.columns, after.project.columns)

  const beforeTasks = new Map(before.tasks.map((task) => [task.id, task]))
  const afterTasks = new Map(after.tasks.map((task) => [task.id, task]))
  const added = after.tasks.filter((task) => !beforeTasks.has(task.id))
  const removed = before.tasks.filter((task) => !afterTasks.has(task.id))
  const changed: DocDiff['changed'] = []
  for (const next of after.tasks) {
    const previous = beforeTasks.get(next.id)
    if (!previous) continue
    const fields: FieldChange[] = []
    for (const field of taskFields) {
      if (!same(previous[field], next[field])) fields.push({ field, before: previous[field], after: next[field] })
    }
    const customKeys = new Set([...Object.keys(previous.custom ?? {}), ...Object.keys(next.custom ?? {})])
    for (const key of [...customKeys].sort()) {
      const beforeValue = previous.custom?.[key]
      const afterValue = next.custom?.[key]
      if (!same(beforeValue, afterValue)) fields.push({ field: `custom.${key}`, before: beforeValue, after: afterValue })
    }
    if (fields.length) changed.push({ id: next.id, name: next.name, fields })
  }
  const commonBefore = before.tasks.map((task) => task.id).filter((id) => afterTasks.has(id))
  const commonAfter = after.tasks.map((task) => task.id).filter((id) => beforeTasks.has(id))
  const reordered = commonBefore.join('\0') !== commonAfter.join('\0')
  const empty = !project.length && !added.length && !removed.length && !changed.length && !reordered
  return { project, added, removed, changed, reordered, empty }
}
