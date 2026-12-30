// Geometry for mouse-resizing the plugin window.
export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export interface Size {
  width: number
  height: number
}

export interface Rect extends Size {
  x: number
  y: number
}

export const MIN_WIDTH = 420
export const MIN_HEIGHT = 320

const minimumWidth = (viewport: Size) => Math.min(MIN_WIDTH, viewport.width)
const minimumHeight = (viewport: Size) => Math.min(MIN_HEIGHT, viewport.height)

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** Clamps an explicit rectangle so every part of it remains inside the viewport. */
export function clampRectToViewport(rect: Rect, viewport: Size): Rect {
  const width = clamp(rect.width, minimumWidth(viewport), viewport.width)
  const height = clamp(rect.height, minimumHeight(viewport), viewport.height)
  return {
    width,
    height,
    x: clamp(rect.x, 0, Math.max(0, viewport.width - width)),
    y: clamp(rect.y, 0, Math.max(0, viewport.height - height)),
  }
}

/**
 * Resizes from a pointer delta. Edges not involved in the drag keep their
 * original viewport positions whenever the clamps permit it.
 */
export function resizeRect(start: Rect, direction: ResizeDirection, dx: number, dy: number, viewport: Size): Rect {
  const right = start.x + start.width
  const bottom = start.y + start.height
  let { x, y, width, height } = start

  if (direction.includes('e')) width = start.width + dx
  if (direction.includes('s')) height = start.height + dy

  width = clamp(width, minimumWidth(viewport), viewport.width)
  height = clamp(height, minimumHeight(viewport), viewport.height)

  if (direction.includes('w')) {
    width = clamp(start.width - dx, minimumWidth(viewport), viewport.width)
    x = right - width
  }
  if (direction.includes('n')) {
    height = clamp(start.height - dy, minimumHeight(viewport), viewport.height)
    y = bottom - height
  }

  return clampRectToViewport({ x, y, width, height }, viewport)
}

export const resizeDirections: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

export function resizeCursor(direction: ResizeDirection): string {
  return `${direction}-resize`
}
