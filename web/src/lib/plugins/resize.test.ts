import { describe, expect, it } from 'vitest'
import { clampRectToViewport, resizeRect, type ResizeDirection, type Rect } from './resize'

const viewport = { width: 1200, height: 800 }
const start: Rect = { x: 300, y: 200, width: 600, height: 400 }

describe('plugin resize geometry', () => {
  it.each([
    ['e', 80, 30, { x: 300, y: 200, width: 680, height: 400 }],
    ['w', 80, 30, { x: 380, y: 200, width: 520, height: 400 }],
    ['s', 30, 70, { x: 300, y: 200, width: 600, height: 470 }],
    ['n', 30, 70, { x: 300, y: 270, width: 600, height: 330 }],
    ['se', 80, 70, { x: 300, y: 200, width: 680, height: 470 }],
    ['sw', 80, 70, { x: 380, y: 200, width: 520, height: 470 }],
    ['ne', 80, 70, { x: 300, y: 270, width: 680, height: 330 }],
    ['nw', 80, 70, { x: 380, y: 270, width: 520, height: 330 }],
  ] as [ResizeDirection, number, number, Rect][])('%s drag keeps the opposite edge fixed', (direction, dx, dy, expected) => {
    expect(resizeRect(start, direction, dx, dy, viewport)).toEqual(expected)
  })

  it('clamps east and south sizes to the minimum', () => {
    expect(resizeRect(start, 'se', -500, -500, viewport)).toMatchObject({ width: 420, height: 320 })
  })

  it('clamps west and north sizes while preserving the far edge', () => {
    expect(resizeRect(start, 'nw', 500, 500, viewport)).toEqual({ x: 480, y: 280, width: 420, height: 320 })
  })

  it('never grows beyond the viewport', () => {
    expect(resizeRect(start, 'se', 2000, 2000, viewport)).toEqual({ x: 0, y: 0, width: 1200, height: 800 })
  })

  it('uses the viewport as the minimum when the viewport is smaller', () => {
    const tiny = { width: 300, height: 200 }
    expect(resizeRect(start, 'nw', 1000, 1000, tiny)).toEqual({ x: 0, y: 0, width: 300, height: 200 })
  })

  it('re-clamps position and size after the browser window shrinks', () => {
    const rect = { x: 700, y: 500, width: 700, height: 500 }
    expect(clampRectToViewport(rect, { width: 800, height: 600 })).toEqual({ x: 100, y: 100, width: 700, height: 500 })
  })
})
