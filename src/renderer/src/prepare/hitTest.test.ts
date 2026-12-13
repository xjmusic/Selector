import { describe, expect, it } from 'vitest'
import { FLAG_GAP, FLAG_H, FLAG_PAD_X, RULER_H, WAVE_TOP, hitFlag, layoutFlags, zoneOf } from './hitTest'

describe('zones', () => {
  it('splits the canvas into ruler, flags and waveform', () => {
    expect(zoneOf(0)).toBe('ruler')
    expect(zoneOf(RULER_H - 1)).toBe('ruler')
    expect(zoneOf(RULER_H)).toBe('flags')
    expect(zoneOf(WAVE_TOP - 1)).toBe('flags')
    expect(zoneOf(WAVE_TOP)).toBe('wave')
  })
})

describe('flag layout', () => {
  it('puts a flag to the right of its line', () => {
    const [box] = layoutFlags([{ id: 'a', x: 100, textWidth: 30 }])
    expect(box).toMatchObject({ id: 'a', x: 100, left: 100, right: 100 + 30 + 2 * FLAG_PAD_X, lane: 0, top: RULER_H + FLAG_GAP })
    expect(box.bottom - box.top).toBe(FLAG_H)
    expect(box.bottom).toBeLessThanOrEqual(WAVE_TOP)
  })
  it('drops a flag a lane when it would cover its neighbour', () => {
    const boxes = layoutFlags([
      { id: 'a', x: 100, textWidth: 40 },
      { id: 'b', x: 120, textWidth: 40 },
      { id: 'c', x: 300, textWidth: 40 },
    ])
    expect(boxes.map((b) => b.lane)).toEqual([0, 1, 0])
    expect(boxes[1].top).toBeGreaterThan(boxes[0].top)
  })
  it('lays out in x order whatever the input order', () => {
    const boxes = layoutFlags([
      { id: 'late', x: 500, textWidth: 10 },
      { id: 'early', x: 5, textWidth: 10 },
    ])
    expect(boxes.map((b) => b.id)).toEqual(['early', 'late'])
  })
})

describe('hitFlag', () => {
  const boxes = layoutFlags([
    { id: 'a', x: 100, textWidth: 40 },
    { id: 'b', x: 120, textWidth: 40 },
  ])
  it('hits a flag inside its box', () => {
    expect(hitFlag(boxes, 110, boxes[0].top + 3)?.id).toBe('a')
    expect(hitFlag(boxes, 130, boxes[1].top + 3)?.id).toBe('b')
  })
  it('hits a line anywhere in the flag strip, nearest first', () => {
    expect(hitFlag(boxes, 98, boxes[1].top + 3)?.id).toBe('a')
    expect(hitFlag(boxes, 118, boxes[0].top + 3)?.id).toBe('a')
    expect(hitFlag(boxes, 118, boxes[1].top - 1)?.id).toBe('b')
  })
  it('misses elsewhere', () => {
    expect(hitFlag(boxes, 60, boxes[0].top + 3)).toBeUndefined()
    expect(hitFlag(boxes, 100, WAVE_TOP + 40)).toBeUndefined()
    expect(hitFlag(boxes, 100, 5)).toBeUndefined()
    expect(hitFlag([], 100, RULER_H + 5)).toBeUndefined()
  })
})
