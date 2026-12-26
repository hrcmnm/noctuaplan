import { isISODate, toDay, today, toISO } from './calendar'
import { applyEdit, refsFor } from './edit'
import { formatPredecessors, parsePredecessors } from './predecessors'
import { computeSchedule, type Schedule } from './schedule'
import { newId } from './tree'
import { STATUSES, STATUS_LABELS, WEEKDAYS, type CustomColumn, type Doc, type Task } from './types'

export function parseCSV(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const header = source.slice(0, source.indexOf('\n') + 1 || undefined)
  const delimiter = [',', ';', '\t'].reduce((best, d) => (header.split(d).length > header.split(best).length ? d : best))
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (source[i + 1] === '"') cell += source[++i]
      else quoted = false
    } else if (c === '"' && cell === '') {
      quoted = true
    } else if (c === delimiter) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && source[i + 1] === '\n') i++
      rows.push([...row, cell])
      row = []
      cell = ''
    } else {
      cell += c
    }
  }
  if (cell !== '' || row.length) rows.push([...row, cell])
  return rows.filter((r) => r.some((v) => v.trim() !== ''))
}

// Spreadsheets execute cells that start with these, so such text is quoted out.
const FORMULA = /^[=+\-@\t\r]/

export function toCSV(rows: (string | number | boolean)[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          let s = String(value)
          if (typeof value === 'string' && FORMULA.test(s)) s = `'${s}`
          return /[",;\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        })
        .join(','),
    )
    .join('\r\n')
    .concat('\r\n')
}

const HEADERS = ['Row', 'WBS', 'Task Name', 'Status', 'Assignee', 'Duration', 'Start Date', 'End Date', 'Predecessors', '% Complete', 'Est. Cost', 'Est. Hours', 'Baseline Start', 'Baseline End', 'Notes']

export function exportCSV(doc: Doc, schedule: Schedule): string {
  const columns = doc.project.columns ?? []
  const rows = doc.tasks.map((t) => {
    const c = schedule.tasks.get(t.id)!
    return [
      c.row, c.wbs, t.name, STATUS_LABELS[t.status], t.assignee ?? '', c.duration, c.start, c.end,
      formatPredecessors(t.predecessors, (id) => schedule.tasks.get(id)?.row),
      c.percent, c.cost, c.hours, c.baselineStart ?? '', c.baselineEnd ?? '', t.notes ?? '',
      ...columns.map((col) => t.custom?.[col.id] ?? ''),
    ]
  })
  return toCSV([[...HEADERS, ...columns.map((c) => c.name)], ...rows])
}

const ALIASES: Record<string, string[]> = {
  wbs: ['wbs', 'wbs code', 'outline number'],
  level: ['level', 'outline level', 'indent'],
  name: ['task name', 'name', 'task', 'title', 'primary column'],
  status: ['status'],
  assignee: ['assignee', 'assigned to', 'owner', 'resource names'],
  duration: ['duration', 'duration (days)'],
  start: ['start date', 'start'],
  end: ['end date', 'finish date', 'end', 'finish'],
  predecessors: ['predecessors'],
  percent: ['% complete', 'percent complete', 'progress'],
  cost: ['est. cost', 'cost', 'estimated cost'],
  hours: ['est. hours', 'hours', 'work', 'estimated hours'],
  baseline_start: ['baseline start'],
  baseline_end: ['baseline end', 'baseline finish'],
  notes: ['notes', 'description', 'comments'],
}

/** Accepts YYYY-MM-DD and the M/D/Y that US spreadsheets export. */
function csvDate(value: string): string | undefined {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value)
  const iso = us ? `${us[3].length === 2 ? '20' : ''}${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : value.slice(0, 10)
  return isISODate(iso) ? iso : undefined
}

export function importCSV(text: string, name: string): { doc: Doc; warnings: string[] } {
  const [header, ...rows] = parseCSV(text)
  if (!header) throw new Error('The CSV file is empty.')
  const keys = header.map((h) => h.trim().toLowerCase())
  const column = Object.fromEntries(Object.entries(ALIASES).map(([field, names]) => [field, keys.findIndex((k) => names.includes(k))]))
  if (column.name < 0) throw new Error('The CSV needs a "Task Name" column.')
  const known = new Set([...Object.values(column), keys.indexOf('row')])
  const custom: CustomColumn[] = header.flatMap((h, i) => (known.has(i) || !h.trim() ? [] : [{ id: `c${i + 1}`, name: h.trim(), type: 'text' as const }]))
  const cell = (row: string[], i: number) => (i < 0 ? '' : (row[i] ?? '').replace(/^'(?=[=+\-@\t\r])/, ''))
  const field = (row: string[], key: string) => cell(row, column[key]).trim()

  const warnings: string[] = []
  const tasks: Task[] = []
  const ancestors: { depth: number; id: string }[] = []
  for (const row of rows) {
    const rawName = cell(row, column.name)
    const wbs = field(row, 'wbs')
    const level = Number(field(row, 'level'))
    const depth = wbs ? wbs.split('.').length - 1 : level ? level - 1 : Math.floor((rawName.length - rawName.trimStart().length) / 2)
    while (ancestors.length && ancestors[ancestors.length - 1].depth >= depth) ancestors.pop()
    const task: Task = { id: newId(), name: rawName.trim(), status: 'not_started', duration: 1 }
    if (ancestors.length) task.parent_id = ancestors[ancestors.length - 1].id
    ancestors.push({ depth, id: task.id })
    const values = Object.fromEntries(custom.flatMap((c) => {
      const v = cell(row, Number(c.id.slice(1)) - 1)
      return v ? [[c.id, v]] : []
    }))
    if (Object.keys(values).length) task.custom = values
    tasks.push(task)
  }

  const starts = rows.map((row) => csvDate(field(row, 'start')))
  const doc: Doc = {
    schema_version: 1,
    project: {
      name,
      start_date: starts.reduce<string>((min, d) => (d && (!min || d < min) ? d : min), '') || today(),
      currency: '€',
      calendar: { workdays: WEEKDAYS.slice(0, 5) },
      ...(custom.length && { columns: custom }),
    },
    tasks,
  }

  const schedule = computeSchedule(doc)
  const refs = refsFor(schedule)
  rows.forEach((row, i) => {
    const task = tasks[i]
    const attempt = (key: string, value: string) => {
      if (!value) return
      try {
        applyEdit(doc, schedule, task.id, key, value)
      } catch (e) {
        if (!schedule.tasks.get(task.id)!.summary) warnings.push(`Row ${i + 1}, ${key}: ${(e as Error).message}`)
      }
    }
    const status = field(row, 'status')
    if (STATUSES.some((s) => [s, STATUS_LABELS[s].toLowerCase()].includes(status.toLowerCase()))) attempt('status', status)
    else if (status) warnings.push(`Row ${i + 1}: unknown status "${status}".`)
    attempt('assignee', field(row, 'assignee'))
    attempt('notes', field(row, 'notes'))
    const duration = field(row, 'duration').replace(/\s*(days?|d)$/i, '')
    const end = csvDate(field(row, 'end'))
    attempt('duration', duration)
    if (!duration && starts[i] && end && end >= starts[i]) {
      task.duration = Math.max(1, Math.round((toDay(end) - toDay(starts[i])) * (5 / 7)) + 1)
      attempt('end', toISO(toDay(end)))
    }
    attempt('percent', field(row, 'percent'))
    attempt('cost', field(row, 'cost'))
    attempt('hours', field(row, 'hours'))
    attempt('baseline_start', csvDate(field(row, 'baseline_start')) ?? '')
    attempt('baseline_end', csvDate(field(row, 'baseline_end')) ?? '')
    const preds = field(row, 'predecessors')
    if (preds) {
      try {
        const deps = parsePredecessors(preds, refs, task.id)
        if (deps.length) task.predecessors = deps
      } catch (e) {
        warnings.push(`Row ${i + 1}: ${(e as Error).message}`)
      }
    } else if (starts[i] && !schedule.tasks.get(task.id)!.summary) {
      task.start_no_earlier_than = starts[i]
    }
  })

  // Keep imported dates that are later than the dependencies require.
  const linked = computeSchedule(doc)
  tasks.forEach((task, i) => {
    const c = linked.tasks.get(task.id)!
    if (!c.summary && task.predecessors && starts[i] && starts[i] > c.start) task.start_no_earlier_than = starts[i]
  })
  for (const loop of linked.ignored) warnings.push(`Circular dependency removed: ${loop.path.join(' → ')}`)
  for (const loop of linked.ignored) {
    const task = tasks.find((t) => t.id === loop.succ)!
    task.predecessors = task.predecessors!.filter((d) => d.id !== loop.pred)
  }
  return { doc, warnings }
}
