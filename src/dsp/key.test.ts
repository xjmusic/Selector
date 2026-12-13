import { describe, expect, it } from 'vitest'
import { MAJOR_PROFILE, MINOR_PROFILE, camelotOf, computeChroma, estimateKey, keyFromChroma, keyName } from './key'
import { synthesizeDemoTrack } from './synth'
import { toMono } from './util'

// The standard Camelot wheel, written out by hand (index = pitch class of the tonic, C = 0).
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B']
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A']

describe('camelotOf', () => {
  it('is exact for all 24 keys', () => {
    for (let pc = 0; pc < 12; pc++) {
      expect(camelotOf(pc, 'major')).toBe(CAMELOT_MAJOR[pc])
      expect(camelotOf(pc, 'minor')).toBe(CAMELOT_MINOR[pc])
    }
    expect(new Set([...CAMELOT_MAJOR, ...CAMELOT_MINOR]).size).toBe(24)
  })

  it('has the landmark keys right and wraps pitch classes', () => {
    expect(camelotOf(9, 'minor')).toBe('8A') // A minor
    expect(camelotOf(0, 'major')).toBe('8B') // C major
    expect(camelotOf(12, 'major')).toBe('8B')
    expect(camelotOf(-3, 'minor')).toBe('8A')
    // Relative keys share a number; a fifth up is the next number.
    for (let pc = 0; pc < 12; pc++) {
      expect(parseInt(camelotOf(pc, 'major'))).toBe(parseInt(camelotOf((pc + 9) % 12, 'minor')))
      expect(parseInt(camelotOf((pc + 7) % 12, 'major'))).toBe((parseInt(camelotOf(pc, 'major')) % 12) + 1)
    }
  })
})

describe('keyFromChroma', () => {
  it('identifies each of the 24 rotated profiles with high confidence', () => {
    for (let tonic = 0; tonic < 12; tonic++) {
      for (const mode of ['major', 'minor'] as const) {
        const profile = mode === 'major' ? MAJOR_PROFILE : MINOR_PROFILE
        const chroma = Array.from({ length: 12 }, (_, pc) => profile[(pc - tonic + 12) % 12])
        const key = keyFromChroma(chroma)
        expect(keyName(key.tonic, key.mode)).toBe(keyName(tonic, mode))
        expect(key.camelot).toBe(camelotOf(tonic, mode))
        expect(key.confidence).toBeGreaterThan(0.5)
      }
    }
  })

  it('has no confidence in a flat chroma', () => {
    expect(keyFromChroma(new Array(12).fill(1 / 12)).confidence).toBe(0)
  })
})

describe('computeChroma', () => {
  const sr = 44100
  const tone = (hzs: number[], seconds = 6): Float32Array => {
    const x = new Float32Array(sr * seconds)
    for (const hz of hzs) for (let i = 0; i < x.length; i++) x[i] += (0.3 / hzs.length) * Math.sin((2 * Math.PI * hz * i) / sr)
    return x
  }

  it('maps pure tones to their pitch class', () => {
    const a = computeChroma(tone([220, 440]), sr)
    expect(a.indexOf(Math.max(...a))).toBe(9)
    expect(a[9]).toBeGreaterThan(0.9)
    expect(a.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 6)
    const e = computeChroma(tone([329.63]), sr)
    expect(e.indexOf(Math.max(...e))).toBe(4)
  })

  it('compensates for a record that is tuned 30 cents sharp', () => {
    const sharp = Math.pow(2, 30 / 1200)
    // C major triad, every note 30 cents sharp.
    const chroma = computeChroma(tone([261.63 * sharp, 329.63 * sharp, 392.0 * sharp]), sr)
    expect(chroma[0] + chroma[4] + chroma[7]).toBeGreaterThan(0.95)
  })

  it('returns a uniform chroma for silence', () => {
    const chroma = computeChroma(new Float32Array(sr * 2), sr)
    for (const v of chroma) expect(v).toBeCloseTo(1 / 12, 9)
  })
})

describe('estimateKey', () => {
  it.each([
    [9, 'minor', '8A'],
    [0, 'major', '8B'],
    [5, 'minor', '4A'],
    [7, 'major', '9B'],
    [2, 'minor', '7A'],
    [10, 'major', '6B'],
    [8, 'minor', '1A'],
    [4, 'major', '12B'],
  ] as const)('recovers the key of a synth track (tonic %i %s = %s)', (tonic, mode, camelot) => {
    const track = synthesizeDemoTrack({ bpm: 126, bars: 32, keyTonic: tonic, mode, seed: 100 + tonic })
    const key = estimateKey(toMono(track.channels), track.sampleRate)
    expect(keyName(key.tonic, key.mode)).toBe(keyName(tonic, mode))
    expect(key.camelot).toBe(camelot)
    expect(key.confidence).toBeGreaterThan(0)
    expect(key.confidence).toBeLessThanOrEqual(1)
    expect(key.chroma).toHaveLength(12)
    expect(key.chroma.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 6)
  })
})
