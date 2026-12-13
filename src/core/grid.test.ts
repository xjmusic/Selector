import { describe, expect, it } from 'vitest'
import { ANALYSIS_VERSION } from '@shared/types'
import {
  analysisKeyFor,
  barNumberOf,
  barsBetween,
  beatCountFor,
  beatToSec,
  gridKey,
  isBarStart,
  isWholePhrases,
  nextBarStart,
  prevBarStart,
  secToBeat,
} from './grid'

const grid = { bpm: 120, firstBeatSec: 0.25 }
const meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 1 }

describe('grid', () => {
  it('converts between beats and seconds both ways', () => {
    expect(beatToSec(grid, 0)).toBe(0.25)
    expect(beatToSec(grid, 8)).toBeCloseTo(4.25)
    for (const beat of [0, 1, 17, 255.5]) expect(secToBeat(grid, beatToSec(grid, beat))).toBeCloseTo(beat, 9)
  })

  it('counts whole beats that fit in the audio', () => {
    expect(beatCountFor(grid, 0.25 + 10)).toBe(20)
    expect(beatCountFor(grid, 0.25 + 10.49)).toBe(20)
    expect(beatCountFor(grid, 0.1)).toBe(0)
    expect(beatCountFor({ bpm: 0, firstBeatSec: 0 }, 100)).toBe(0)
    expect(beatCountFor(grid, Number.NaN)).toBe(0)
  })

  it('fingerprints a grid stably and distinguishes deliberate edits', () => {
    expect(gridKey(grid)).toBe(gridKey({ bpm: 120 + 1e-9, firstBeatSec: 0.25 - 1e-9 }))
    expect(gridKey(grid)).not.toBe(gridKey({ bpm: 120.01, firstBeatSec: 0.25 }))
    expect(gridKey(grid)).not.toBe(gridKey({ bpm: 120, firstBeatSec: 0.251 }))
    expect(analysisKeyFor(grid)).toBe(`v${ANALYSIS_VERSION}:${gridKey(grid)}`)
  })

  it('knows bar lines given a downbeat offset', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((b) => isBarStart(meter, b))).toEqual([false, true, false, false, false, true, true])
    expect(barsBetween(meter, 1, 17)).toBe(4)
    expect(barsBetween(meter, 1, 7)).toBe(1.5)
    expect(barNumberOf(meter, 0)).toBe(0)
    expect(barNumberOf(meter, 1)).toBe(1)
    expect(barNumberOf(meter, 5)).toBe(2)
    expect(nextBarStart(meter, 2)).toBe(5)
    expect(nextBarStart(meter, 5)).toBe(5)
    expect(prevBarStart(meter, 4)).toBe(1)
    expect(prevBarStart(meter, 5)).toBe(5)
    expect(isWholePhrases(meter, 32)).toBe(true)
    expect(isWholePhrases(meter, 24)).toBe(false)
    expect(isWholePhrases(meter, 0)).toBe(false)
  })
})
