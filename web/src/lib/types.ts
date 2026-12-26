export type ISODate = string

export const STATUSES = ['not_started', 'in_progress', 'blocked', 'in_review', 'complete'] as const
export type Status = (typeof STATUSES)[number]
export const STATUS_LABELS: Record<Status, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  blocked: 'Blocked',
  in_review: 'In Review',
  complete: 'Complete',
}

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export const DEP_TYPES = ['FS', 'SS', 'FF', 'SF'] as const
export type DepType = (typeof DEP_TYPES)[number]
export const COLUMN_TYPES = ['text', 'number', 'dropdown', 'checkbox', 'date'] as const
export type ColumnType = (typeof COLUMN_TYPES)[number]

export interface Dependency {
  id: string
  type: DepType
  lag?: number
}

export interface Task {
  id: string
  parent_id?: string
  name: string
  status: Status
  assignee?: string
  duration?: number
  start_no_earlier_than?: ISODate
  start?: ISODate
  end?: ISODate
  percent_complete?: number
  est_cost?: number
  est_hours?: number
  baseline_start?: ISODate
  baseline_end?: ISODate
  predecessors?: Dependency[]
  notes?: string
  custom?: Record<string, string | number | boolean>
}

export interface CustomColumn {
  id: string
  name: string
  type: ColumnType
  options?: string[]
}

export interface Holiday {
  date: ISODate
  name?: string
}

export interface Project {
  name: string
  description?: string
  start_date: ISODate
  currency: string
  calendar: { workdays: string[]; holidays?: Holiday[] }
  columns?: CustomColumn[]
}

/** The project file. Tasks are flat and in outline (pre-order) sequence. */
export interface Doc {
  schema_version: 1
  project: Project
  tasks: Task[]
}
