import { describe, expect, it } from 'vitest'
import {
  MAX_BEATS_VISIBLE,
  MIN_BEATS_VISIBLE,
  PLAYHEAD_FRACTION,
  assignLanes,
  beatOfX,
  formatBarBeat,
  formatElapsed,
  layoutTimeline,
  masterBarBeat,
  playheadX,
  rulerLod,
  snapBeat,
  visibleBeatRange,
  xOfBeat,
  zoomByWheel,
  zoomStep,
  type LaneIndex,
  type TimelineView,
  STOP_CONFIRM_AFTER_SEC,
  stopNeedsConfirmation,
  stripBeat,
} from './timelineMath'

const view: TimelineView = { width: 1000, beatsVisible: 100, nowBeat: 64 }

describe('beat ↔ pixel', () => {
  it('puts the playhead beat on the fixed playhead and the future to its right', () => {
    expect(xOfBeat(view, 64)).toBeCloseTo(1000 * PLAYHEAD_FRACTION)
    expect(xOfBeat(view, 74)).toBeCloseTo(playheadX(view) + 100)
    expect(xOfBeat(view, 54)).toBeLessThan(playheadX(view))
  })

  it('round-trips', () => {
    for (const x of [0, 137.5, 380, 999]) expect(xOfBeat(view, beatOfX(view, x))).toBeCloseTo(x)
  })

  it('reports the visible range with more future than past', () => {
    const { from, to } = visibleBeatRange(view)
    expect(to - from).toBeCloseTo(100)
    expect(from).toBeCloseTo(64 - 38)
    expect(to).toBeCloseTo(64 + 62)
  })
})

describe('zoom', () => {
  it('stays inside 16…256 beats', () => {
    let beats = 96
    for (let i = 0; i < 100; i++) beats = zoomByWheel(beats, 120)
    expect(beats).toBe(MAX_BEATS_VISIBLE)
    for (let i = 0; i < 100; i++) beats = zoomByWheel(beats, -120)
    expect(beats).toBe(MIN_BEATS_VISIBLE)
    expect(zoomByWheel(Number.NaN, 0)).toBeGreaterThanOrEqual(MIN_BEATS_VISIBLE)
  })

  it('zooms by the same ratio per notch and is undone by the opposite notch', () => {
    const out = zoomByWheel(64, 100)
    expect(out).toBeGreaterThan(64)
    expect(zoomByWheel(out, -100)).toBeCloseTo(64)
    expect(zoomStep(zoomStep(64, 1), -1)).toBeCloseTo(64)
    expect(zoomStep(64, 1)).toBeLessThan(64)
  })
})

describe('snapping', () => {
  it('snaps to whole beats, or eighths when fine', () => {
    expect(snapBeat(31.6, false)).toBe(32)
    expect(snapBeat(31.4, false)).toBe(31)
    expect(snapBeat(31.57, true)).toBe(31.625)
    expect(snapBeat(0.2, false)).toBe(0)
  })
})

describe('ruler', () => {
  it('labels fewer bars as the zoom gets wider, always at least 56 px apart', () => {
    for (const ppb of [80, 20, 6, 3.9, 1]) {
      const lod = rulerLod(ppb, 4)
      expect(lod.labelEveryBars * 4 * ppb).toBeGreaterThanOrEqual(56)
      expect(Math.log2(lod.labelEveryBars) % 1).toBe(0)
      expect(lod.tickEveryBars).toBeLessThanOrEqual(lod.labelEveryBars)
    }
    expect(rulerLod(80, 4).labelEveryBars).toBe(1)
    expect(rulerLod(80, 4).showBeats).toBe(true)
    expect(rulerLod(4, 4).showBeats).toBe(false)
  })

  it('counts master bars from beat 0', () => {
    expect(masterBarBeat(0, 4)).toEqual({ bar: 1, beat: 1 })
    expect(masterBarBeat(7.9, 4)).toEqual({ bar: 2, beat: 4 })
    expect(masterBarBeat(8, 4)).toEqual({ bar: 3, beat: 1 })
    expect(masterBarBeat(7, 3)).toEqual({ bar: 3, beat: 2 })
    expect(formatBarBeat(131.9999999999, 4)).toBe('34.1')
  })

  it('formats elapsed time at the session tempo', () => {
    expect(formatElapsed(0, 120)).toBe('0:00')
    expect(formatElapsed(-3, 120)).toBe('0:00')
    expect(formatElapsed(130, 120)).toBe('1:05')
    expect(formatElapsed(120 * 61, 120)).toBe('1:01:00')
    expect(formatElapsed(10, 0)).toBe('0:00')
  })
})

describe('layout', () => {
  it('stacks ruler, lane A, High/Mid/Low, similarity, lane B without overlap, inside the height', () => {
    for (const height of [230, 312, 452, 700]) {
      const l = layoutTimeline(height)
      const rows = [l.ruler, l.lanes[0], l.auto.high, l.auto.mid, l.auto.low, l.similarity, l.lanes[1]]
      for (let i = 1; i < rows.length; i++) expect(rows[i].y).toBeGreaterThanOrEqual(rows[i - 1].y + rows[i - 1].h)
      expect(l.lanes[1].y + l.lanes[1].h).toBeLessThanOrEqual(height)
      expect(l.lanes[0].h).toBe(l.lanes[1].h)
      expect(l.auto.low.h).toBeGreaterThanOrEqual(18)
      expect(l.autoBlock.y).toBe(l.auto.high.y)
      expect(l.autoBlock.y + l.autoBlock.h).toBeGreaterThanOrEqual(l.similarity.y + l.similarity.h)
    }
  })
})

describe('lanes', () => {
  it('alternates consecutive plays', () => {
    const lanes = assignLanes(['a', 'b', 'c', 'd'], new Map())
    expect([...lanes.values()]).toEqual([0, 1, 0, 1])
  })

  it('keeps lanes when the oldest play drops off and a new one is planned', () => {
    const first = assignLanes(['a', 'b', 'c'], new Map())
    const next = assignLanes(['b', 'c', 'd'], first)
    expect(next.get('b')).toBe(first.get('b'))
    expect(next.get('c')).toBe(first.get('c'))
    expect(next.get('d')).not.toBe(next.get('c'))
    expect(next.has('a')).toBe(false)
  })

  it('puts a rerolled upcoming play opposite the current one', () => {
    const first = assignLanes(['a', 'b'], new Map())
    const rerolled = assignLanes(['a', 'x'], first)
    expect(rerolled.get('x')).toBe(first.get('b'))
  })

  it('repairs a stale memory that would put neighbours on one lane', () => {
    const stale = new Map<string, LaneIndex>([
      ['play-1', 0],
      ['play-2', 0],
    ])
    const lanes = assignLanes(['play-1', 'play-2', 'play-3'], stale)
    expect([...lanes.values()]).toEqual([0, 1, 0])
  })
})

describe('stopNeedsConfirmation', () => {
  it('stops a session that has barely begun without asking', () => {
    expect(stopNeedsConfirmation(0, 126)).toBe(false)
    expect(stopNeedsConfirmation(8, 126)).toBe(false)
    // Exactly at the threshold nothing has been lost yet either.
    expect(stopNeedsConfirmation((STOP_CONFIRM_AFTER_SEC * 126) / 60, 126)).toBe(false)
  })

  it('asks once the session has really been playing', () => {
    expect(stopNeedsConfirmation((STOP_CONFIRM_AFTER_SEC * 126) / 60 + 1, 126)).toBe(true)
    expect(stopNeedsConfirmation(400, 126)).toBe(true)
    // The same number of beats is less time at a faster tempo.
    expect(stopNeedsConfirmation(22, 126)).toBe(true)
    expect(stopNeedsConfirmation(22, 200)).toBe(false)
  })

  it('does not ask on a clock it cannot read', () => {
    expect(stopNeedsConfirmation(Number.NaN, 126)).toBe(false)
    expect(stopNeedsConfirmation(100, 0)).toBe(false)
  })
})

describe('stripBeat', () => {
  it('holds a cued deck on the first beat that will be heard', () => {
    expect(stripBeat(64, -150, false)).toBe(64)
    expect(stripBeat(64, 63.9, false)).toBe(64)
  })

  it('follows the record once it plays', () => {
    expect(stripBeat(64, 64.5, false)).toBe(64.5)
    expect(stripBeat(64, 300, false)).toBe(300)
  })

  it('follows the hand while the record is held, even back past its start', () => {
    expect(stripBeat(64, 62, true)).toBe(62)
  })
})
