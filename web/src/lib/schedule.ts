// Scheduling engine: forward pass (dependency cascade), roll-ups and the
// Critical Path Method. All arithmetic is on working-day "boundaries": boundary
// b is the start of working day b, so a task occupies [es, es + duration).
import { WorkCalendar, toDay, toISO } from './calendar'
import { outline, type OutlineEntry } from './tree'
import type { Dependency, DepType, Doc, ISODate, Task } from './types'

export interface Computed extends OutlineEntry {
  id: string
  summary: boolean
  milestone: boolean
  start: ISODate
  end: ISODate
  duration: number
  percent: number
  cost: number
  hours: number
  baselineStart?: ISODate
  baselineEnd?: ISODate
  es: number
  ef: number
  ls: number
  lf: number
  float: number
  critical: boolean
  earlyStart: ISODate
  earlyFinish: ISODate
  lateStart: ISODate
  lateFinish: ISODate
  /** The requested start date is overridden by a predecessor. */
  pushed: boolean
}

export interface Link {
  pred: string
  succ: string
  type: DepType
  lag: number
  critical: boolean
}

export interface Ignored {
  pred: string
  succ: string
  /** Task names along the loop. */
  path: string[]
}

export interface Schedule {
  tasks: Map<string, Computed>
  links: Link[]
  /** Dependencies left out because they would form a loop. */
  ignored: Ignored[]
  start: ISODate
  end: ISODate
}

/** Whether a zero-length point falls at the start or the end of its date. */
type Side = 'start' | 'end'

interface Node extends Computed {
  task: Task
  parent?: number
  startSide: Side
  finishSide: Side
  deps: { pred: number; type: DepType; lag: number }[]
}

// Every task has an entry node (2i) and, for summaries, a separate exit node
// (2i + 1) that is complete only once all children are scheduled.
const entry = (i: number) => 2 * i
const exit = (nodes: Node[], i: number) => (nodes[i].summary ? 2 * i + 1 : 2 * i)

function topological(edges: number[][]): number[] | null {
  const incoming = new Array<number>(edges.length).fill(0)
  for (const out of edges) for (const v of out) incoming[v]++
  const order = incoming.flatMap((n, v) => (n ? [] : [v]))
  for (let head = 0; head < order.length; head++) {
    for (const v of edges[order[head]]) if (--incoming[v] === 0) order.push(v)
  }
  return order.length === edges.length ? order : null
}

function findPath(edges: number[][], from: number, to: number): number[] | null {
  const previous = new Map<number, number>([[from, from]])
  const queue = [from]
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]
    if (u === to) {
      const path = [u]
      while (path[0] !== from) path.unshift(previous.get(path[0])!)
      return path
    }
    for (const v of edges[u]) {
      if (!previous.has(v)) {
        previous.set(v, u)
        queue.push(v)
      }
    }
  }
  return null
}

function buildGraph(nodes: Node[], ignored: Ignored[]): number[] {
  const hierarchy = (): number[][] => {
    const edges: number[][] = Array.from({ length: nodes.length * 2 }, () => [])
    nodes.forEach((n, i) => {
      if (n.parent === undefined) return
      edges[entry(n.parent)].push(entry(i))
      edges[exit(nodes, i)].push(exit(nodes, n.parent))
    })
    return edges
  }
  const all = hierarchy()
  nodes.forEach((n, i) => n.deps.forEach((d) => all[exit(nodes, d.pred)].push(entry(i))))
  const order = topological(all)
  if (order) return order

  // There is a loop: add dependencies one at a time and drop the offenders.
  const edges = hierarchy()
  nodes.forEach((n, i) => {
    n.deps = n.deps.filter((d) => {
      const loop = findPath(edges, entry(i), exit(nodes, d.pred))
      if (!loop) {
        edges[exit(nodes, d.pred)].push(entry(i))
        return true
      }
      const names = [d.pred, ...loop.map((v) => v >> 1), d.pred].map((k) => nodes[k].task.name)
      ignored.push({ pred: nodes[d.pred].id, succ: n.id, path: names.filter((x, k) => x !== names[k - 1]) })
      return false
    })
  })
  return topological(edges)!
}

export function computeSchedule(doc: Doc): Schedule {
  const cal = new WorkCalendar(doc.project.calendar)
  const index = new Map(doc.tasks.map((t, i) => [t.id, i]))
  const info = outline(doc.tasks)
  const projectStart = cal.indexOf(toDay(doc.project.start_date))

  const nodes: Node[] = doc.tasks.map((task, i) => ({
    ...info[i],
    task,
    id: task.id,
    parent: task.parent_id === undefined ? undefined : index.get(task.parent_id),
    summary: info[i].children.length > 0,
    milestone: false,
    deps: (task.predecessors ?? []).flatMap((d: Dependency) => {
      const pred = index.get(d.id)
      return pred === undefined || pred === i ? [] : [{ pred, type: d.type, lag: d.lag ?? 0 }]
    }),
    start: '', end: '', duration: 0, percent: 0, cost: 0, hours: 0,
    es: 0, ef: 0, ls: 0, lf: 0, float: 0, critical: false, pushed: false,
    earlyStart: '', earlyFinish: '', lateStart: '', lateFinish: '',
    startSide: 'start', finishSide: 'end',
  }))

  const ignored: Ignored[] = []
  const order = buildGraph(nodes, ignored)

  // Dependencies on a summary apply to every task inside it.
  const inherited = (i: number) => {
    const deps = [...nodes[i].deps]
    for (let p = nodes[i].parent; p !== undefined; p = nodes[p].parent) deps.push(...nodes[p].deps)
    return deps
  }
  const dateAt = (boundary: number, side: Side) => toISO(cal.dayAt(side === 'end' ? boundary - 1 : boundary))
  const effective = new Map<number, Node['deps']>()

  const scheduleLeaf = (i: number) => {
    const n = nodes[i]
    const t = n.task
    const d = t.duration ?? 1
    const deps = inherited(i)
    effective.set(i, deps)
    const requested = t.start_no_earlier_than ?? (deps.length ? undefined : doc.project.start_date)
    const own = requested === undefined ? -1 : cal.indexOf(toDay(requested))
    const bounds = deps.map(({ pred, type, lag }) => {
      const p = nodes[pred]
      const fromFinish = type === 'FS' || type === 'FF'
      const at = (fromFinish ? p.ef : p.es) + lag - (type === 'FF' || type === 'SF' ? d : 0)
      return { at, side: fromFinish ? p.finishSide : p.startSide }
    })
    const es = bounds.reduce((max, b) => Math.max(max, b.at), Math.max(0, own))
    let side: Side = 'start'
    if (d === 0 && own < es) {
      const binding = bounds.filter((b) => b.at === es)
      if (binding.length && binding.every((b) => b.side === 'end') && es > 0) side = 'end'
    }
    n.duration = d
    n.milestone = d === 0
    n.es = es
    n.ef = es + d
    n.startSide = d ? 'start' : side
    n.finishSide = d ? 'end' : side
    n.start = dateAt(n.es, n.startSide)
    n.end = dateAt(n.ef, n.finishSide)
    n.pushed = t.start_no_earlier_than !== undefined && es > own
    n.percent = t.percent_complete ?? 0
    n.cost = t.est_cost ?? 0
    n.hours = t.est_hours ?? 0
    n.baselineStart = t.baseline_start
    n.baselineEnd = t.baseline_end
  }

  const min = <T>(list: T[]) => list.reduce((a, b) => (b < a ? b : a))
  const max = <T>(list: T[]) => list.reduce((a, b) => (b > a ? b : a))

  const rollUp = (i: number) => {
    const n = nodes[i]
    const kids = n.children.map((k) => nodes[k])
    n.es = min(kids.map((k) => k.es))
    n.ef = max(kids.map((k) => k.ef))
    n.startSide = kids.some((k) => k.es === n.es && k.startSide === 'end') ? 'end' : 'start'
    n.finishSide = kids.some((k) => k.ef === n.ef && k.finishSide === 'start') ? 'start' : 'end'
    n.start = min(kids.map((k) => k.start))
    n.end = max(kids.map((k) => k.end))
    const baselineStarts = kids.flatMap((k) => k.baselineStart ?? [])
    const baselineEnds = kids.flatMap((k) => k.baselineEnd ?? [])
    n.baselineStart = baselineStarts.length ? min(baselineStarts) : undefined
    n.baselineEnd = baselineEnds.length ? max(baselineEnds) : undefined
    // Sum money and hours in hundredths so decimals add exactly.
    n.cost = kids.reduce((s, k) => s + Math.round(k.cost * 100), 0) / 100
    n.hours = kids.reduce((s, k) => s + Math.round(k.hours * 100), 0) / 100
  }

  for (const v of order) {
    const i = v >> 1
    if (!nodes[i].summary) scheduleLeaf(i)
    else if (v & 1) rollUp(i)
  }

  // Duration-weighted progress over the leaves; children follow parents, so a
  // reverse walk sees every subtree before its summary.
  const totals = nodes.map(() => ({ days: 0, done: 0, count: 0, percent: 0 }))
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    const sum = totals[i]
    if (n.summary) {
      n.duration = sum.days === 0 && n.start === n.end ? 0 : cal.count(n.start, n.end)
      n.percent = Math.round(sum.days ? sum.done / sum.days : sum.percent / sum.count)
    } else {
      Object.assign(sum, { days: n.duration, done: n.duration * n.percent, count: 1, percent: n.percent })
    }
    if (n.parent !== undefined) {
      const up = totals[n.parent]
      up.days += sum.days
      up.done += sum.done
      up.count += sum.count
      up.percent += sum.percent
    }
  }

  // Backward pass.
  const leaves = nodes.filter((n) => !n.summary)
  const finish = leaves.reduce((m, n) => Math.max(m, n.ef), projectStart)
  for (const n of leaves) n.lf = finish
  const leavesOf = (i: number): number[] => (nodes[i].summary ? nodes[i].children.flatMap(leavesOf) : [i])

  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k] >> 1
    const n = nodes[i]
    if (n.summary) continue
    n.ls = n.lf - n.duration
    for (const { pred, type, lag } of effective.get(i)!) {
      const fromStart = type === 'SS' || type === 'SF'
      const limit = (type === 'FS' || type === 'SS' ? n.ls : n.lf) - lag
      for (const j of leavesOf(pred)) {
        const p = nodes[j]
        // Only the tasks that open a summary can delay its start.
        if (fromStart && p.es !== nodes[pred].es) continue
        p.lf = Math.min(p.lf, fromStart ? limit + p.duration : limit)
      }
    }
  }

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (n.summary) {
      const kids = n.children.map((c) => nodes[c])
      n.ls = min(kids.map((c) => c.ls))
      n.lf = max(kids.map((c) => c.lf))
      n.float = min(kids.map((c) => c.float))
    } else {
      n.float = n.ls - n.es
    }
    n.critical = n.float <= 0
    const empty = n.es === n.ef
    n.earlyStart = n.start
    n.earlyFinish = n.end
    n.lateStart = dateAt(n.ls, empty ? n.startSide : 'start')
    n.lateFinish = dateAt(n.lf, empty ? n.finishSide : 'end')
  }

  const links: Link[] = []
  for (const n of nodes) {
    for (const { pred, type, lag } of n.deps) {
      const p = nodes[pred]
      const from = type === 'FS' || type === 'FF' ? p.ef : p.es
      const to = type === 'FS' || type === 'SS' ? n.es : n.ef
      links.push({ pred: p.id, succ: n.id, type, lag, critical: p.critical && n.critical && to === from + lag })
    }
  }

  const first = nodes.reduce((m, n) => (n.start < m ? n.start : m), nodes[0]?.start ?? doc.project.start_date)
  const last = nodes.reduce((m, n) => (n.end > m ? n.end : m), first)
  return { tasks: new Map(nodes.map((n) => [n.id, n])), links, ignored, start: first, end: last }
}
