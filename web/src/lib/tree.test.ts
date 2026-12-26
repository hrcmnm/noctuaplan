import { describe, expect, it } from 'vitest'
import { dep, task } from './fixtures'
import { indent, insertBelow, move, outdent, outline, remove, selectionRoots } from './tree'
import type { Task } from './types'

const rows = (): Task[] => [task('a'), task('b'), task('c'), task('d')]
const shape = (tasks: Task[]) => outline(tasks).map((e, i) => `${tasks[i].id}:${e.wbs}`).join(' ')
const ids = (...v: string[]) => new Set(v)

describe('WBS tree', () => {
  it('indents consecutive siblings under the row above', () => {
    const t = rows()
    expect(indent(t, ids('b', 'c'))).toBe(true)
    expect(shape(t)).toBe('a:1 b:1.1 c:1.2 d:2')
    indent(t, ids('c'))
    expect(shape(t)).toBe('a:1 b:1.1 c:1.1.1 d:2')
    expect(indent(t, ids('a'))).toBe(false)
  })

  it('outdents a subtree to just after its former parent', () => {
    const t = rows()
    indent(t, ids('b', 'c', 'd'))
    expect(outdent(t, ids('b'))).toBe(true)
    expect(shape(t)).toBe('a:1 c:1.1 d:1.2 b:2')
    outdent(t, ids('c', 'd'))
    expect(shape(t)).toBe('a:1 c:2 d:3 b:4')
    expect(outdent(t, ids('a'))).toBe(false)
  })

  it('moves a parent with its whole subtree', () => {
    const t = rows()
    indent(t, ids('b'))
    expect(move(t, ids('a', 'b'), 'd', 'after')).toBe(true)
    expect(shape(t)).toBe('c:1 d:2 a:3 b:3.1')
    move(t, ids('a'), 'c', 'inside')
    expect(shape(t)).toBe('c:1 a:1.1 b:1.1.1 d:2')
    expect(move(t, ids('c'), 'b', 'after')).toBe(false)
  })

  it('inserts below the current row', () => {
    const t = rows()
    indent(t, ids('b'))
    const child = insertBelow(t, 'a', true)
    expect(t[1]).toMatchObject({ id: child, parent_id: 'a' })
    const sibling = insertBelow(t, 'a', false)
    expect(t[3].id).toBe(sibling)
    expect(t[3].parent_id).toBeUndefined()
    insertBelow(t, undefined, false)
    expect(t).toHaveLength(7)
  })

  it('removes subtrees and the dependencies pointing at them', () => {
    const t = rows()
    indent(t, ids('b'))
    t[3].predecessors = [dep('b'), dep('c')]
    const kept = remove(t, ids('a'))
    expect(kept.map((x) => x.id)).toEqual(['c', 'd'])
    expect(kept[1].predecessors).toEqual([dep('c')])
    expect(selectionRoots(rows(), ids('b', 'a'))).toEqual(['a', 'b'])
  })
})
