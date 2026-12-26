// Geometry of the Gantt timeline.
import { toDay, toISO, weekday } from './calendar'
import type { DepType } from './types'

export type Zoom = 'day' | 'week' | 'month'
export const PX_PER_DAY: Record<Zoom, number> = { day: 28, week: 10, month: 3.5 }
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface Range {
  origin: number
  days: number
}

export function timelineRange(start: string, end: string, zoom: Zoom, viewport: number): Range {
  const first = toDay(start) - (zoom === 'month' ? 30 : 7)
  const origin = first - weekday(first)
  const last = toDay(end) + (zoom === 'month' ? 120 : 45)
  return { origin, days: Math.max(last - origin, Math.ceil(viewport / PX_PER_DAY[zoom])) }
}

export interface Segment {
  from: number
  to: number
  label: string
}

/** The two header tiers, limited to the days [from, to]. */
export function headerTiers(zoom: Zoom, from: number, to: number): [Segment[], Segment[]] {
  const split = (keyOf: (iso: string, day: number) => string, label: (iso: string) => string): Segment[] => {
    let start = from
    while (keyOf(toISO(start - 1), start - 1) === keyOf(toISO(start), start)) start--
    const segments: Segment[] = []
    let key = ''
    for (let day = start; ; day++) {
      const iso = toISO(day)
      const next = keyOf(iso, day)
      if (next !== key) {
        if (day > to) break
        segments.push({ from: day, to: day + 1, label: label(iso) })
        key = next
      } else segments[segments.length - 1].to = day + 1
    }
    return segments
  }
  const month = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]}`
  const monthYear = split((iso) => iso.slice(0, 7), (iso) => `${month(iso)} ${iso.slice(0, 4)}`)
  if (zoom === 'day') return [monthYear, split((iso) => iso, (iso) => String(Number(iso.slice(8))))]
  if (zoom === 'week') return [monthYear, split((_, day) => String(day - weekday(day)), (iso) => String(Number(iso.slice(8))))]
  return [split((iso) => iso.slice(0, 4), (iso) => iso.slice(0, 4)), split((iso) => iso.slice(0, 7), month)]
}

export interface Point {
  x: number
  y: number
}

/** An orthogonal connector with its arrow head. */
export function connector(type: DepType, from: Point, to: Point, rowHeight: number): { line: string; head: string } {
  const out = type === 'FS' || type === 'FF' ? 1 : -1
  const into = type === 'FS' || type === 'SS' ? -1 : 1
  const a = from.x + 9 * out
  const b = to.x + 9 * into
  let line: string
  if (out === into) {
    line = `H${out > 0 ? Math.max(a, b) : Math.min(a, b)}V${to.y}H${to.x}`
  } else if ((b - a) * out >= 0) {
    line = `H${a}V${to.y}H${to.x}`
  } else {
    // The target lies behind the source: go round between the rows.
    line = `H${a}V${from.y + Math.sign(to.y - from.y) * (rowHeight / 2)}H${b}V${to.y}H${to.x}`
  }
  return { line: `M${from.x},${from.y}${line}`, head: `M${to.x},${to.y}l${6 * into},-3.5v7z` }
}
