import { describe, expect, it } from 'vitest'
import type { WaveformData } from '@shared/types'
import { quantizeToInt16 } from '@dsp/pcm16'
import { buildPyramid, pickLevel, sampleEnvelope, sampleMinMax, sampleMinMaxInt16 } from './waveformLod'

function waveformOf(columns: number, value: (i: number) => number): WaveformData {
  const low = Uint8Array.from({ length: columns }, (_, i) => value(i))
  return { pointsPerSecond: 100, durationSec: columns / 100, low, mid: new Uint8Array(columns), high: new Uint8Array(columns) }
}

describe('band pyramid', () => {
  it('halves until small, keeping peaks', () => {
    const waveform = waveformOf(42000, (i) => (i === 12345 ? 255 : 10))
    const pyramid = buildPyramid(waveform)
    expect(pyramid.levels[0].low).toBe(waveform.low)
    expect(pyramid.levels.map((l) => l.low.length)).toEqual([42000, 21000, 10500, 5250, 2625, 1313, 657, 329, 165])
    for (const [k, level] of pyramid.levels.entries()) {
      expect(level.low[12345 >> k]).toBe(255)
      expect(level.low.filter((v) => v === 255).length).toBe(1)
    }
  })
  it('picks the coarsest level with at least a column per pixel', () => {
    const pyramid = buildPyramid(waveformOf(42000, () => 1))
    expect(pickLevel(pyramid, 0.3)).toBe(0)
    expect(pickLevel(pyramid, 1.9)).toBe(0)
    expect(pickLevel(pyramid, 2)).toBe(1)
    expect(pickLevel(pyramid, 28)).toBe(4)
    expect(pickLevel(pyramid, 1e9)).toBe(pyramid.levels.length - 1)
  })
})

describe('sampleEnvelope', () => {
  it('never loses a peak when zoomed out', () => {
    const pyramid = buildPyramid(waveformOf(42000, (i) => (i === 30001 ? 255 : 0)))
    const out = new Float32Array(1000)
    sampleEnvelope(pyramid, 'low', 0, 420 / 1000, out)
    const hits = [...out].map((v, x) => (v > 0 ? x : -1)).filter((x) => x >= 0)
    expect(hits.length).toBeGreaterThanOrEqual(1)
    // A coarse column straddles pixel boundaries, so the peak may show in the neighbouring pixel too, never further.
    expect(hits.length).toBeLessThanOrEqual(3)
    expect(hits.every((x) => Math.abs(x - 30001 / 42) <= 2)).toBe(true)
    expect(Math.max(...out)).toBe(1)
  })
  it('reads columns one to one at native zoom', () => {
    const pyramid = buildPyramid(waveformOf(1000, (i) => i % 256))
    const out = new Float32Array(50)
    sampleEnvelope(pyramid, 'low', 2, 0.01, out)
    expect(out[0]).toBeGreaterThanOrEqual(200 / 255 - 1e-6)
    expect(out[0]).toBeLessThanOrEqual(201 / 255 + 1e-6)
    expect(out[49]).toBeGreaterThanOrEqual(249 / 255 - 1e-6)
  })
  it('interpolates when zoomed in past the data', () => {
    const pyramid = buildPyramid(waveformOf(10, (i) => (i === 5 ? 200 : 100)))
    const out = new Float32Array(40)
    // 4 px per column, starting at column 4.
    sampleEnvelope(pyramid, 'low', 0.04, 0.0025, out)
    expect(out[1]).toBeCloseTo(100 / 255, 2)
    expect(Math.max(...out)).toBeLessThanOrEqual(200 / 255 + 1e-6)
    // Rising towards the middle of column 5 (pixel 6), then falling again.
    expect(out[4]).toBeGreaterThan(out[2])
    expect(out[5]).toBeGreaterThan(out[4])
    expect(out[9]).toBeLessThan(out[7])
  })
  it('is silent outside the audio', () => {
    const pyramid = buildPyramid(waveformOf(100, () => 255))
    const out = new Float32Array(30).fill(9)
    sampleEnvelope(pyramid, 'low', -0.1, 0.01, out)
    expect([...out.subarray(0, 9)].every((v) => v === 0)).toBe(true)
    expect(out[12]).toBe(1)
    const beyond = new Float32Array(10).fill(9)
    sampleEnvelope(pyramid, 'low', 5, 0.01, beyond)
    expect([...beyond].every((v) => v === 0)).toBe(true)
  })
})

describe('sampleMinMax', () => {
  it('finds the extremes of the averaged channels under each pixel', () => {
    const left = Float32Array.from({ length: 1000 }, (_, i) => (i === 205 ? 1 : i === 610 ? -1 : 0))
    const right = Float32Array.from({ length: 1000 }, (_, i) => (i === 205 ? 0.5 : 0))
    const min = new Float32Array(10)
    const max = new Float32Array(10)
    sampleMinMax([left, right], 1000, 0, 0.1, min, max)
    expect(max[2]).toBeCloseTo(0.75, 6)
    expect(min[6]).toBeCloseTo(-0.5, 6)
    expect(max[0]).toBe(0)
  })
  it('is flat outside the audio', () => {
    const min = new Float32Array(4).fill(9)
    const max = new Float32Array(4).fill(9)
    sampleMinMax([new Float32Array(100).fill(0.5)], 100, 2, 0.1, min, max)
    expect([...min, ...max].every((v) => v === 0)).toBe(true)
  })
})

describe('sampleMinMaxInt16', () => {
  it('draws the same outline from the Int16 mono copy as from the Float32 channels, to the rounding', () => {
    const left = Float32Array.from({ length: 3000 }, (_, i) => 0.8 * Math.sin(i / 7) * (i < 1500 ? 1 : 0.01))
    const right = Float32Array.from({ length: 3000 }, (_, i) => 0.3 * Math.cos(i / 5) * (i < 1500 ? 1 : 0.01))
    const { pcm, scales } = quantizeToInt16([left, right])
    const mono = Int16Array.from(pcm[0], (v, i) => (v + pcm[1][i]) >> 1)
    const a = { min: new Float32Array(30), max: new Float32Array(30) }
    const b = { min: new Float32Array(30), max: new Float32Array(30) }
    sampleMinMax([left, right], 1000, 0, 0.1, a.min, a.max)
    sampleMinMaxInt16(mono, scales, 1000, 0, 0.1, b.min, b.max)
    for (let x = 0; x < 30; x++) {
      // Within a step of the block's scale (the quiet half has its own, much finer one).
      const step = scales[Math.min(scales.length - 1, (x * 100) >> 10)] * 1.5
      expect(Math.abs(a.min[x] - b.min[x])).toBeLessThanOrEqual(step)
      expect(Math.abs(a.max[x] - b.max[x])).toBeLessThanOrEqual(step)
    }
  })
  it('is flat outside the audio', () => {
    const min = new Float32Array(4).fill(9)
    const max = new Float32Array(4).fill(9)
    sampleMinMaxInt16(new Int16Array(100).fill(100), new Float32Array(1).fill(1e-4), 100, 2, 0.1, min, max)
    expect([...min, ...max].every((v) => v === 0)).toBe(true)
  })
})
