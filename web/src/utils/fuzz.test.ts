// Random editing sessions with fixed seeds, so a failure always reproduces.
import { describe, expect, it } from 'vitest'
import { dep, doc, task } from '../lib/fixtures'
import { computeSchedule } from '../lib/schedule'
import { indent, insertBelow, move, outdent, outline, remove } from '../lib/tree'
import { DEP_TYPES, type Doc } from '../lib/types'

/** mulberry32 */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const OPERATIONS = ['add', 'indent', 'outdent', 'delete', 'move', 'link'] as const
type Operation = (typeof OPERATIONS)[number]

function apply(d: Doc, operation: Operation, next: () => number) {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]
  const some = () => new Set(Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(d.tasks).id))
  if (operation === 'add' || !d.tasks.length) {
    const id = insertBelow(d.tasks, d.tasks.length ? pick(d.tasks).id : undefined, next() < 0.5)
    d.tasks.find((t) => t.id === id)!.duration = Math.floor(next() * 6)
  } else if (operation === 'indent') indent(d.tasks, some())
  else if (operation === 'outdent') outdent(d.tasks, some())
  else if (operation === 'delete') d.tasks = remove(d.tasks, new Set([pick(d.tasks).id]))
  else if (operation === 'move') move(d.tasks, some(), pick(d.tasks).id, pick(['before', 'after', 'inside'] as const))
  else {
    const from = pick(d.tasks)
    const to = pick(d.tasks)
    if (from !== to && !to.predecessors?.some((p) => p.id === from.id)) (to.predecessors ??= []).push(dep(from.id, pick(DEP_TYPES), Math.floor(next() * 7) - 2))
  }
}

function check(d: Doc) {
  const schedule = computeSchedule(d)
  const info = outline(d.tasks)
  const known = new Set(d.tasks.map((t) => t.id))
  expect(known.size).toBe(d.tasks.length)
  expect(schedule.ignored).toEqual([])

  // Outline order: each row's parent is on the path to the row above it.
  const path: string[] = []
  const siblings = new Map<string, number>()
  d.tasks.forEach((t, i) => {
    if (t.parent_id !== undefined) expect(path).toContain(t.parent_id)
    path.splice(t.parent_id === undefined ? 0 : path.indexOf(t.parent_id) + 1, Infinity, t.id)
    const n = (siblings.get(t.parent_id ?? '') ?? 0) + 1
    siblings.set(t.parent_id ?? '', n)
    const parentCode = t.parent_id === undefined ? '' : `${schedule.tasks.get(t.parent_id)!.wbs}.`
    expect(info[i].wbs).toBe(`${parentCode}${n}`)
    for (const p of t.predecessors ?? []) expect(known).toContain(p.id)

    // Every ancestor's dates bound this task.
    const c = schedule.tasks.get(t.id)!
    for (const id of path.slice(0, -1)) {
      const up = schedule.tasks.get(id)!
      expect(up.start <= c.start && up.end >= c.end, `${up.wbs} bounds ${c.wbs}`).toBe(true)
    }
    expect(c.float).toBeGreaterThanOrEqual(0)
  })
}

describe('random editing sessions', () => {
  it.each([1, 7, 42, 1234, 99991])('keeps the invariants for seed %i', (seed) => {
    const next = random(seed)
    let d = doc([task('first'), task('second')])
    const applied = new Set<Operation>()
    for (let step = 0; step < 300; step++) {
      const operation = next() < 0.25 ? 'add' : OPERATIONS[Math.floor(next() * OPERATIONS.length)]
      const draft = structuredClone(d)
      apply(draft, operation, next)
      // Like the app, reject a change that would create a circular dependency.
      if (computeSchedule(draft).ignored.length) continue
      if (JSON.stringify(draft) !== JSON.stringify(d)) applied.add(operation)
      d = draft
      check(d)
    }
    expect([...applied].sort()).toEqual([...OPERATIONS].sort())
  }, 30_000)
})
