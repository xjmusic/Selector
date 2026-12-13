import { describe, expect, it } from 'vitest'
import { beatToSec } from '@core/grid'
import type { BeatGrid, Meter } from '@shared/types'
import {
  MIN_STRETCH_BEATS,
  alignBeatTo,
  barBeatOf,
  formatBarBeat,
  formatTime,
  lastBarsStartBeat,
  nudgeBpm,
  roundBpm,
  sameGrid,
  shiftGrid,
  snapToBeat,
  stretchGridTo,
 playheadLabel } from './gridMath'

const grid: BeatGrid = { bpm: 120, firstBeatSec: 0.1 }
const fourFour: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }

describe('roundBpm / nudgeBpm', () => {
  it('rounds to hundredths without float noise', () => {
    expect(roundBpm(124.004)).toBe(124)
    expect(roundBpm(124.006)).toBe(124.01)
    expect(nudgeBpm({ bpm: 124.1, firstBeatSec: 0 }, 0.2).bpm).toBe(124.3)
    let g: BeatGrid = { bpm: 124, firstBeatSec: 0 }
    for (let i = 0; i < 10; i++) g = nudgeBpm(g, 0.01)
    expect(g.bpm).toBe(124.1)
  })
  it('stays inside the plausible tempo range', () => {
    expect(roundBpm(10)).toBe(40)
    expect(roundBpm(999)).toBe(250)
  })
})

describe('shiftGrid / alignBeatTo', () => {
  it('moves the first beat and keeps the tempo', () => {
    expect(shiftGrid(grid, 0.001)).toEqual({ bpm: 120, firstBeatSec: 0.101 })
    expect(shiftGrid(grid, -0.01).firstBeatSec).toBeCloseTo(0.09, 9)
  })
  it('aligns the nearest beat line with a point by the smallest shift', () => {
    const aligned = alignBeatTo(grid, 10.33)
    // Beat 20 sat at 10.1 s; 10.33 is nearer to it than to beat 21 at 10.6 s.
    expect(beatToSec(aligned, 20)).toBeCloseTo(10.33, 6)
    expect(aligned.firstBeatSec).toBeCloseTo(0.33, 6)
    expect(alignBeatTo(grid, 10.55).firstBeatSec).toBeCloseTo(0.05, 6)
  })
})

describe('stretchGridTo', () => {
  it('puts the grabbed beat on the target and leaves beat 0 alone', () => {
    const stretched = stretchGridTo(grid, 400, 199.9)
    expect(stretched).not.toBeNull()
    expect(stretched!.firstBeatSec).toBe(0.1)
    expect(beatToSec(stretched!, 400)).toBeCloseTo(199.9, 3)
    expect(stretched!.bpm).toBeCloseTo(120.12, 2)
  })
  it('refuses beats too close to the anchor and implausible tempos', () => {
    expect(stretchGridTo(grid, MIN_STRETCH_BEATS - 1, 4)).toBeNull()
    expect(stretchGridTo(grid, 64, 0.05)).toBeNull()
    expect(stretchGridTo(grid, 64, 1)).toBeNull()
    expect(stretchGridTo(grid, 64, 500)).toBeNull()
  })
})

describe('snapToBeat', () => {
  it('snaps to the nearest beat', () => {
    expect(snapToBeat(grid, fourFour, 0.1 + 0.5 * 7 + 0.2, { toBar: false, beatCount: 0 })).toBe(7)
    expect(snapToBeat(grid, fourFour, 0.1 + 0.5 * 7 + 0.3, { toBar: false, beatCount: 0 })).toBe(8)
  })
  it('snaps to the nearest bar line, honouring the downbeat', () => {
    expect(snapToBeat(grid, fourFour, beatToSec(grid, 9.9), { toBar: true, beatCount: 0 })).toBe(8)
    expect(snapToBeat(grid, fourFour, beatToSec(grid, 10.1), { toBar: true, beatCount: 0 })).toBe(12)
    const pickup: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 1 }
    expect(snapToBeat(grid, pickup, beatToSec(grid, 6), { toBar: true, beatCount: 0 })).toBe(5)
    // Before the first downbeat there is no earlier bar line to fall back on.
    expect(snapToBeat(grid, pickup, 0, { toBar: true, beatCount: 0 })).toBe(1)
  })
  it('never leaves the audio', () => {
    expect(snapToBeat(grid, fourFour, -3, { toBar: false, beatCount: 100 })).toBe(0)
    expect(snapToBeat(grid, fourFour, 999, { toBar: false, beatCount: 100 })).toBe(99)
    expect(snapToBeat(grid, fourFour, 999, { toBar: true, beatCount: 100 })).toBe(96)
  })
})

describe('positions and times', () => {
  it('names a beat by bar and beat-in-bar', () => {
    expect(barBeatOf(fourFour, 0)).toEqual({ bar: 1, beat: 1 })
    expect(formatBarBeat(fourFour, 67)).toBe('17.4')
    expect(formatBarBeat({ beatsPerBar: 3, beatUnit: 4, downbeatOffset: 2 }, 5)).toBe('2.1')
    expect(formatBarBeat({ beatsPerBar: 3, beatUnit: 4, downbeatOffset: 2 }, 1)).toBe('0.3')
  })
  it('formats time to the millisecond', () => {
    expect(formatTime(0)).toBe('0:00.000')
    expect(formatTime(75.0456)).toBe('1:15.046')
    expect(formatTime(-0.25)).toBe('-0:00.250')
    expect(formatTime(59.9996)).toBe('1:00.000')
  })
  it('finds where the last 16 bars start', () => {
    expect(lastBarsStartBeat(fourFour, 400)).toBe(336)
    // 402 beats: the last bar line with audio after it is beat 400.
    expect(lastBarsStartBeat(fourFour, 402)).toBe(340)
    expect(lastBarsStartBeat(fourFour, 20)).toBe(0)
    expect(lastBarsStartBeat({ beatsPerBar: 4, beatUnit: 4, downbeatOffset: 2 }, 20)).toBe(2)
    expect(lastBarsStartBeat(fourFour, 0)).toBe(0)
  })
  it('compares grids at fingerprint precision', () => {
    expect(sameGrid(grid, { bpm: 120.00001, firstBeatSec: 0.100001 })).toBe(true)
    expect(sameGrid(grid, { bpm: 120.01, firstBeatSec: 0.1 })).toBe(false)
    expect(sameGrid(undefined, undefined)).toBe(true)
    expect(sameGrid(grid, undefined)).toBe(false)
  })
})

describe('playheadLabel', () => {
  it('says nothing about bars before the first beat', () => {
    const meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }
    expect(playheadLabel(meter, -1)).toBe('—')
    expect(playheadLabel(meter, 0)).toBe('1.1')
  })
})
