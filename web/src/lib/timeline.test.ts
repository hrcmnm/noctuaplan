import { describe, expect, it } from 'vitest'
import { toDay } from './calendar'
import { clampZoom, headerTiers, timelineRange, zoomFromSlider, zoomLevel, zoomPercent, zoomSlider, ZOOM_BASE, ZOOM_MAX, ZOOM_MIN } from './timeline'

describe('continuous timeline zoom', () => {
  it('clamps and maps between slider, percentage and pixels per day', () => {
    expect(clampZoom(0)).toBe(ZOOM_MIN)
    expect(clampZoom(1000)).toBe(ZOOM_MAX)
    expect(zoomPercent(ZOOM_BASE)).toBe(100)
    expect(zoomLevel(ZOOM_BASE)).toBe('day')
    expect(zoomLevel(10)).toBe('week')
    expect(zoomLevel(3.5)).toBe('month')
    for (const value of [0, 25, 50, 66, 100]) {
      expect(zoomSlider(zoomFromSlider(value))).toBeCloseTo(value, 0)
    }
  })

  it('switches header tiers as the scale changes', () => {
    const from = toDay('2027-01-04')
    const to = from + 10
    expect(headerTiers(28, from, to)[1].every((segment) => segment.to - segment.from === 1)).toBe(true)
    expect(headerTiers(10, from, to)[1].some((segment) => segment.to - segment.from === 7)).toBe(true)
    expect(headerTiers(3.5, from, to)[0][0].label).toMatch(/^\d{4}$/)
    expect(timelineRange('2027-01-04', '2027-01-08', 28, 1200).days).toBeGreaterThan(40)
  })
})
