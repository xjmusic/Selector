import { describe, expect, it } from 'vitest'
import { fftInPlace } from './fft'
import {
  DEFAULT_CROSSOVER,
  allpassCoeffs,
  bandStages,
  forEachBand,
  highpassCoeffs,
  isolateBand,
  lowpassCoeffs,
  lr4Highpass,
  lr4Lowpass,
  processBiquad,
  processCascade,
  splitBands,
} from './filters'
import { gainToDb, rms, seededRandom } from './util'

const SR = 44100

/** Magnitude response (dB) of an impulse response at the given frequencies. */
function responseDb(impulseResponse: Float32Array, freqs: number[]): number[] {
  const n = impulseResponse.length
  const re = Float64Array.from(impulseResponse)
  const im = new Float64Array(n)
  fftInPlace(re, im)
  return freqs.map((f) => {
    const k = Math.round((f * n) / SR)
    return gainToDb(Math.hypot(re[k], im[k]))
  })
}

function impulse(n = 65536): Float32Array {
  const x = new Float32Array(n)
  x[0] = 1
  return x
}

function sine(hz: number, seconds = 1, amp = 0.5): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return x
}

/** Steady-state level, skipping the filter's settling time. */
const level = (x: Float32Array): number => gainToDb(rms(x, Math.floor(x.length / 2)))

const logFreqs = (lo: number, hi: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => lo * Math.pow(hi / lo, i / (count - 1)))

describe('biquads', () => {
  it('Butterworth low-pass and high-pass are -3 dB at the corner and flat in the pass band', () => {
    const [lpPass, lpCorner, lpStop] = responseDb(processBiquad(impulse(), lowpassCoeffs(1000, SR)), [100, 1000, 4000])
    expect(lpPass).toBeCloseTo(0, 1)
    expect(lpCorner).toBeCloseTo(-3.01, 1)
    // 12 dB/octave: two octaves up is about -24 dB.
    expect(lpStop).toBeLessThan(-22)
    const [hpStop, hpCorner, hpPass] = responseDb(processBiquad(impulse(), highpassCoeffs(1000, SR)), [250, 1000, 10000])
    expect(hpPass).toBeCloseTo(0, 1)
    expect(hpCorner).toBeCloseTo(-3.01, 1)
    expect(hpStop).toBeLessThan(-22)
  })

  it('all-pass has unity magnitude everywhere', () => {
    const db = responseDb(processBiquad(impulse(), allpassCoeffs(3000, SR)), logFreqs(30, 20000, 40))
    for (const v of db) expect(Math.abs(v)).toBeLessThan(0.01)
  })

  it('LR4 filters are -6 dB at the crossover and 24 dB/octave beyond it', () => {
    const lp = responseDb(lr4Lowpass(impulse(), SR, 500), [500, 2000])
    expect(lp[0]).toBeCloseTo(-6.02, 1)
    expect(lp[1]).toBeLessThan(-45)
    const hp = responseDb(lr4Highpass(impulse(), SR, 500), [500, 125])
    expect(hp[0]).toBeCloseTo(-6.02, 1)
    expect(hp[1]).toBeLessThan(-45)
  })

  it('processes in place and in cascade identically to separate passes', () => {
    const rand = seededRandom(3)
    const x = new Float32Array(2000)
    for (let i = 0; i < x.length; i++) x[i] = rand() * 2 - 1
    const a = lowpassCoeffs(800, SR)
    const b = highpassCoeffs(200, SR)
    const separate = processBiquad(processBiquad(x, a), b)
    const cascade = processCascade(x, [a, b])
    const inPlace = x.slice()
    processCascade(inPlace, [a, b], inPlace)
    for (let i = 0; i < x.length; i++) {
      expect(cascade[i]).toBeCloseTo(separate[i], 6)
      expect(inPlace[i]).toBeCloseTo(separate[i], 6)
    }
    const copy = processCascade(x, [])
    expect(copy).not.toBe(x)
    expect(Array.from(copy)).toEqual(Array.from(x))
  })
})

describe('splitBands', () => {
  it.each([
    [200, 3500],
    [120, 2000],
    [350, 2000],
    [350, 6000],
    [120, 6000],
  ])('bands sum back flat within 0.5 dB (crossovers %i / %i Hz)', (lowMid, midHigh) => {
    const bands = splitBands(impulse(), SR, lowMid, midHigh)
    const sum = new Float32Array(bands.low.length)
    for (let i = 0; i < sum.length; i++) sum[i] = bands.low[i] + bands.mid[i] + bands.high[i]
    const db = responseDb(sum, logFreqs(20, 20000, 200))
    for (const v of db) expect(Math.abs(v)).toBeLessThan(0.5)
  })

  it('isolates each band by more than 30 dB', () => {
    const { lowMidHz, midHighHz } = DEFAULT_CROSSOVER
    const low = splitBands(sine(60), SR, lowMidHz, midHighHz)
    expect(level(low.low)).toBeCloseTo(level(sine(60)), 0)
    expect(level(low.low) - level(low.high)).toBeGreaterThan(30)
    expect(level(low.low) - level(low.mid)).toBeGreaterThan(30)

    const mid = splitBands(sine(900), SR, lowMidHz, midHighHz)
    expect(level(mid.mid)).toBeCloseTo(level(sine(900)), 0)
    expect(level(mid.mid) - level(mid.low)).toBeGreaterThan(30)
    expect(level(mid.mid) - level(mid.high)).toBeGreaterThan(30)

    const high = splitBands(sine(12000), SR, lowMidHz, midHighHz)
    expect(level(high.high)).toBeCloseTo(level(sine(12000)), 0)
    expect(level(high.high) - level(high.low)).toBeGreaterThan(30)
    expect(level(high.high) - level(high.mid)).toBeGreaterThan(30)
  })

  it('isolateBand and bandStages agree with splitBands', () => {
    const rand = seededRandom(11)
    const x = new Float32Array(4096)
    for (let i = 0; i < x.length; i++) x[i] = rand() * 2 - 1
    const bands = splitBands(x, SR, 250, 4000)
    for (const band of ['low', 'mid', 'high'] as const) {
      const single = isolateBand(x, SR, 250, 4000, band)
      const manual = processCascade(x, bandStages(band, SR, 250, 4000))
      expect(Array.from(single)).toEqual(Array.from(bands[band]))
      expect(Array.from(manual)).toEqual(Array.from(bands[band]))
    }
    expect(bandStages('low', SR, 250, 4000)).toHaveLength(3)
    expect(bandStages('mid', SR, 250, 4000)).toHaveLength(4)
  })
})

describe('forEachBand', () => {
  it('delivers analysis bands whose levels match the exact split', () => {
    const rand = seededRandom(5)
    const x = new Float32Array(SR * 2)
    for (let i = 0; i < x.length; i++) {
      x[i] = 0.4 * Math.sin((2 * Math.PI * 70 * i) / SR) + 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR) + 0.1 * (rand() * 2 - 1)
    }
    const exact = splitBands(x, SR, 200, 3500)
    const seen: string[] = []
    forEachBand(x, SR, { lowMidHz: 200, midHighHz: 3500 }, (band, signal, rate) => {
      seen.push(band)
      // The low band arrives decimated; duration must still match.
      expect(signal.length / rate).toBeCloseTo(x.length / SR, 2)
      expect(gainToDb(rms(signal))).toBeCloseTo(gainToDb(rms(exact[band])), 0)
    })
    expect(seen).toEqual(['low', 'mid', 'high'])
  })

  it('passes pre-split bands straight through', () => {
    const bands = splitBands(sine(100, 0.1), SR, 200, 3500)
    forEachBand(bands, SR, DEFAULT_CROSSOVER, (band, signal, rate) => {
      expect(signal).toBe(bands[band])
      expect(rate).toBe(SR)
    })
  })
})
