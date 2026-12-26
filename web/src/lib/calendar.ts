import { WEEKDAYS, type ISODate, type Project } from './types'

const DAY_MS = 86_400_000

/** Days since 1970-01-01, computed in UTC so time zones never shift dates. */
export const toDay = (iso: ISODate): number => Date.parse(`${iso}T00:00:00Z`) / DAY_MS
export const toISO = (day: number): ISODate => new Date(day * DAY_MS).toISOString().slice(0, 10)
/** Monday is 0. */
export const weekday = (day: number): number => (((day + 3) % 7) + 7) % 7
export const today = (): ISODate => {
  const d = new Date()
  return toISO(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}
export const isISODate = (s: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toDay(s)) && toISO(toDay(s)) === s && s >= '1990-01-01' && s <= '2200-12-31'

const BASE = toDay('1990-01-01')

/**
 * Maps calendar days to working-day indices. Index n is the n-th working day
 * since 1990-01-01; the scheduler does all its arithmetic on these indices.
 */
export class WorkCalendar {
  private readonly days: number[] = []
  private scanned = BASE - 1
  private readonly week: boolean[]
  private readonly holidays: Set<number>

  constructor(calendar: Project['calendar']) {
    this.week = WEEKDAYS.map((w) => calendar.workdays.includes(w))
    if (!this.week.includes(true)) this.week.fill(true)
    this.holidays = new Set((calendar.holidays ?? []).map((h) => toDay(h.date)))
  }

  isWorking(day: number): boolean {
    return this.week[weekday(day)] && !this.holidays.has(day)
  }

  private scan(): void {
    this.scanned++
    if (this.isWorking(this.scanned)) this.days.push(this.scanned)
  }

  /** Index of the first working day on or after `day`. */
  indexOf(day: number): number {
    while (this.scanned < day || !this.days.length || this.days[this.days.length - 1] < day) this.scan()
    let lo = 0
    let hi = this.days.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.days[mid] < day) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  dayAt(index: number): number {
    const i = Math.max(0, index)
    while (this.days.length <= i) this.scan()
    return this.days[i]
  }

  /** Working days in the inclusive range. */
  count(from: ISODate, to: ISODate): number {
    return Math.max(0, this.indexOf(toDay(to) + 1) - this.indexOf(toDay(from)))
  }
}
