// Small helpers for engine tests.
import { computeSchedule } from './schedule'
import type { Dependency, DepType, Doc, Task } from './types'

export const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, name: id, status: 'not_started', duration: 1, ...extra })

export const dep = (id: string, type: DepType = 'FS', lag = 0): Dependency => ({ id, type, ...(lag && { lag }) })

/** 2027-01-04 is a Monday. */
export const doc = (tasks: Task[], holidays: string[] = []): Doc => ({
  schema_version: 1,
  project: {
    name: 'Test',
    start_date: '2027-01-04',
    currency: '€',
    calendar: { workdays: ['mon', 'tue', 'wed', 'thu', 'fri'], holidays: holidays.map((date) => ({ date })) },
  },
  tasks,
})

export const run = (d: Doc) => {
  const s = computeSchedule(d)
  return { s, t: (id: string) => s.tasks.get(id)! }
}
