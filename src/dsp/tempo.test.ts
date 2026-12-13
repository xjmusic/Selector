import { describe, expect, it } from 'vitest'
import { synthesizeDemoTrack } from './synth'
import { STEADY_GRID_CONFIDENCE } from '@shared/grid'
import { MAX_BPM, MIN_BPM, chooseReading, detectGrid, onsetEnvelope } from './tempo'
import { resampleLinear, seededRandom, toMono } from './util'

/** Signed distance between two beat phases, seconds, wrapped to half a beat. */
function phaseError(detected: number, truth: number, bpm: number): number {
  const period = 60 / bpm
  let e = (detected - truth) % period
  if (e > period / 2) e -= period
  if (e < -period / 2) e += period
  return e
}

describe('detectGrid', () => {
  it.each([
    [120, 0],
    [126, 0.137],
    [128, 0.05],
    [133.5, 0.3],
    [140, 0.211],
    [174, 0.011],
  ])('recovers %f BPM with the first beat at %f s', (bpm, firstBeatSec) => {
    const track = synthesizeDemoTrack({ bpm, bars: 32, keyTonic: 9, mode: 'minor', seed: Math.round(bpm * 10), firstBeatSec })
    const grid = detectGrid(toMono(track.channels), track.sampleRate)
    expect(Math.abs(grid.bpm - bpm)).toBeLessThan(0.05)
    expect(Math.abs(phaseError(grid.firstBeatSec, firstBeatSec, bpm))).toBeLessThan(0.01)
    // firstBeatSec is the first in-phase beat at or after zero.
    expect(grid.firstBeatSec).toBeGreaterThanOrEqual(0)
    expect(grid.firstBeatSec).toBeLessThan(60 / grid.bpm)
    expect(grid.confidence).toBeGreaterThan(0.3)
    expect(grid.confidence).toBeLessThanOrEqual(1)
  })

  it('snaps to exact whole and half tempos, and keeps genuinely odd ones', () => {
    const detect = (bpm: number): number => {
      const track = synthesizeDemoTrack({ bpm, bars: 32, keyTonic: 2, mode: 'major', seed: 99 })
      return detectGrid(toMono(track.channels), track.sampleRate).bpm
    }
    expect(detect(125)).toBe(125)
    expect(detect(127.5)).toBe(127.5)
    // 123.27 is neither; it must not be rounded to 123 or 123.5.
    expect(detect(123.27)).toBeCloseTo(123.27, 1)
  })

  it('stays locked over a long record (no drift at the last beat)', () => {
    const bpm = 127
    const track = synthesizeDemoTrack({ bpm, bars: 160, keyTonic: 0, mode: 'minor', seed: 4, firstBeatSec: 0.08, sampleRate: 22050 })
    const duration = track.channels[0].length / track.sampleRate
    expect(duration).toBeGreaterThan(300)
    const grid = detectGrid(toMono(track.channels), track.sampleRate)
    const lastBeat = 160 * 4 - 1
    const truth = 0.08 + (lastBeat * 60) / bpm
    const detected = grid.firstBeatSec + (lastBeat * 60) / grid.bpm
    expect(Math.abs(detected - truth)).toBeLessThan(0.005)
  })

  it('works at 48 kHz', () => {
    const track = synthesizeDemoTrack({ bpm: 124, bars: 24, keyTonic: 5, mode: 'minor', seed: 8, firstBeatSec: 0.2, sampleRate: 48000 })
    const grid = detectGrid(toMono(track.channels), 48000)
    expect(grid.bpm).toBe(124)
    expect(Math.abs(phaseError(grid.firstBeatSec, 0.2, 124))).toBeLessThan(0.005)
  })

  it('calls a steady record locked: confidence is how well the grid holds, not how many onsets fall on the beat', () => {
    // Hats, claps and off-beat bass sit between the beats of a perfect four-on-the-floor record.
    for (const [bpm, seed] of [[124, 3], [128, 4], [140, 5]] as const) {
      const track = synthesizeDemoTrack({ bpm, bars: 64, keyTonic: 9, mode: 'minor', seed, sampleRate: 22050 })
      expect(detectGrid(toMono(track.channels), track.sampleRate).confidence).toBeGreaterThanOrEqual(STEADY_GRID_CONFIDENCE)
    }
  })

  it('does not call a record steady when half of it runs at another tempo', () => {
    const track = synthesizeDemoTrack({ bpm: 126, bars: 96, keyTonic: 9, mode: 'minor', seed: 3, sampleRate: 22050 })
    const mono = toMono(track.channels)
    const half = mono.length >> 1
    for (const percent of [0.2, 1, 3]) {
      // The second half sped up: a turntable rip, or a live drummer.
      const fast = resampleLinear(mono.subarray(half), track.sampleRate * (1 + percent / 100), track.sampleRate)
      const drifting = new Float32Array(half + fast.length)
      drifting.set(mono.subarray(0, half))
      drifting.set(fast, half)
      const grid = detectGrid(drifting, track.sampleRate)
      expect(grid.confidence).toBeLessThan(STEADY_GRID_CONFIDENCE)
      expect(grid.confidence).toBeGreaterThan(0)
    }
  })

  it('reports no confidence for silence, too-short audio and low confidence for noise', () => {
    expect(detectGrid(new Float32Array(44100 * 20), 44100).confidence).toBe(0)
    expect(detectGrid(new Float32Array(1000), 44100).confidence).toBe(0)
    const rand = seededRandom(1)
    const noise = new Float32Array(44100 * 30)
    for (let i = 0; i < noise.length; i++) noise[i] = rand() * 2 - 1
    const grid = detectGrid(noise, 44100)
    expect(grid.confidence).toBeLessThan(0.25)
    expect(grid.bpm).toBeGreaterThanOrEqual(MIN_BPM * 0.98)
    expect(grid.bpm).toBeLessThanOrEqual(MAX_BPM * 1.02)
    expect(Number.isFinite(grid.firstBeatSec)).toBe(true)
  })
})

describe('onsetEnvelope', () => {
  it('spikes at clicks and is flat in between', () => {
    const sr = 44100
    const x = new Float32Array(sr * 4)
    for (let t = 0.5; t < 4; t += 0.5) {
      const at = Math.round(t * sr)
      for (let i = 0; i < 200; i++) x[at + i] = Math.exp(-i / 40) * (i % 2 ? -1 : 1)
    }
    const onset = onsetEnvelope(x, sr)
    expect(onset.frameRate).toBeGreaterThan(100)
    let max = 0
    for (const v of onset.envelope) max = Math.max(max, v)
    const timeOf = (i: number): number => onset.timeOffsetSec + i / onset.frameRate
    for (let i = 0; i < onset.envelope.length; i++) {
      if (onset.envelope[i] > 0.5 * max) {
        const t = timeOf(i)
        const nearest = Math.round(t * 2) / 2
        expect(Math.abs(t - nearest)).toBeLessThan(0.03)
      }
    }
    expect(max).toBeGreaterThan(0)
  })
})

describe('detectGrid with what is known beforehand', () => {
  it('takes the reading of the pulse a tag names, and ignores a tag that names no reading of it', () => {
    // The 2:3 lattice: drum & bass at 174 read as 116 from its snares.
    expect(chooseReading(116, 174)).toBe(174)
    expect(chooseReading(87, 174)).toBe(174)
    expect(chooseReading(124, 124.2)).toBe(124)
    expect(chooseReading(124, 100)).toBe(124)
    expect(chooseReading(124, undefined)).toBe(124)
  })

  it('a tag at half time moves the grid to it; the phase still comes from the audio', () => {
    const track = synthesizeDemoTrack({ bpm: 174, bars: 32, keyTonic: 9, mode: 'minor', seed: 17, firstBeatSec: 0.12 })
    const mono = toMono(track.channels)
    expect(detectGrid(mono, track.sampleRate).bpm).toBeCloseTo(174, 1)
    const hinted = detectGrid(mono, track.sampleRate, { hintBpm: 87 })
    expect(Math.abs(hinted.bpm - 87)).toBeLessThan(0.05)
    expect(Math.abs(phaseError(hinted.firstBeatSec, 0.12, hinted.bpm))).toBeLessThan(0.01)
  })

  it('finds the phase for a tempo the human typed', () => {
    const track = synthesizeDemoTrack({ bpm: 126, bars: 24, keyTonic: 4, mode: 'minor', seed: 23, firstBeatSec: 0.173 })
    const grid = detectGrid(toMono(track.channels), track.sampleRate, { fixedBpm: 126 })
    expect(grid.bpm).toBe(126)
    expect(Math.abs(phaseError(grid.firstBeatSec, 0.173, 126))).toBeLessThan(0.01)
  })
})
