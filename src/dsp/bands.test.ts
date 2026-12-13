import { describe, expect, it } from 'vitest'
import { LOW_MID_RANGE, MID_HIGH_RANGE, averageSpectrum, calibrateBands } from './bands'
import { DEFAULT_CROSSOVER, lr4Highpass, lr4Lowpass } from './filters'
import { synthesizeDemoTrack } from './synth'
import { seededRandom, toMono } from './util'

const SR = 44100

function noise(seconds: number, seed: number): Float32Array {
  const rand = seededRandom(seed)
  const x = new Float32Array(SR * seconds)
  for (let i = 0; i < x.length; i++) x[i] = rand() * 2 - 1
  return x
}

function bandNoise(seconds: number, seed: number, lo: number | null, hi: number | null, gain: number): Float32Array {
  const x = noise(seconds, seed)
  if (lo !== null) lr4Highpass(x, SR, lo, x)
  if (hi !== null) lr4Lowpass(x, SR, hi, x)
  for (let i = 0; i < x.length; i++) x[i] *= gain
  return x
}

function expectValid(c: ReturnType<typeof calibrateBands>): void {
  expect(c.lowMidHz).toBeGreaterThanOrEqual(LOW_MID_RANGE[0])
  expect(c.lowMidHz).toBeLessThanOrEqual(LOW_MID_RANGE[1])
  expect(c.midHighHz).toBeGreaterThanOrEqual(MID_HIGH_RANGE[0])
  expect(c.midHighHz).toBeLessThanOrEqual(MID_HIGH_RANGE[1])
  const { low, mid, high } = c.energyShare
  for (const v of [low, mid, high]) {
    expect(v).toBeGreaterThanOrEqual(0)
    expect(v).toBeLessThanOrEqual(1)
  }
  expect(low + mid + high).toBeCloseTo(1, 9)
}

describe('calibrateBands', () => {
  it('finds engineered valleys between three bands of energy', () => {
    // Bass body up to 110 Hz, mids 500 Hz..1.5 kHz, highs from 8 kHz: the gaps
    // are centred (on a log axis) near 235 Hz and 3.5 kHz.
    const low = bandNoise(8, 1, null, 110, 1)
    const mid = bandNoise(8, 2, 500, 1500, 0.5)
    const high = bandNoise(8, 3, 8000, null, 0.3)
    const x = new Float32Array(low.length)
    for (let i = 0; i < x.length; i++) x[i] = low[i] + mid[i] + high[i]
    const c = calibrateBands(x, SR)
    expectValid(c)
    expect(c.lowMidHz).toBeGreaterThan(170)
    expect(c.lowMidHz).toBeLessThan(320)
    expect(c.midHighHz).toBeGreaterThan(2600)
    expect(c.midHighHz).toBeLessThan(4800)
  })

  it('follows the valley when the record is voiced differently', () => {
    // Gap between 80 Hz and 250 Hz (centre ~140 Hz); gap between 3 kHz and 12 kHz (centre 6 kHz).
    const low = bandNoise(8, 4, null, 80, 1)
    const mid = bandNoise(8, 5, 250, 3000, 0.5)
    const high = bandNoise(8, 6, 12000, null, 0.4)
    const x = new Float32Array(low.length)
    for (let i = 0; i < x.length; i++) x[i] = low[i] + mid[i] + high[i]
    const c = calibrateBands(x, SR)
    expectValid(c)
    expect(c.lowMidHz).toBeLessThan(190)
    expect(c.midHighHz).toBeGreaterThan(4500)
  })

  it('falls back to the defaults when the spectrum has no valley', () => {
    const c = calibrateBands(noise(6, 7), SR)
    expectValid(c)
    expect(c.lowMidHz).toBe(DEFAULT_CROSSOVER.lowMidHz)
    expect(c.midHighHz).toBe(DEFAULT_CROSSOVER.midHighHz)
    // White noise: energy share is proportional to bandwidth.
    expect(c.energyShare.high).toBeCloseTo((22050 - 3500) / 22050, 1)
  })

  it('handles silence and very short input', () => {
    expectValid(calibrateBands(new Float32Array(SR), SR))
    expectValid(calibrateBands(new Float32Array(100), SR))
    expectValid(calibrateBands(noise(1, 9).subarray(0, 3000), SR))
  })

  it('stays in range on synth records and puts their weight in the low band', () => {
    for (const seed of [1, 2, 3]) {
      const track = synthesizeDemoTrack({ bpm: 124 + seed, bars: 16, keyTonic: seed * 3, mode: 'minor', seed })
      const c = calibrateBands(toMono(track.channels), track.sampleRate)
      expectValid(c)
      expect(c.energyShare.low).toBeGreaterThan(c.energyShare.mid)
    }
  })
})

describe('averageSpectrum', () => {
  it('peaks at the frequency of a sine', () => {
    const x = new Float32Array(SR * 2)
    for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 1000 * i) / SR)
    const p = averageSpectrum(x, 4096)
    expect(p.length).toBe(2049)
    let best = 0
    for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k
    expect((best * SR) / 4096).toBeGreaterThan(990)
    expect((best * SR) / 4096).toBeLessThan(1010)
  })
})
