// Geometry of the Gantt timeline.
import { toDay, toISO, weekday } from './calendar'
import type { DepType } from './types'

export type Zoom = 'day' | 'week' | 'month' | 'year'
export const PX_PER_DAY: Record<Zoom, number> = { day: 28, week: 10, month: 3.5, year: 1 }
export const ZOOM_MIN = 1
export const ZOOM_MAX = 112
export const ZOOM_BASE = PX_PER_DAY.day
export const ZOOM_STEP = 1.25
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const clampZoom = (pxPerDay: number): number => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, pxPerDay))
export const zoomLevel = (pxPerDay: number): Zoom => (pxPerDay >= 18 ? 'day' : pxPerDay >= 4 ? 'week' : 'month')
export const zoomPercent = (pxPerDay: number): number => Math.round((pxPerDay / ZOOM_BASE) * 100)
export const zoomSlider = (pxPerDay: number): number =>
  Math.round((Math.log(clampZoom(pxPerDay) / ZOOM_MIN) / Math.log(ZOOM_MAX / ZOOM_MIN)) * 100)
export const zoomFromSlider = (value: number): number => clampZoom(ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, value / 100))

export interface Range {
  origin: number
  days: number
}

export function timelineRange(start: string, end: string, pxPerDay: number, viewport: number): Range {
  const level = zoomLevel(pxPerDay)
  const first = toDay(start) - (level === 'month' ? 30 : 7)
  const origin = first - weekday(first)
  const last = toDay(end) + (level === 'month' ? 120 : 45)
  return { origin, days: Math.max(last - origin, Math.ceil(viewport / pxPerDay)) }
}

export interface Segment {
  from: number
  to: number
  label: string
}

/** The two header tiers, limited to the days [from, to]. */
export function headerTiers(pxPerDay: number, from: number, to: number): [Segment[], Segment[]] {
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
  const level = zoomLevel(pxPerDay)
  const month = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]}`
  const monthYear = split((iso) => iso.slice(0, 7), (iso) => `${month(iso)} ${iso.slice(0, 4)}`)
  if (level === 'day') return [monthYear, split((iso) => iso, (iso) => String(Number(iso.slice(8))))]
  if (level === 'week') return [monthYear, split((_, day) => String(day - weekday(day)), (iso) => String(Number(iso.slice(8))))]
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
