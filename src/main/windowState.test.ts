import { describe, expect, it } from 'vitest'
import { fitWindowState, parseWindowState } from './windowState'

const limits = { minWidth: 1100, minHeight: 700, defaultWidth: 1440, defaultHeight: 900 }
const laptop = { x: 0, y: 0, width: 1920, height: 1040 }
const external = { x: 1920, y: -200, width: 2560, height: 1400 }

describe('parseWindowState', () => {
  it('accepts what the app writes and rounds it', () => {
    expect(parseWindowState({ x: 10.4, y: 20.6, width: 1500, height: 950, maximized: true })).toEqual({ x: 10, y: 21, width: 1500, height: 950, maximized: true })
    expect(parseWindowState({ width: 1500, height: 950 })).toEqual({ width: 1500, height: 950, maximized: false })
  })

  it('treats anything malformed as no state', () => {
    for (const raw of [null, 'x', 5, {}, { width: 'wide', height: 900 }, { width: 0, height: 900 }, { width: Number.NaN, height: 900 }]) expect(parseWindowState(raw)).toBeNull()
  })
})

describe('fitWindowState', () => {
  it('opens at the default size, placed by the OS, the first time', () => {
    expect(fitWindowState(null, [laptop], limits)).toEqual({ width: 1440, height: 900, maximized: false })
  })

  it('restores size and position on a monitor that is still there', () => {
    const state = { x: 2100, y: 50, width: 1600, height: 1000, maximized: false }
    expect(fitWindowState(state, [laptop, external], limits)).toEqual(state)
  })

  it('keeps the maximised flag together with the size to return to', () => {
    expect(fitWindowState({ x: 100, y: 80, width: 1300, height: 800, maximized: true }, [laptop], limits)).toEqual({ x: 100, y: 80, width: 1300, height: 800, maximized: true })
  })

  it('lets the OS place a window whose monitor is gone, and fits it to the one that is left', () => {
    const state = { x: 2100, y: 50, width: 2400, height: 1300, maximized: false }
    expect(fitWindowState(state, [laptop], limits)).toEqual({ width: 1920, height: 1040, maximized: false })
  })

  it('does not keep a position that leaves only a sliver, or only the bottom, on screen', () => {
    expect(fitWindowState({ x: 1900, y: 100, width: 1440, height: 900, maximized: false }, [laptop], limits)).toEqual({ width: 1440, height: 900, maximized: false })
    expect(fitWindowState({ x: 100, y: -600, width: 1440, height: 900, maximized: false }, [laptop], limits)).toEqual({ width: 1440, height: 900, maximized: false })
  })

  it('never opens smaller than the minimum, even on a small monitor, nor from a corrupt tiny size', () => {
    expect(fitWindowState({ x: 0, y: 0, width: 300, height: 200, maximized: false }, [laptop], limits)).toMatchObject({ width: 1100, height: 700 })
    expect(fitWindowState(null, [{ x: 0, y: 0, width: 1024, height: 600 }], limits)).toEqual({ width: 1100, height: 700, maximized: false })
  })

  it('still answers when no monitor is reported at all', () => {
    expect(fitWindowState({ x: 5, y: 5, width: 1500, height: 900, maximized: false }, [], limits)).toEqual({ width: 1500, height: 900, maximized: false })
  })
})
