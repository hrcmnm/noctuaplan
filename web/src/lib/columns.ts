import { formatPredecessors } from './predecessors'
import type { Computed, Schedule } from './schedule'
import { STATUSES, STATUS_LABELS, type CustomColumn, type Doc, type Task } from './types'

export type Editor = 'none' | 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'percent' | 'notes'

export interface Column {
  key: string
  title: string
  width: number
  editor: Editor
  align?: 'right' | 'center'
  hidden?: boolean
  options?: { value: string; label: string }[]
}

const builtin: Column[] = [
  { key: 'row', title: '#', width: 44, editor: 'none', align: 'right' },
  { key: 'wbs', title: 'WBS', width: 66, editor: 'none' },
  { key: 'name', title: 'Task Name', width: 290, editor: 'text' },
  { key: 'status', title: 'Status', width: 116, editor: 'select', options: STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })) },
  { key: 'assignee', title: 'Assignee', width: 120, editor: 'text' },
  { key: 'duration', title: 'Duration', width: 76, editor: 'number', align: 'right' },
  { key: 'start', title: 'Start Date', width: 106, editor: 'date' },
  { key: 'end', title: 'End Date', width: 106, editor: 'date' },
  { key: 'predecessors', title: 'Predecessors', width: 120, editor: 'text' },
  { key: 'percent', title: '% Complete', width: 96, editor: 'percent', align: 'right' },
  { key: 'cost', title: 'Est. Cost', width: 96, editor: 'number', align: 'right' },
  { key: 'hours', title: 'Est. Hours', width: 84, editor: 'number', align: 'right' },
  { key: 'baseline_start', title: 'Baseline Start', width: 108, editor: 'date' },
  { key: 'baseline_end', title: 'Baseline End', width: 108, editor: 'date' },
  { key: 'notes', title: 'Notes', width: 64, editor: 'notes', align: 'center' },
  { key: 'early_start', title: 'Early Start', width: 100, editor: 'none', hidden: true },
  { key: 'early_finish', title: 'Early Finish', width: 100, editor: 'none', hidden: true },
  { key: 'late_start', title: 'Late Start', width: 100, editor: 'none', hidden: true },
  { key: 'late_finish', title: 'Late Finish', width: 100, editor: 'none', hidden: true },
  { key: 'float', title: 'Total Float', width: 88, editor: 'none', align: 'right', hidden: true },
]

const fromCustom = (c: CustomColumn): Column => ({
  key: `custom:${c.id}`,
  title: c.name,
  width: 110,
  editor: c.type === 'dropdown' ? 'select' : c.type,
  align: c.type === 'number' ? 'right' : c.type === 'checkbox' ? 'center' : undefined,
  options: c.type === 'dropdown' ? [{ value: '', label: '' }, ...(c.options ?? []).map((o) => ({ value: o, label: o }))] : undefined,
})

export interface ColumnPrefs {
  order: string[]
  hidden: Record<string, boolean>
  widths: Record<string, number>
}

/** Every column of a project, in the user's order with their widths. */
export function allColumns(doc: Doc, prefs: ColumnPrefs): (Column & { visible: boolean })[] {
  const columns = [...builtin, ...(doc.project.columns ?? []).map(fromCustom)]
  const rank = (key: string, fallback: number) => {
    const i = prefs.order.indexOf(key)
    return i < 0 ? prefs.order.length + fallback : i
  }
  return columns
    .map((c, i) => ({ column: c, rank: rank(c.key, i) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ column }) => ({ ...column, width: prefs.widths[column.key] ?? column.width, visible: !(prefs.hidden[column.key] ?? column.hidden) }))
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

/** What a cell shows. */
export function cellText(key: string, task: Task, c: Computed, schedule: Schedule, currency: string): string {
  switch (key) {
    case 'row': return String(c.row)
    case 'wbs': return c.wbs
    case 'name': return task.name
    case 'status': return STATUS_LABELS[task.status]
    case 'assignee': return task.assignee ?? ''
    case 'duration': return `${c.duration}d`
    case 'start': return c.start
    case 'end': return c.end
    case 'predecessors': return formatPredecessors(task.predecessors, (id) => schedule.tasks.get(id)?.row)
    case 'percent': return `${c.percent}%`
    case 'cost': return c.cost ? `${currency}${number.format(c.cost)}` : ''
    case 'hours': return c.hours ? number.format(c.hours) : ''
    case 'baseline_start': return c.baselineStart ?? ''
    case 'baseline_end': return c.baselineEnd ?? ''
    case 'notes': return task.notes ? '●' : ''
    case 'early_start': return c.earlyStart
    case 'early_finish': return c.earlyFinish
    case 'late_start': return c.lateStart
    case 'late_finish': return c.lateFinish
    case 'float': return `${c.float}d`
    default: return String(task.custom?.[key.slice('custom:'.length)] ?? '')
  }
}

/** What an editor starts with. */
export function editValue(key: string, task: Task, c: Computed, schedule: Schedule): string {
  switch (key) {
    case 'status': return task.status
    case 'duration': return String(c.duration)
    case 'percent': return String(c.percent)
    case 'cost': return c.cost ? String(c.cost) : ''
    case 'hours': return c.hours ? String(c.hours) : ''
    case 'start': return task.start_no_earlier_than && !c.pushed ? task.start_no_earlier_than : c.start
    default: return cellText(key, task, c, schedule, '')
  }
}
