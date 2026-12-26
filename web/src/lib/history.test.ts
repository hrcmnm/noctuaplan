import { describe, expect, it } from 'vitest'
import { History } from './history'

describe('History', () => {
  it('undoes and redoes, and a new change drops the redo branch', () => {
    const h = new History<number>()
    h.push(1)
    h.push(2)
    expect(h.undo(3)).toBe(2)
    expect(h.undo(2)).toBe(1)
    expect(h.undo(1)).toBeUndefined()
    expect(h.redo(1)).toBe(2)
    h.push(2)
    expect(h.canRedo).toBe(false)
  })

  it('keeps at least 50 steps and drops the oldest beyond its limit', () => {
    const h = new History<number>(60)
    for (let i = 0; i < 70; i++) h.push(i)
    let state = 70
    let steps = 0
    while (h.canUndo) {
      state = h.undo(state)!
      steps++
    }
    expect([steps, state]).toEqual([60, 10])
  })
})
