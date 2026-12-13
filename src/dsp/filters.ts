/**
 * RBJ biquads and the 3-band Linkwitz-Riley isolator split.
 *
 * The renderer builds the same topology from Web Audio BiquadFilterNodes, so
 * what is analysed here is what is heard:
 *
 *   low  = AP(midHigh) <- LP(lowMid) <- LP(lowMid) <- in
 *   mid  = LP(midHigh) <- LP(midHigh) <- HP(lowMid) <- HP(lowMid) <- in
 *   high = HP(midHigh) <- HP(midHigh) <- HP(lowMid) <- HP(lowMid) <- in
 *
 * Every LP/HP is a Butterworth biquad (Q = 1/sqrt(2)); two in series make a
 * 4th-order Linkwitz-Riley slope. The low band needs the 2nd-order all-pass at
 * the upper crossover because mid + high equals exactly that all-pass applied
 * to the high-passed signal; without it the three bands do not sum flat.
 */
import type { Band } from '@shared/types'
import { decimate } from './util'

export interface BiquadCoeffs {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

export const BUTTERWORTH_Q = Math.SQRT1_2

export type BandSignals = Record<Band, Float32Array>

export interface Crossover {
  lowMidHz: number
  midHighHz: number
}

/** Used when a record has not been calibrated yet. */
export const DEFAULT_CROSSOVER: Crossover = { lowMidHz: 200, midHighHz: 3500 }

function rbj(kind: 'lowpass' | 'highpass' | 'allpass', hz: number, sampleRate: number, q: number): BiquadCoeffs {
  // Keep the corner strictly inside (0, Nyquist) so the filter stays stable for odd inputs.
  const f = Math.min(Math.max(hz, 1), sampleRate * 0.49)
  const w0 = (2 * Math.PI * f) / sampleRate
  const cos = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0
  if (kind === 'lowpass') {
    const b1 = (1 - cos) / a0
    return { b0: b1 / 2, b1, b2: b1 / 2, a1, a2 }
  }
  if (kind === 'highpass') {
    const b1 = -(1 + cos) / a0
    return { b0: -b1 / 2, b1, b2: -b1 / 2, a1, a2 }
  }
  return { b0: a2, b1: a1, b2: 1, a1, a2 }
}

export const lowpassCoeffs = (hz: number, sampleRate: number, q = BUTTERWORTH_Q): BiquadCoeffs =>
  rbj('lowpass', hz, sampleRate, q)
export const highpassCoeffs = (hz: number, sampleRate: number, q = BUTTERWORTH_Q): BiquadCoeffs =>
  rbj('highpass', hz, sampleRate, q)
export const allpassCoeffs = (hz: number, sampleRate: number, q = BUTTERWORTH_Q): BiquadCoeffs =>
  rbj('allpass', hz, sampleRate, q)

/**
 * Runs one biquad over `input` (transposed direct form II, double-precision
 * state). `out` may be the same array as `input`.
 */
export function processBiquad(input: Float32Array, c: BiquadCoeffs, out: Float32Array = new Float32Array(input.length)): Float32Array {
  const { b0, b1, b2, a1, a2 } = c
  let z1 = 0
  let z2 = 0
  const n = input.length
  for (let i = 0; i < n; i++) {
    const x = input[i]
    const y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b2 * x - a2 * y
    out[i] = y
  }
  return out
}

/** Runs several biquads in series. `out` may alias `input`. */
export function processCascade(input: Float32Array, stages: readonly BiquadCoeffs[], out: Float32Array = new Float32Array(input.length)): Float32Array {
  if (stages.length === 0) {
    if (out !== input) out.set(input)
    return out
  }
  processBiquad(input, stages[0], out)
  for (let s = 1; s < stages.length; s++) processBiquad(out, stages[s], out)
  return out
}

/** 4th-order Linkwitz-Riley low-pass (two Butterworth biquads). */
export function lr4Lowpass(input: Float32Array, sampleRate: number, hz: number, out?: Float32Array): Float32Array {
  const c = lowpassCoeffs(hz, sampleRate)
  return processCascade(input, [c, c], out)
}

/** 4th-order Linkwitz-Riley high-pass (two Butterworth biquads). */
export function lr4Highpass(input: Float32Array, sampleRate: number, hz: number, out?: Float32Array): Float32Array {
  const c = highpassCoeffs(hz, sampleRate)
  return processCascade(input, [c, c], out)
}

/** The biquad chain (in processing order) that isolates one band. */
export function bandStages(band: Band, sampleRate: number, lowMidHz: number, midHighHz: number): BiquadCoeffs[] {
  const lp1 = lowpassCoeffs(lowMidHz, sampleRate)
  const hp1 = highpassCoeffs(lowMidHz, sampleRate)
  const lp2 = lowpassCoeffs(midHighHz, sampleRate)
  const hp2 = highpassCoeffs(midHighHz, sampleRate)
  if (band === 'low') return [lp1, lp1, allpassCoeffs(midHighHz, sampleRate)]
  if (band === 'mid') return [hp1, hp1, lp2, lp2]
  return [hp1, hp1, hp2, hp2]
}

/** Isolates a single band; use this instead of splitBands when memory matters. */
export function isolateBand(
  mono: Float32Array,
  sampleRate: number,
  lowMidHz: number,
  midHighHz: number,
  band: Band,
  out?: Float32Array,
): Float32Array {
  return processCascade(mono, bandStages(band, sampleRate, lowMidHz, midHighHz), out)
}

/** Splits a signal into three bands whose sum is an all-pass of the input. */
export function splitBands(mono: Float32Array, sampleRate: number, lowMidHz: number, midHighHz: number): BandSignals {
  return {
    low: isolateBand(mono, sampleRate, lowMidHz, midHighHz, 'low'),
    mid: isolateBand(mono, sampleRate, lowMidHz, midHighHz, 'mid'),
    high: isolateBand(mono, sampleRate, lowMidHz, midHighHz, 'high'),
  }
}

/**
 * Feeds each band of `input` to `use`, for analysis (levels and envelopes, not
 * audio). For a mono input the split is done here as cheaply as possible: the
 * low band is computed on a decimated copy (it has no content up there
 * anyway) and mid/high share their first high-pass, so `use` is told each
 * band's sample rate. The low band skips the all-pass, which only matters
 * when the bands are summed again.
 */
export function forEachBand(
  input: Float32Array | BandSignals,
  sampleRate: number,
  crossover: Crossover,
  use: (band: Band, signal: Float32Array, bandSampleRate: number) => void,
): void {
  if (!(input instanceof Float32Array)) {
    use('low', input.low, sampleRate)
    use('mid', input.mid, sampleRate)
    use('high', input.high, sampleRate)
    return
  }
  const { lowMidHz, midHighHz } = crossover
  // Decimate only as far as leaves the low crossover several octaves below the new Nyquist.
  const factor = Math.max(1, Math.floor(sampleRate / Math.max(5500, lowMidHz * 16)))
  const lowRate = sampleRate / factor
  const low = decimate(input, factor)
  lr4Lowpass(low, lowRate, lowMidHz, low)
  use('low', low, lowRate)

  const hp1 = highpassCoeffs(lowMidHz, sampleRate)
  const lp2 = lowpassCoeffs(midHighHz, sampleRate)
  const hp2 = highpassCoeffs(midHighHz, sampleRate)
  const upper = processCascade(input, [hp1, hp1])
  const scratch = processCascade(upper, [lp2, lp2])
  use('mid', scratch, sampleRate)
  processCascade(upper, [hp2, hp2], upper)
  use('high', upper, sampleRate)
}
