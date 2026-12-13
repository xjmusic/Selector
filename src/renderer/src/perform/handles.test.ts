import { describe, expect, it } from 'vitest'
import { applyMoveEdit, isValidMove } from '@core/transition'
import type { Transition } from '@shared/types'
import { dragPatch, editedBands, handleId, handlePoint, handlesOf, hitTestHandle, levelY, rampPoints, type Handle } from './handles'
import { layoutTimeline, xOfBeat, type TimelineView } from './timelineMath'

const transition: Transition = {
  id: 'tr-1',
  fromPlayId: 'play-1',
  toPlayId: 'play-2',
  startMasterBeat: 96,
  endMasterBeat: 128,
  moves: {
    low: { outStart: 110, outEnd: 112, inStart: 112, inEnd: 114 },
    mid: { outStart: 102, outEnd: 106, inStart: 102, inEnd: 106 },
    high: { outStart: 112, outEnd: 128, inStart: 96, inEnd: 112 },
  },
  lowSwapMasterBeat: 112,
  beatsPerBar: 4,
  barSimilarity: [0.2, 0.4, 0.9, 0.8, 0.3, 0.2, 0.1, 0.1],
  rationale: [],
}
const view: TimelineView = { width: 1200, beatsVisible: 96, nowBeat: 80 }
const layout = layoutTimeline(320)
const live = { clockBeat: 80, held: false }
const find = (band: string, key: string, clockBeat = 80): Handle => {
  const handle = handlesOf(transition, { clockBeat, held: false }).find((h) => h.band === band && h.key === key)
  if (!handle) throw new Error('no handle')
  return handle
}

describe('handlesOf', () => {
  it('gives every band its four corners at the right level', () => {
    const handles = handlesOf(transition, live)
    expect(handles).toHaveLength(12)
    expect(new Set(handles.map((h) => h.id)).size).toBe(12)
    expect(find('low', 'outStart')).toMatchObject({ beat: 110, level: 1, disabled: false, id: handleId('tr-1', 'low', 'outStart') })
    expect(find('low', 'outEnd').level).toBe(0)
    expect(find('low', 'inStart').level).toBe(0)
    expect(find('low', 'inEnd').level).toBe(1)
  })

  it('freezes corners the clock has passed and everything once the transition is over or held', () => {
    const during = handlesOf(transition, { clockBeat: 104, held: false })
    expect(during.find((h) => h.band === 'mid' && h.key === 'outStart')?.disabled).toBe(true)
    expect(during.find((h) => h.band === 'mid' && h.key === 'outEnd')?.disabled).toBe(false)
    expect(during.find((h) => h.band === 'high' && h.key === 'inStart')?.reason).toMatch(/past/)
    expect(handlesOf(transition, { clockBeat: 128, held: false }).every((h) => h.disabled)).toBe(true)
    expect(handlesOf(transition, { clockBeat: 80, held: true }).every((h) => h.disabled && /late deck/.test(h.reason ?? ''))).toBe(true)
    expect(handlesOf(transition, { clockBeat: 80, held: false, stopped: true }).every((h) => h.disabled)).toBe(true)
  })
})

describe('hit-testing', () => {
  it('finds a corner under the pointer and nothing in empty space', () => {
    const handles = handlesOf(transition, live)
    const target = find('mid', 'inEnd')
    const point = handlePoint(target, view, layout)
    expect(point.x).toBeCloseTo(xOfBeat(view, 106))
    expect(point.y).toBeCloseTo(levelY(layout.auto.mid, 1))
    expect(hitTestHandle(handles, view, layout, point.x + 3, point.y + 2)?.id).toBe(target.id)
    expect(hitTestHandle(handles, view, layout, point.x + 40, point.y)).toBeNull()
    expect(hitTestHandle(handles, view, layout, point.x, layout.lanes[0].y + 5)).toBeNull()
  })

  it('separates the two corners that share the Low swap by the side the pointer is on', () => {
    const handles = handlesOf(transition, live)
    const swap = handlePoint(find('low', 'outEnd'), view, layout)
    expect(hitTestHandle(handles, view, layout, swap.x - 3, swap.y)?.key).toBe('outEnd')
    expect(hitTestHandle(handles, view, layout, swap.x + 3, swap.y)?.key).toBe('inStart')
  })

  it('prefers a movable corner to a frozen one at the same place', () => {
    const swap = handlePoint(find('low', 'outEnd'), view, layout)
    const handles = handlesOf(transition, live).map((h) => (h.band === 'low' && h.key === 'outEnd' ? { ...h, disabled: true, reason: 'frozen' } : h))
    // On the outgoing side the frozen outgoing corner would win on position alone.
    expect(hitTestHandle(handles, view, layout, swap.x - 1, swap.y)?.key).toBe('inStart')
  })
})

describe('dragPatch', () => {
  it('snaps to beats, or eighths when fine', () => {
    expect(dragPatch(transition, find('high', 'inEnd'), 107.6, { fine: false, clockBeat: 80 })).toEqual({ inEnd: 108 })
    expect(dragPatch(transition, find('high', 'inEnd'), 107.57, { fine: true, clockBeat: 80 })).toEqual({ inEnd: 107.625 })
  })

  it('returns null when the corner would not move', () => {
    expect(dragPatch(transition, find('high', 'inEnd'), 112.2, { fine: false, clockBeat: 80 })).toBeNull()
  })

  it('keeps the corner inside the window and ahead of the clock', () => {
    expect(dragPatch(transition, find('low', 'inEnd'), 400, { fine: false, clockBeat: 80 })).toEqual({ inEnd: 128 })
    expect(dragPatch(transition, find('low', 'outStart'), 2, { fine: false, clockBeat: 80 })).toEqual({ outStart: 96 })
    expect(dragPatch(transition, find('low', 'outStart'), 2, { fine: false, clockBeat: 100.3 })).toEqual({ outStart: 101 })
    expect(dragPatch(transition, find('low', 'outStart'), 2, { fine: true, clockBeat: 100.3 })).toEqual({ outStart: 100.375 })
    expect(dragPatch(transition, find('low', 'outStart'), 2, { fine: false, clockBeat: 127.6 })).toEqual({ outStart: 128 })
    expect(dragPatch(transition, find('low', 'outStart'), 2, { fine: false, clockBeat: 130 })).toBeNull()
  })

  it('produces patches the planner accepts as valid moves', () => {
    const cases: [string, string, number][] = [
      ['low', 'outEnd', 120],
      ['low', 'inStart', 100],
      ['mid', 'outStart', 126],
      ['high', 'outStart', 90],
    ]
    for (const [band, key, beat] of cases) {
      const handle = find(band, key)
      const patch = dragPatch(transition, handle, beat, { fine: false, clockBeat: 80 })
      expect(patch).not.toBeNull()
      const edited = applyMoveEdit(transition, handle.band, patch ?? {})
      expect(isValidMove(edited, handle.band, edited.moves[handle.band])).toBe(true)
      expect(editedBands(edited)).toEqual([handle.band])
    }
    expect(editedBands(transition)).toEqual([])
  })
})

describe('rampPoints', () => {
  it('spans the window: outgoing falls from 1 to 0, incoming rises from 0 to 1', () => {
    expect(rampPoints(transition, 'low', 'out')).toEqual([
      { beat: 96, gain: 1 },
      { beat: 110, gain: 1 },
      { beat: 112, gain: 0 },
      { beat: 128, gain: 0 },
    ])
    const incoming = rampPoints(transition, 'high', 'in')
    expect(incoming[0]).toEqual({ beat: 96, gain: 0 })
    expect(incoming[incoming.length - 1]).toEqual({ beat: 128, gain: 1 })
  })
})
