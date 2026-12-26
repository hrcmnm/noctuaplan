import { describe, expect, it } from 'vitest'
import { dep } from './fixtures'
import { formatPredecessors, parsePredecessors, type Refs } from './predecessors'

const refs: Refs = { ids: ['a', 'b', 'c', 'd', 'e'], byWbs: new Map([['1', 'a'], ['1.1', 'b'], ['2', 'c']]) }

describe('predecessor syntax', () => {
  it('reads row numbers, WBS codes, types and lag', () => {
    expect(parsePredecessors('2, 3FS+2d, 4ss, 5FF-1d', refs, 'a')).toEqual([dep('b'), dep('c', 'FS', 2), dep('d', 'SS'), dep('e', 'FF', -1)])
    expect(parsePredecessors('1.1SF + 3 ; 2.', refs, 'e')).toEqual([dep('b', 'SF', 3), dep('c')])
    expect(parsePredecessors('  ', refs, 'a')).toEqual([])
  })

  it.each(['x', '9', '1.9', '1', '2, 2', '2FX', '2+', '2FS+99999d'])('rejects %s', (text) => {
    expect(() => parsePredecessors(text, refs, 'a')).toThrow()
  })

  it('writes the short form and round-trips', () => {
    const deps = [dep('b'), dep('c', 'FS', 2), dep('d', 'SS'), dep('e', 'FF', -1)]
    const text = formatPredecessors(deps, (id) => refs.ids.indexOf(id) + 1)
    expect(text).toBe('2, 3FS+2d, 4SS, 5FF-1d')
    expect(parsePredecessors(text, refs, 'a')).toEqual(deps)
  })
})
