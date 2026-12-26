// Turns user input for one cell into changes on a task.
import { WorkCalendar, isISODate } from './calendar'
import { parsePredecessors, type Refs } from './predecessors'
import type { Computed, Schedule } from './schedule'
import { STATUSES, STATUS_LABELS, type Doc, type Status, type Task } from './types'

export function refsFor(schedule: Schedule): Refs {
  const list = [...schedule.tasks.values()]
  return { ids: list.map((c) => c.id), byWbs: new Map(list.map((c) => [c.wbs, c.id])) }
}

/** Fields a summary row derives from its children. */
export const ROLLED_UP = new Set(['duration', 'start', 'end', 'percent', 'cost', 'hours', 'baseline_start', 'baseline_end'])

const set = <K extends keyof Task>(task: Task, key: K, value: Task[K] | undefined) => {
  if (value === undefined || value === '') delete task[key]
  else task[key] = value
}

export function parseNumber(text: string, label: string, max = 1e12): number {
  const cleaned = text.replace(/[\s,%€$£¥]/g, '')
  const value = cleaned === '' ? 0 : Number(cleaned)
  if (!Number.isFinite(value) || value < 0 || value > max) throw new Error(`${label} must be a number from 0 to ${max}.`)
  return value
}

const date = (text: string, label: string): string | undefined => {
  if (text && !isISODate(text)) throw new Error(`${label} must be a date (YYYY-MM-DD).`)
  return text || undefined
}

export function applyEdit(doc: Doc, schedule: Schedule, id: string, key: string, input: string | boolean): void {
  const task = doc.tasks.find((t) => t.id === id)
  const computed: Computed | undefined = schedule.tasks.get(id)
  if (!task || !computed) return
  if (computed.summary && ROLLED_UP.has(key)) throw new Error('This value is rolled up from the child tasks.')
  const text = typeof input === 'string' ? input.trim() : ''

  if (key.startsWith('custom:')) {
    const column = doc.project.columns?.find((c) => `custom:${c.id}` === key)
    if (!column) return
    let value: string | number | boolean | undefined = text || undefined
    if (column.type === 'checkbox') value = input === true || text === 'true' || undefined
    else if (column.type === 'number' && text) value = parseNumber(text, column.name)
    else if (column.type === 'date') value = date(text, column.name)
    const custom = { ...task.custom }
    if (value === undefined) delete custom[column.id]
    else custom[column.id] = value
    set(task, 'custom', Object.keys(custom).length ? custom : undefined)
    return
  }

  switch (key) {
    case 'name':
      task.name = text
      break
    case 'status': {
      const status = STATUSES.find((s) => s === text || STATUS_LABELS[s].toLowerCase() === text.toLowerCase())
      if (!status) throw new Error(`Unknown status "${text}".`)
      task.status = status as Status
      break
    }
    case 'assignee':
      set(task, 'assignee', text)
      break
    case 'duration':
      task.duration = Math.round(parseNumber(text.replace(/d$/i, ''), 'Duration', 10000))
      break
    case 'start':
      set(task, 'start_no_earlier_than', date(text, 'Start date'))
      break
    case 'end': {
      const end = date(text, 'End date')
      if (!end || end === computed.end) break
      if (end < computed.start) throw new Error('The end date is before the start date.')
      task.duration = new WorkCalendar(doc.project.calendar).count(computed.start, end)
      break
    }
    case 'predecessors': {
      const deps = parsePredecessors(text, refsFor(schedule), id)
      set(task, 'predecessors', deps.length ? deps : undefined)
      break
    }
    case 'percent':
      set(task, 'percent_complete', Math.round(parseNumber(text, '% Complete', 100)) || undefined)
      break
    case 'cost':
      set(task, 'est_cost', parseNumber(text, 'Est. Cost') || undefined)
      break
    case 'hours':
      set(task, 'est_hours', parseNumber(text, 'Est. Hours') || undefined)
      break
    case 'baseline_start':
      set(task, 'baseline_start', date(text, 'Baseline start'))
      break
    case 'baseline_end':
      set(task, 'baseline_end', date(text, 'Baseline end'))
      break
    case 'notes':
      set(task, 'notes', typeof input === 'string' ? input.replace(/\r\n/g, '\n') : undefined)
      break
  }
}

/** Records the current dates of every task as the baseline. */
export function setBaseline(doc: Doc, schedule: Schedule): void {
  for (const task of doc.tasks) {
    const c = schedule.tasks.get(task.id)!
    if (c.summary) continue
    task.baseline_start = c.start
    task.baseline_end = c.end
  }
}

/** The document as it is written to disk: derived dates on leaves only. */
export function forSave(doc: Doc, schedule: Schedule): Doc {
  return {
    ...doc,
    tasks: doc.tasks.map((task) => {
      const c = schedule.tasks.get(task.id)!
      if (!c.summary) return { ...task, duration: c.duration, start: c.start, end: c.end }
      const { duration, start, end, start_no_earlier_than, percent_complete, est_cost, est_hours, baseline_start, baseline_end, ...rest } = task
      return rest
    }),
  }
}
