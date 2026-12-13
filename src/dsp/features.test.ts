import { describe, expect, it } from 'vitest'
import { PATTERN_STEPS_PER_BEAT } from '@shared/types'
import { beatCountOf, beatFeatures, stepMeanSquares } from './features'
import { splitBands } from './filters'
import { synthesizeDemoTrack } from './synth'
import { toMono } from './util'

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)

describe('beatCountOf', () => {
  it('counts whole beats between the first beat and the end', () => {
    expect(beatCountOf(60, { bpm: 120, firstBeatSec: 0 })).toBe(120)
    expect(beatCountOf(60, { bpm: 120, firstBeatSec: 0.25 })).toBe(119)
    expect(beatCountOf(60.49, { bpm: 120, firstBeatSec: 0 })).toBe(120)
    expect(beatCountOf(0.1, { bpm: 120, firstBeatSec: 0.25 })).toBe(0)
    expect(beatCountOf(60, { bpm: 0, firstBeatSec: 0 })).toBe(0)
  })
})

describe('stepMeanSquares', () => {
  it('measures each grid step separately, honouring the first-beat offset', () => {
    const sr = 1000
    // 120 BPM: 500 samples per beat. Beat 0 starts at 0.1 s.
    const x = new Float32Array(2000)
    for (let i = 100; i < 600; i++) x[i] = 1 // beat 0
    for (let i = 1100; i < 1350; i++) x[i] = 0.5 // first half of beat 2
    const perBeat = stepMeanSquares(x, sr, { bpm: 120, firstBeatSec: 0.1 }, 3, 1)
    expect(Array.from(perBeat)).toEqual([1, 0, 0.125])
    const perHalf = stepMeanSquares(x, sr, { bpm: 120, firstBeatSec: 0.1 }, 3, 2)
    expect(Array.from(perHalf)).toEqual([1, 1, 0, 0, 0.25, 0])
  })
})

describe('beatFeatures', () => {
  const track = synthesizeDemoTrack({ bpm: 126, bars: 32, keyTonic: 9, mode: 'minor', seed: 21, firstBeatSec: 0.1 })
  const mono = toMono(track.channels)
  const beatCount = beatCountOf(mono.length / track.sampleRate, track.grid)
  const features = beatFeatures(mono, track.sampleRate, track.grid, beatCount)
  const section = (kind: string, nth = 0) => track.sections.filter((s) => s.kind === kind)[nth]

  it('has consistent lengths and normalisation', () => {
    expect(beatCount).toBe(32 * 4)
    for (const band of ['low', 'mid', 'high'] as const) {
      expect(features.beatEnergy[band]).toHaveLength(beatCount)
      expect(Math.max(...features.beatEnergy[band])).toBe(1)
      expect(Math.min(...features.beatEnergy[band])).toBeGreaterThanOrEqual(0)
    }
    expect(features.lowPattern).toHaveLength(beatCount * PATTERN_STEPS_PER_BEAT)
    expect(Math.max(...features.lowPattern)).toBe(1)
    expect(Math.min(...features.lowPattern)).toBeGreaterThanOrEqual(0)
  })

  it('shows low energy high in drops and low in breaks', () => {
    for (const nth of [0, 1]) {
      const drop = section('drop', nth)
      const brk = section('break', nth)
      const dropLow = mean(features.beatEnergy.low.slice(drop.startBeat, drop.endBeat))
      const breakLow = mean(features.beatEnergy.low.slice(brk.startBeat, brk.endBeat))
      expect(dropLow).toBeGreaterThan(0.6)
      expect(breakLow).toBeLessThan(0.2)
    }
  })

  it('captures the kick-on-the-beat pattern in lowPattern', () => {
    const drop = section('drop')
    const byStep = [0, 1, 2, 3].map((step) => {
      const values: number[] = []
      for (let b = drop.startBeat; b < drop.endBeat; b++) values.push(features.lowPattern[b * PATTERN_STEPS_PER_BEAT + step])
      return mean(values)
    })
    // The kick lands on step 0; by the last sixteenth it has decayed.
    expect(byStep[0]).toBeGreaterThan(byStep[1])
    expect(byStep[0]).toBeGreaterThan(2 * byStep[3])
  })

  it('gives the same answer for pre-split bands', () => {
    const bands = splitBands(mono, track.sampleRate, 200, 3500)
    const fromBands = beatFeatures(bands, track.sampleRate, track.grid, beatCount)
    for (const band of ['low', 'mid', 'high'] as const) {
      for (let b = 0; b < beatCount; b++) {
        expect(Math.abs(fromBands.beatEnergy[band][b] - features.beatEnergy[band][b])).toBeLessThan(0.03)
      }
    }
  })

  it('a grid shifted by half a beat moves the kick to the middle of the beat', () => {
    const shifted = { bpm: 126, firstBeatSec: 0.1 + 30 / 126 }
    const f = beatFeatures(mono, track.sampleRate, shifted, beatCount - 1)
    const drop = section('drop')
    const at = (step: number): number => {
      const values: number[] = []
      for (let b = drop.startBeat; b < drop.endBeat - 1; b++) values.push(f.lowPattern[b * PATTERN_STEPS_PER_BEAT + step])
      return mean(values)
    }
    expect(at(2)).toBeGreaterThan(at(0))
  })

  it('returns empty features for an empty grid', () => {
    const f = beatFeatures(mono.subarray(0, 1000), track.sampleRate, track.grid, 0)
    expect(f.beatEnergy.low).toEqual([])
    expect(f.lowPattern).toEqual([])
  })
})
