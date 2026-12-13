/**
 * Per-record calibration of the 3-band isolator (README 9g).
 *
 * The crossovers are placed in the natural gaps of the record's long-term
 * spectrum: the valley above the kick/bass body and the valley below the
 * hat/cymbal region. Records without a clear valley get the defaults.
 */
import type { BandCalibration } from '@shared/types'
import { Spectrum } from './fft'
import { DEFAULT_CROSSOVER } from './filters'
import { clamp } from './util'

export const LOW_MID_RANGE: readonly [number, number] = [120, 350]
export const MID_HIGH_RANGE: readonly [number, number] = [2000, 6000]

const FFT_SIZE = 8192
const MAX_FRAMES = 400
const POINTS_PER_OCTAVE = 24
/** A valley must be at least this much below the humps on both sides to count. */
const MIN_VALLEY_DEPTH_DB = 2

/** Long-term average power spectrum (bins 0..FFT_SIZE/2) from frames spread over the track. */
export function averageSpectrum(mono: Float32Array, fftSize = FFT_SIZE): Float64Array {
  const spectrum = new Spectrum(fftSize)
  const out = new Float64Array(spectrum.bins)
  const frame = new Float32Array(spectrum.bins)
  const usable = mono.length - fftSize
  const frames = usable <= 0 ? 1 : Math.min(MAX_FRAMES, Math.floor(usable / (fftSize / 2)) + 1)
  const hop = frames > 1 ? usable / (frames - 1) : 0
  for (let f = 0; f < frames; f++) {
    spectrum.power(mono, Math.floor(f * hop), frame)
    for (let k = 0; k < out.length; k++) out[k] += frame[k]
  }
  for (let k = 0; k < out.length; k++) out[k] /= frames
  return out
}

interface Curve {
  hz: Float64Array
  db: Float64Array
}

/**
 * Energy per third-octave on a log-frequency grid. Constant-relative-bandwidth
 * integration removes the pink tilt every music spectrum has, so real valleys
 * are not hidden by the overall downward slope.
 */
function thirdOctaveCurve(power: Float64Array, sampleRate: number, fftSize: number): Curve {
  const cumulative = new Float64Array(power.length + 1)
  for (let k = 0; k < power.length; k++) cumulative[k + 1] = cumulative[k] + power[k]
  const energyBelow = (hz: number): number => {
    const pos = clamp((hz * fftSize) / sampleRate + 0.5, 0, power.length)
    const i = Math.floor(pos)
    return i >= power.length ? cumulative[power.length] : cumulative[i] + (pos - i) * power[i]
  }
  const top = Math.min(16000, sampleRate * 0.45)
  const count = Math.max(1, Math.floor(Math.log2(top / 30) * POINTS_PER_OCTAVE))
  const hz = new Float64Array(count)
  const db = new Float64Array(count)
  const halfBand = Math.pow(2, 1 / 6)
  for (let i = 0; i < count; i++) {
    const f = 30 * Math.pow(2, i / POINTS_PER_OCTAVE)
    hz[i] = f
    db[i] = 10 * Math.log10(energyBelow(f * halfBand) - energyBelow(f / halfBand) + 1e-20)
  }
  return { hz, db }
}

/** Deepest valley inside [lo, hi] measured against the humps within [sideLo, sideHi]. */
function findValley(curve: Curve, lo: number, hi: number, sideLo: number, sideHi: number): number | null {
  const { hz, db } = curve
  const n = hz.length
  let bestDepth = 0
  let bestAt = -1
  for (let i = 1; i < n - 1; i++) {
    if (hz[i] < lo || hz[i] > hi) continue
    if (db[i] > db[i - 1] || db[i] > db[i + 1]) continue
    let left = -Infinity
    for (let j = i; j >= 0 && hz[j] >= sideLo; j--) if (db[j] > left) left = db[j]
    let right = -Infinity
    for (let j = i; j < n && hz[j] <= sideHi; j++) if (db[j] > right) right = db[j]
    const depth = Math.min(left, right) - db[i]
    if (depth > bestDepth) {
      bestDepth = depth
      bestAt = i
    }
  }
  if (bestAt < 0 || bestDepth < MIN_VALLEY_DEPTH_DB) return null
  // A flat-bottomed valley has many near-equal minima; use the middle of its floor.
  const floorDb = db[bestAt] + 1
  let first = bestAt
  while (first > 0 && hz[first - 1] >= lo && db[first - 1] <= floorDb) first--
  let last = bestAt
  while (last < n - 1 && hz[last + 1] <= hi && db[last + 1] <= floorDb) last++
  return Math.sqrt(hz[first] * hz[last])
}

export function calibrateBands(mono: Float32Array, sampleRate: number): BandCalibration {
  const power = averageSpectrum(mono, FFT_SIZE)
  const curve = thirdOctaveCurve(power, sampleRate, FFT_SIZE)

  // Search a little beyond the allowed range, then clamp: a valley just outside is still the best guide.
  const lowValley = findValley(curve, 90, 500, 40, 1200)
  const highValley = findValley(curve, 1400, 8000, 500, 15000)
  const lowMidHz = Math.round(clamp(lowValley ?? DEFAULT_CROSSOVER.lowMidHz, LOW_MID_RANGE[0], LOW_MID_RANGE[1]))
  const nyquistGuard = sampleRate * 0.4
  const midHighHz = Math.round(
    Math.min(nyquistGuard, clamp(highValley ?? DEFAULT_CROSSOVER.midHighHz, MID_HIGH_RANGE[0], MID_HIGH_RANGE[1])),
  )

  const binHz = sampleRate / FFT_SIZE
  let low = 0
  let mid = 0
  let high = 0
  for (let k = 1; k < power.length; k++) {
    const f = k * binHz
    if (f < lowMidHz) low += power[k]
    else if (f < midHighHz) mid += power[k]
    else high += power[k]
  }
  const total = low + mid + high
  const energyShare =
    total > 0 ? { low: low / total, mid: mid / total, high: high / total } : { low: 1 / 3, mid: 1 / 3, high: 1 / 3 }
  return { lowMidHz, midHighHz, energyShare }
}
