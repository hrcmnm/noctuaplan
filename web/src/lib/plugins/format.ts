import { STATUS_LABELS, type CustomColumn, type Dependency, type Doc, type Status, type Task } from '../types'
import type { DocDiff, FieldChange } from './diff'

export interface FormatValue {
  text: string
  long: boolean
}

export interface ChangeLine {
  label: string
  before: FormatValue
  after: FormatValue
}

export interface DetailLine {
  label: string
  value: FormatValue
}

export interface TaskDetails {
  id: string
  name: string
  lines: DetailLine[]
}

export interface ChangedTaskDetails {
  id: string
  name: string
  lines: ChangeLine[]
}

export interface TaskSection<T> {
  title: string
  total: number
  entries: T[]
  hidden: number
}

export interface FormattedDiff {
  project: ChangeLine[]
  added: TaskSection<TaskDetails>
  removed: TaskSection<TaskDetails>
  changed: TaskSection<ChangedTaskDetails>
  reordered: boolean
  hidden: number
}

const projectLabels: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  start_date: 'Start date',
  currency: 'Currency',
  calendar: 'Calendar',
  columns: 'Columns',
}

const taskLabels: Record<string, string> = {
  id: 'ID',
  parent_id: 'Parent',
  name: 'Name',
  status: 'Status',
  assignee: 'Assignee',
  duration: 'Duration',
  start_no_earlier_than: 'Start no earlier than',
  start: 'Start',
  end: 'End',
  percent_complete: 'Percent complete',
  est_cost: 'Estimated cost',
  est_hours: 'Estimated hours',
  baseline_start: 'Baseline start',
  baseline_end: 'Baseline end',
  predecessors: 'Predecessors',
  notes: 'Notes',
}

const detailOrder = ['id', 'parent_id', 'name', 'status', 'assignee', 'duration', 'start_no_earlier_than', 'start', 'end', 'percent_complete', 'est_cost', 'est_hours', 'baseline_start', 'baseline_end', 'predecessors', 'notes'] as const

const weekdays: Record<string, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
}

function taskMap(doc: Doc | undefined): Map<string, Task> {
  return new Map((doc?.tasks ?? []).map((task) => [task.id, task]))
}

function taskName(id: string, before: Doc, after: Doc): string {
  return taskMap(after).get(id)?.name ?? taskMap(before).get(id)?.name ?? id
}

function column(id: string, before: Doc, after: Doc): CustomColumn | undefined {
  return (after.project.columns ?? []).find((item) => item.id === id) ?? (before.project.columns ?? []).find((item) => item.id === id)
}

export function fieldLabel(field: string, before: Doc, after: Doc): string {
  if (field.startsWith('custom.')) {
    const id = field.slice('custom.'.length)
    return column(id, before, after)?.name ?? id
  }
  return taskLabels[field] ?? projectLabels[field] ?? field
}

function numberText(value: unknown): string {
  return typeof value === 'number' ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value) : String(value)
}

function calendarText(calendar: Doc['project']['calendar']): string {
  const days = (calendar.workdays ?? []).map((day) => weekdays[day] ?? day).join(', ')
  const holidays = (calendar.holidays ?? []).map((holiday) => holiday.name ? `${holiday.name} on ${holiday.date}` : holiday.date)
  return `Workdays: ${days || 'none'}; Holidays: ${holidays.length ? holidays.join(', ') : 'none'}`
}

function columnsText(columns: CustomColumn[]): string {
  return columns.map((item) => `${item.name} (${item.type})`).join(', ')
}

function predecessorText(dependency: Dependency, before: Doc, after: Doc): string {
  const name = taskName(dependency.id, before, after)
  const type = dependency.type ?? 'FS'
  const lag = dependency.lag ?? 0
  return `${name} ${type}${lag ? ` ${lag > 0 ? '+' : '-'}${Math.abs(lag)}d` : ''}`
}

function genericText(value: unknown): string {
  if (value === undefined || value === null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return numberText(value)
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(genericText).join(', ')
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([key, item]) => `${key}: ${genericText(item)}`).join('; ')
  }
  return String(value)
}

function valueText(field: string, value: unknown, before: Doc, after: Doc): string {
  if (value === undefined || value === null || value === '') return '—'
  if (field === 'status') return STATUS_LABELS[value as Status] ?? String(value)
  if (field === 'duration') return `${numberText(value)} ${value === 1 ? 'day' : 'days'}`
  if (field === 'percent_complete') return `${numberText(value)}%`
  if (field === 'est_hours') return `${numberText(value)} h`
  if (field === 'est_cost') {
    const currency = after.project.currency || before.project.currency
    const amount = numberText(value)
    return currency ? (/^[A-Z]{3}$/.test(currency) ? `${currency} ${amount}` : `${currency}${amount}`) : amount
  }
  if (field === 'parent_id') return taskName(String(value), before, after)
  if (field === 'predecessors' && Array.isArray(value)) return value.map((item) => predecessorText(item as Dependency, before, after)).join(', ')
  if (field === 'calendar') return calendarText(value as Doc['project']['calendar'])
  if (field === 'columns' && Array.isArray(value)) return columnsText(value as CustomColumn[])
  return genericText(value)
}

function display(field: string, value: unknown, before: Doc, after: Doc): FormatValue {
  const text = valueText(field, value, before, after)
  return { text, long: field === 'notes' || text.includes('\n') || text.length > 140 }
}

function changeLine(change: FieldChange, before: Doc, after: Doc): ChangeLine {
  return {
    label: fieldLabel(change.field, before, after),
    before: display(change.field, change.before, before, after),
    after: display(change.field, change.after, before, after),
  }
}

function nonEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value as object).length > 0
  return true
}

function taskDetails(task: Task, before: Doc, after: Doc): TaskDetails {
  const source = task as unknown as Record<string, unknown>
  const lines: DetailLine[] = []
  for (const field of detailOrder) {
    const value = source[field]
    if (!nonEmpty(value)) continue
    lines.push({ label: fieldLabel(field, before, after), value: display(field, value, before, after) })
  }
  for (const key of Object.keys(task.custom ?? {}).sort()) {
    const value = task.custom?.[key]
    if (!nonEmpty(value)) continue
    const field = `custom.${key}`
    lines.push({ label: fieldLabel(field, before, after), value: display(field, value, before, after) })
  }
  return { id: task.id, name: task.name, lines }
}

function title(kind: 'Added task' | 'Removed task' | 'Changed task', count: number): string {
  return `${kind}${count === 1 ? '' : 's'} (${count})`
}

function cap<T>(kind: 'Added task' | 'Removed task' | 'Changed task', all: T[], limit: number): TaskSection<T> {
  return {
    title: title(kind, all.length),
    total: all.length,
    entries: all.slice(0, limit),
    hidden: Math.max(0, all.length - limit),
  }
}

/** Formats a document diff for human review without exposing raw JSON structures. */
export function formatDiff(diff: DocDiff, before: Doc, after: Doc, limit = 200): FormattedDiff {
  const addedTasks = diff.added.map((task) => taskDetails(task, before, after))
  const removedTasks = diff.removed.map((task) => taskDetails(task, before, after))
  const changedTasks = diff.changed.map((task) => ({
    id: task.id,
    name: task.name,
    lines: task.fields.map((field) => changeLine(field, before, after)),
  }))
  const added = cap('Added task', addedTasks, limit)
  const removed = cap('Removed task', removedTasks, limit)
  const changed = cap('Changed task', changedTasks, limit)
  return {
    project: diff.project.map((field) => changeLine(field, before, after)),
    added,
    removed,
    changed,
    reordered: diff.reordered,
    hidden: added.hidden + removed.hidden + changed.hidden,
  }
}
