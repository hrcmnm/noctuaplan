import type { Task } from './types'

export interface OutlineEntry {
  depth: number
  wbs: string
  row: number
  children: number[]
}

/** Depth, WBS code and children for tasks given in outline order. */
export function outline(tasks: Task[]): OutlineEntry[] {
  const index = new Map(tasks.map((t, i) => [t.id, i]))
  const entries: OutlineEntry[] = []
  let roots = 0
  tasks.forEach((task, i) => {
    const p = task.parent_id === undefined ? undefined : index.get(task.parent_id)
    const parent = p === undefined ? undefined : entries[p]
    let wbs: string
    if (parent) {
      parent.children.push(i)
      wbs = `${parent.wbs}.${parent.children.length}`
    } else {
      wbs = String(++roots)
    }
    entries.push({ depth: parent ? parent.depth + 1 : 0, wbs, row: i + 1, children: [] })
  })
  return entries
}

/** Index just past the subtree rooted at tasks[i]. */
function subtreeEnd(tasks: Task[], i: number): number {
  const ids = new Set([tasks[i].id])
  let end = i + 1
  while (end < tasks.length && tasks[end].parent_id && ids.has(tasks[end].parent_id!)) ids.add(tasks[end++].id)
  return end
}

/** The selected ids that have no selected ancestor, in outline order. */
export function selectionRoots(tasks: Task[], ids: ReadonlySet<string>): string[] {
  const covered = new Set<string>()
  const roots: string[] = []
  for (const t of tasks) {
    const inside = t.parent_id !== undefined && covered.has(t.parent_id)
    if (inside || ids.has(t.id)) covered.add(t.id)
    if (!inside && ids.has(t.id)) roots.push(t.id)
  }
  return roots
}

const setParent = (task: Task, parent: string | undefined) => {
  if (parent) task.parent_id = parent
  else delete task.parent_id
}

/** Makes each selected row a child of the sibling above it. Mutates tasks. */
export function indent(tasks: Task[], ids: ReadonlySet<string>): boolean {
  let changed = false
  for (const id of selectionRoots(tasks, ids)) {
    const i = tasks.findIndex((t) => t.id === id)
    let j = i - 1
    while (j >= 0 && tasks[j].parent_id !== tasks[i].parent_id) {
      if (tasks[j].id === tasks[i].parent_id) j = -1
      else j--
    }
    if (j < 0) continue
    setParent(tasks[i], tasks[j].id)
    changed = true
  }
  return changed
}

/** Moves each selected subtree out to follow its former parent. Mutates tasks. */
export function outdent(tasks: Task[], ids: ReadonlySet<string>): boolean {
  let changed = false
  for (const id of selectionRoots(tasks, ids).reverse()) {
    const i = tasks.findIndex((t) => t.id === id)
    const p = tasks.findIndex((t) => t.id === tasks[i].parent_id)
    if (p < 0) continue
    const block = tasks.splice(i, subtreeEnd(tasks, i) - i)
    setParent(block[0], tasks[p].parent_id)
    tasks.splice(subtreeEnd(tasks, p), 0, ...block)
    changed = true
  }
  return changed
}

export type DropPosition = 'before' | 'after' | 'inside'

/** Moves whole subtrees next to (or into) the target row. Mutates tasks. */
export function move(tasks: Task[], ids: ReadonlySet<string>, targetId: string, position: DropPosition): boolean {
  const roots = selectionRoots(tasks, ids)
  for (let t = tasks.find((x) => x.id === targetId); t; t = tasks.find((x) => x.id === t!.parent_id)) {
    if (roots.includes(t.id)) return false
  }
  const blocks: Task[] = []
  for (const id of roots) {
    const i = tasks.findIndex((t) => t.id === id)
    blocks.push(...tasks.splice(i, subtreeEnd(tasks, i) - i))
  }
  const at = tasks.findIndex((t) => t.id === targetId)
  if (at < 0 || !blocks.length) return false
  const parent = position === 'inside' ? targetId : tasks[at].parent_id
  for (const t of blocks) if (roots.includes(t.id)) setParent(t, parent)
  tasks.splice(position === 'before' ? at : subtreeEnd(tasks, at), 0, ...blocks)
  return true
}

export const newId = (): string => {
  // crypto.randomUUID needs a secure context, which plain-HTTP team servers are not.
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/**
 * Inserts an empty task on the line below `afterId`: as first child when that
 * row is an open summary, otherwise as its next sibling. Mutates tasks.
 */
export function insertBelow(tasks: Task[], afterId: string | undefined, open: boolean): string {
  const task: Task = { id: newId(), name: 'New task', status: 'not_started', duration: 1 }
  const i = tasks.findIndex((t) => t.id === afterId)
  if (i < 0) {
    tasks.push(task)
  } else if (open && tasks[i + 1]?.parent_id === afterId) {
    task.parent_id = afterId
    tasks.splice(i + 1, 0, task)
  } else {
    setParent(task, tasks[i].parent_id)
    tasks.splice(subtreeEnd(tasks, i), 0, task)
  }
  return task.id
}

/** Removes the selected subtrees and every dependency that pointed into them. */
export function remove(tasks: Task[], ids: ReadonlySet<string>): Task[] {
  const gone = new Set<string>()
  for (const t of tasks) if (ids.has(t.id) || (t.parent_id && gone.has(t.parent_id))) gone.add(t.id)
  const kept = tasks.filter((t) => !gone.has(t.id))
  for (const t of kept) {
    if (!t.predecessors) continue
    t.predecessors = t.predecessors.filter((d) => !gone.has(d.id))
    if (!t.predecessors.length) delete t.predecessors
  }
  return kept
}
