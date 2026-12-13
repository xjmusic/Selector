/**
 * Musical key estimation.
 *
 * Tuned chroma from a long-window FFT (spectral peaks between 55 Hz and
 * 1760 Hz, each octave and each frame level-normalised so a loud bass line or a
 * loud drop cannot drown the harmony), correlated against key profiles.
 */
import type { KeyEstimate } from '@shared/types'
import { Spectrum } from './fft'
import { lr4Lowpass } from './filters'
import { clamp } from './util'

/**
 * Key profiles tuned on electronic dance music by Ibrahim Sha'ath for
 * KeyFinder (a revision of the Krumhansl-Kessler probe-tone profiles).
 * Index 0 = tonic.
 */
export const MAJOR_PROFILE: readonly number[] = [6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4]
export const MINOR_PROFILE: readonly number[] = [6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2]

export const PITCH_CLASS_NAMES: readonly string[] = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

/**
 * Camelot wheel code. Minor keys are "A", major keys "B"; a step of a fifth is
 * +1 on the wheel, and a major key shares its number with its relative minor
 * (8B = C major, 8A = A minor).
 */
export function camelotOf(tonic: number, mode: 'major' | 'minor'): string {
  const pc = ((Math.round(tonic) % 12) + 12) % 12
  const majorTonic = mode === 'major' ? pc : (pc + 3) % 12
  const number = ((majorTonic * 7 + 7) % 12) + 1
  return `${number}${mode === 'major' ? 'B' : 'A'}`
}

export const keyName = (tonic: number, mode: 'major' | 'minor'): string =>
  `${PITCH_CLASS_NAMES[((tonic % 12) + 12) % 12]} ${mode}`

const MIN_HZ = 55
// Exactly five octaves above MIN_HZ: a partial top octave would favour whichever pitch classes it happens to contain.
const MAX_HZ = 1760
const FFT_SIZE = 8192
/** Histogram resolution: tenths of a semitone, so tuning offsets can be measured. */
const BINS_PER_SEMITONE = 10
const OCTAVE_BINS = 12 * BINS_PER_SEMITONE
const OCTAVES = 5
/** The lowest octaves are muddied by kick sweeps, the top one by upper partials. */
const OCTAVE_WEIGHTS = [0.5, 0.8, 1, 1, 0.8]

function pearson(a: readonly number[], b: readonly number[], shift: number): number {
  let ma = 0
  let mb = 0
  for (let i = 0; i < 12; i++) {
    ma += a[i]
    mb += b[i]
  }
  ma /= 12
  mb /= 12
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < 12; i++) {
    const x = a[(i + shift) % 12] - ma
    const y = b[i] - mb
    num += x * y
    da += x * x
    db += y * y
  }
  const den = Math.sqrt(da * db)
  return den > 0 ? num / den : 0
}

/** Scores all 24 keys against a chroma vector (index 0 = C). */
export function keyFromChroma(chroma: readonly number[]): Omit<KeyEstimate, 'chroma'> {
  let best = -Infinity
  let second = -Infinity
  let tonic = 0
  let mode: 'major' | 'minor' = 'major'
  for (let t = 0; t < 12; t++) {
    for (const m of ['major', 'minor'] as const) {
      const r = pearson(chroma, m === 'major' ? MAJOR_PROFILE : MINOR_PROFILE, t)
      if (r > best) {
        second = best
        best = r
        tonic = t
        mode = m
      } else if (r > second) {
        second = r
      }
    }
  }
  // Confident only if the fit is good AND clearly better than the runner-up.
  const confidence = clamp(best, 0, 1) * clamp((best - second) / 0.2, 0, 1)
  return { tonic, mode, camelot: camelotOf(tonic, mode), confidence: Math.round(confidence * 1000) / 1000 }
}

/** Tuned, whitened 12-bin chroma of a signal (sums to 1; all zeros become uniform). */
export function computeChroma(mono: Float32Array, sampleRate: number): number[] {
  // Only content below 2 kHz is used, so analyse a decimated copy: long windows get cheap.
  const factor = Math.max(1, Math.floor(sampleRate / 5000))
  const filtered = factor > 1 ? lr4Lowpass(mono, sampleRate, Math.min(MAX_HZ * 1.1, sampleRate * 0.45)) : mono
  const length = Math.floor(filtered.length / factor)
  const signal = new Float32Array(length)
  for (let i = 0, p = 0; i < length; i++, p += factor) signal[i] = filtered[p]
  const rate = sampleRate / factor

  const spectrum = new Spectrum(FFT_SIZE)
  const hop = FFT_SIZE / 2
  const frames = Math.max(1, Math.ceil((length - FFT_SIZE) / hop) + 1)
  const mag = new Float32Array(spectrum.bins)
  const kLo = Math.max(2, Math.ceil((MIN_HZ * FFT_SIZE) / rate))
  const kHi = Math.min(spectrum.bins - 2, Math.floor((Math.min(MAX_HZ, rate * 0.45) * FFT_SIZE) / rate))

  const perFrame = new Float32Array(frames * OCTAVES * OCTAVE_BINS)
  const frameLevel = new Float64Array(frames)
  let maxLevel = 0
  for (let f = 0; f < frames; f++) {
    spectrum.magnitude(signal, f * hop, mag)
    let top = 0
    for (let k = kLo; k <= kHi; k++) if (mag[k] > top) top = mag[k]
    if (top <= 0) continue
    const floor = top * 0.01
    const base = f * OCTAVES * OCTAVE_BINS
    let level = 0
    for (let k = kLo; k <= kHi; k++) {
      const m = mag[k]
      if (m < floor || m <= mag[k - 1] || m < mag[k + 1]) continue
      // Parabolic interpolation on log magnitude locates the partial between bins.
      const a = Math.log(mag[k - 1] + 1e-12)
      const b = Math.log(m)
      const c = Math.log(mag[k + 1] + 1e-12)
      const denom = a - 2 * b + c
      const delta = denom < 0 ? clamp((0.5 * (a - c)) / denom, -0.5, 0.5) : 0
      const hz = ((k + delta) * rate) / FFT_SIZE
      const pitch = 69 + 12 * Math.log2(hz / 440)
      const octave = Math.floor(Math.log2(hz / MIN_HZ))
      if (octave < 0 || octave >= OCTAVES) continue
      const pc = ((pitch % 12) + 12) % 12
      const bin = Math.round(pc * BINS_PER_SEMITONE) % OCTAVE_BINS
      // Square-root compression: a weak chord tone still registers next to a loud one.
      const w = Math.sqrt(m)
      perFrame[base + octave * OCTAVE_BINS + bin] += w
      level += w
    }
    frameLevel[f] = level
    if (level > maxLevel) maxLevel = level
  }

  // Whitening over time: quiet (but not silent) passages count nearly as much as loud ones.
  const byOctave = new Float64Array(OCTAVES * OCTAVE_BINS)
  const levelFloor = maxLevel * 0.1
  for (let f = 0; f < frames; f++) {
    if (frameLevel[f] <= 0) continue
    const g = 1 / (frameLevel[f] + levelFloor)
    const base = f * OCTAVES * OCTAVE_BINS
    for (let i = 0; i < OCTAVES * OCTAVE_BINS; i++) byOctave[i] += perFrame[base + i] * g
  }
  // Whitening over frequency: each octave contributes by its weight, not its loudness.
  const histogram = new Float64Array(OCTAVE_BINS)
  for (let o = 0; o < OCTAVES; o++) {
    let sum = 0
    for (let i = 0; i < OCTAVE_BINS; i++) sum += byOctave[o * OCTAVE_BINS + i]
    if (sum <= 0) continue
    const g = OCTAVE_WEIGHTS[o] / sum
    for (let i = 0; i < OCTAVE_BINS; i++) histogram[i] += byOctave[o * OCTAVE_BINS + i] * g
  }

  // Tuning: the circular mean of every partial's offset from the nearest semitone.
  let sx = 0
  let sy = 0
  for (let i = 0; i < OCTAVE_BINS; i++) {
    const a = (2 * Math.PI * i) / BINS_PER_SEMITONE
    sx += histogram[i] * Math.cos(a)
    sy += histogram[i] * Math.sin(a)
  }
  const tuning = (Math.atan2(sy, sx) / (2 * Math.PI)) * BINS_PER_SEMITONE

  const chroma = new Array<number>(12).fill(0)
  let total = 0
  for (let i = 0; i < OCTAVE_BINS; i++) {
    if (histogram[i] <= 0) continue
    const pos = (i - tuning) / BINS_PER_SEMITONE
    const nearest = Math.round(pos)
    const dist = Math.abs(pos - nearest)
    // Raised-cosine weight: partials halfway between two semitones belong to neither.
    const w = Math.cos(Math.PI * dist) ** 2
    chroma[((nearest % 12) + 12) % 12] += histogram[i] * w
    total += histogram[i] * w
  }
  if (total <= 0) return chroma.map(() => 1 / 12)
  return chroma.map((v) => v / total)
}

export function estimateKey(mono: Float32Array, sampleRate: number): KeyEstimate {
  const chroma = computeChroma(mono, sampleRate)
  return { ...keyFromChroma(chroma), chroma }
}
