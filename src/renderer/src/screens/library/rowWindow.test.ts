import { describe, expect, it } from 'vitest'
import { windowOf } from './rowWindow'

describe('windowOf', () => {
  it('renders the rows in view plus a margin either side', () => {
    expect(windowOf(1000, 47, 0, 470, 5)).toEqual({ start: 0, end: 15 })
    expect(windowOf(1000, 47, 4700, 470, 5)).toEqual({ start: 95, end: 115 })
    // A viewport that cuts a row still shows it.
    expect(windowOf(1000, 47, 4700, 480, 5)).toEqual({ start: 95, end: 116 })
  })

  it('stays inside the list at both ends and for nonsense input', () => {
    expect(windowOf(1000, 47, 1000 * 47, 470, 5)).toEqual({ start: 994, end: 1000 })
    expect(windowOf(1000, 47, 9e9, 470, 5)).toEqual({ start: 994, end: 1000 })
    expect(windowOf(1000, 47, -50, 470, 5)).toEqual({ start: 0, end: 15 })
    expect(windowOf(3, 47, 0, 470, 5)).toEqual({ start: 0, end: 3 })
    expect(windowOf(0, 47, 0, 470)).toEqual({ start: 0, end: 0 })
    expect(windowOf(10, 0, 0, 470)).toEqual({ start: 0, end: 0 })
  })

  it('renders a screenful before the viewport has been measured', () => {
    const range = windowOf(1000, 47, 0, 0, 5)
    expect(range.start).toBe(0)
    expect(range.end).toBeGreaterThanOrEqual(20)
    expect(range.end).toBeLessThan(60)
  })

  it('never leaves a gap for any scroll position', () => {
    for (let scrollTop = 0; scrollTop <= 1000 * 47; scrollTop += 131) {
      const { start, end } = windowOf(1000, 47, scrollTop, 600)
      const firstVisible = Math.min(999, Math.floor(scrollTop / 47))
      const lastVisible = Math.min(999, Math.floor((scrollTop + 599) / 47))
      expect(start).toBeLessThanOrEqual(firstVisible)
      expect(end).toBeGreaterThan(lastVisible)
    }
  })
})
