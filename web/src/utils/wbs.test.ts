import { describe, expect, it } from 'vitest'
import { dep, task } from '../lib/fixtures'
import { indent, insertBelow, move, outdent, outline, remove, selectionRoots } from '../lib/tree'
import type { Task } from '../lib/types'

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

describe('deep hierarchies', () => {
  /** A chain a > b > c > d > e > f, followed by a root g. */
  const chain = (): Task[] => [
    task('a'), task('b', { parent_id: 'a' }), task('c', { parent_id: 'b' }), task('d', { parent_id: 'c' }),
    task('e', { parent_id: 'd' }), task('f', { parent_id: 'e' }), task('g'),
  ]

  it('numbers six levels', () => {
    expect(shape(chain())).toBe('a:1 b:1.1 c:1.1.1 d:1.1.1.1 e:1.1.1.1.1 f:1.1.1.1.1.1 g:2')
    expect(outline(chain()).map((e) => e.depth)).toEqual([0, 1, 2, 3, 4, 5, 0])
  })

  it('refuses to indent the first row or a first child, and to outdent roots', () => {
    const t = chain()
    for (const id of ['a', 'b', 'f']) expect(indent(t, ids(id))).toBe(false)
    expect(outdent(t, ids('a', 'g'))).toBe(false)
    expect(shape(t)).toBe(shape(chain()))
  })

  it('outdents and moves a subtree with all of its levels', () => {
    const t = chain()
    outdent(t, ids('c'))
    expect(shape(t)).toBe('a:1 b:1.1 c:1.2 d:1.2.1 e:1.2.1.1 f:1.2.1.1.1 g:2')
    move(t, ids('c'), 'g', 'before')
    expect(shape(t)).toBe('a:1 b:1.1 c:2 d:2.1 e:2.1.1 f:2.1.1.1 g:3')
  })

  it('refuses to move a parent into its own subtree', () => {
    const t = chain()
    for (const position of ['before', 'after', 'inside'] as const) expect(move(t, ids('b'), 'e', position)).toBe(false)
    expect(shape(t)).toBe(shape(chain()))
  })

  it('renumbers after deleting a parent, taking all of its descendants', () => {
    const t = [...chain(), task('h', { parent_id: 'g' }), task('i')]
    expect(shape(remove(t, ids('b')))).toBe('a:1 g:2 h:2.1 i:3')
    expect(shape(remove(t, ids('a')))).toBe('g:1 h:1.1 i:2')
  })
})
