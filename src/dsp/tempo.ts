/**
 * Tempo and beat-grid detection for constant-tempo (electronic) music.
 *
 * 1. Onset-strength envelope: log-magnitude spectral flux, low band weighted up
 *    so four-on-the-floor kicks dominate.
 * 2. Coarse tempo: autocorrelation comb over 70..180 BPM with a dance-music
 *    octave prior.
 * 3. Precise tempo: onset peaks from the whole track are folded onto one beat
 *    period; the BPM that makes the fold sharpest is the one whose grid does
 *    not drift, even over many minutes. Round tempos are preferred when they
 *    score as well, because that is how this music is produced.
 * 4. Phase: coarse from the fold, then refined on the time-domain energy rise
 *    around each beat, so the grid sits on the kick's attack.
 */
import type { GridSuggestion } from '@shared/types'
import { Spectrum, fftInPlace, ifftInPlace } from './fft'
import { clamp, decimate, nextPow2, peak } from './util'

export const MIN_BPM = 70
export const MAX_BPM = 180

const ENV_FFT = 256
const ENV_HOP = 64
const LOW_BAND_HZ = 200
const LOW_BAND_WEIGHT = 2
/** Centre and width (octaves) of the tempo prior. */
const PRIOR_CENTRE_BPM = 135
const PRIOR_SIGMA_OCT = 0.45
const FOLD_BINS = 128
/** A round tempo wins if its alignment score is at least this share of the best score. */
const ROUND_TEMPO_MARGIN = 0.98
const HARMONICS = 6
const harmonicRe = new Float64Array(HARMONICS)
const harmonicIm = new Float64Array(HARMONICS)

export interface OnsetEnvelope {
  /** Onset strength per frame, >= 0. */
  envelope: Float32Array
  /** Frames per second. */
  frameRate: number
  /** Time in seconds of frame 0 (frame i is at timeOffsetSec + i / frameRate). */
  timeOffsetSec: number
  /** The decimated signal the envelope was computed from, kept for phase refinement. */
  decimated: Float32Array
  decimatedRate: number
}

/** Spectral-flux onset envelope at ~170 frames per second. */
export function onsetEnvelope(mono: Float32Array, sampleRate: number): OnsetEnvelope {
  const factor = Math.max(1, Math.round(sampleRate / 11025))
  const decimated = decimate(mono, factor)
  const rate = sampleRate / factor
  const frames = decimated.length >= ENV_FFT ? Math.floor((decimated.length - ENV_FFT) / ENV_HOP) + 1 : 0
  const envelope = new Float32Array(frames)
  const result: OnsetEnvelope = {
    envelope,
    frameRate: rate / ENV_HOP,
    // Flux at frame i reacts when an onset enters the tail of the Hann window;
    // the exact latency is irrelevant because phase is refined in the time domain.
    timeOffsetSec: (ENV_FFT * 0.75) / rate,
    decimated,
    decimatedRate: rate,
  }
  if (frames < 2) return result

  const spectrum = new Spectrum(ENV_FFT)
  const bins = spectrum.bins
  const mag = new Float32Array(bins)
  let prev = new Float32Array(bins)
  let cur = new Float32Array(bins)
  const lowTop = Math.max(2, Math.floor((LOW_BAND_HZ * ENV_FFT) / rate))
  const lowCount = lowTop
  const restCount = bins - 1 - lowTop
  // Scale so the log compression behaves the same regardless of the record's level.
  const pk = peak(decimated)
  const compress = pk > 0 ? 400 / (pk * ENV_FFT) : 0

  for (let f = 0; f < frames; f++) {
    spectrum.magnitude(decimated, f * ENV_HOP, mag)
    let low = 0
    let rest = 0
    for (let k = 1; k < bins; k++) {
      const v = Math.log1p(mag[k] * compress)
      cur[k] = v
      const d = v - prev[k]
      if (d > 0) {
        if (k <= lowTop) low += d
        else rest += d
      }
    }
    if (f > 0) envelope[f] = (LOW_BAND_WEIGHT * low) / lowCount + rest / restCount
    const t = prev
    prev = cur
    cur = t
  }
  return result
}

/** Subtracts a moving average and half-wave rectifies, leaving just the onset spikes. */
function detrend(env: Float32Array, halfWindow: number): Float32Array {
  const n = env.length
  const out = new Float32Array(n)
  let sum = 0
  let lo = 0
  let hi = 0
  for (let i = 0; i < n; i++) {
    const wantHi = Math.min(n, i + halfWindow + 1)
    const wantLo = Math.max(0, i - halfWindow)
    while (hi < wantHi) sum += env[hi++]
    while (lo < wantLo) sum -= env[lo++]
    const v = env[i] - sum / (hi - lo)
    out[i] = v > 0 ? v : 0
  }
  return out
}

function autocorrelation(x: Float32Array, maxLag: number): Float64Array {
  const size = nextPow2(x.length + maxLag + 1)
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  re.set(x)
  fftInPlace(re, im)
  for (let i = 0; i < size; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i]
    im[i] = 0
  }
  ifftInPlace(re, im)
  const out = new Float64Array(maxLag + 1)
  const r0 = re[0] > 0 ? re[0] : 1
  for (let i = 0; i <= maxLag; i++) out[i] = re[i] / r0
  return out
}

const tempoPrior = (bpm: number): number => {
  const z = Math.log2(bpm / PRIOR_CENTRE_BPM) / PRIOR_SIGMA_OCT
  return Math.exp(-0.5 * z * z)
}

/** Coarse tempo from an autocorrelation comb at 1..4 beat lags, times the octave prior. */
function coarseTempo(detrended: Float32Array, frameRate: number): number {
  const maxLag = Math.min(detrended.length - 1, Math.ceil((4 * 60 * frameRate) / MIN_BPM) + 2)
  if (maxLag < 8) return 0
  const acf = autocorrelation(detrended, maxLag)
  const at = (lag: number): number => {
    const i = Math.floor(lag)
    if (i + 1 > maxLag) return 0
    const frac = lag - i
    return acf[i] + (acf[i + 1] - acf[i]) * frac
  }
  let best = 0
  let bestScore = -Infinity
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
    const period = (60 * frameRate) / bpm
    const comb = (at(period) + at(2 * period) + at(3 * period) + at(4 * period)) / 4
    const score = comb * tempoPrior(bpm)
    if (score > bestScore) {
      bestScore = score
      best = bpm
    }
  }
  return best
}

interface Peaks {
  times: Float64Array
  weights: Float64Array
  totalWeight: number
}

/** Local maxima of the detrended envelope, with parabolic sub-frame timing. */
function pickPeaks(detrended: Float32Array, frameRate: number, timeOffsetSec: number): Peaks {
  const times: number[] = []
  const weights: number[] = []
  let total = 0
  for (let i = 1; i < detrended.length - 1; i++) {
    const v = detrended[i]
    if (v <= 0 || v < detrended[i - 1] || v <= detrended[i + 1]) continue
    const a = detrended[i - 1]
    const b = detrended[i + 1]
    const denom = a - 2 * v + b
    const shift = denom < 0 ? clamp((0.5 * (a - b)) / denom, -0.5, 0.5) : 0
    // sqrt keeps a handful of huge hits from outvoting the steady pulse.
    const w = Math.sqrt(v)
    times.push(timeOffsetSec + (i + shift) / frameRate)
    weights.push(w)
    total += w
  }
  return { times: Float64Array.from(times), weights: Float64Array.from(weights), totalWeight: total }
}

/**
 * Folds the onset peaks onto one beat period. Returns a sharpness score, the
 * most popular phase (0..1 of a beat) and the share of onset weight within
 * +-2.5 fold bins of it.
 */
function foldScore(
  peaks: Peaks,
  bpm: number,
  hist: Float64Array,
  wantPhase: boolean,
): { score: number; phase: number; share: number } {
  const { times, weights, totalWeight } = peaks
  const beatsPerSec = bpm / 60
  hist.fill(0)
  for (let i = 0; i < times.length; i++) {
    const b = times[i] * beatsPerSec
    hist[((b - Math.floor(b)) * FOLD_BINS) | 0] += weights[i]
  }
  let best = -1
  let bestBin = 0
  for (let i = 0; i < FOLD_BINS; i++) {
    const s = hist[(i + FOLD_BINS - 1) % FOLD_BINS] + 2 * hist[i] + hist[(i + 1) % FOLD_BINS]
    if (s > best) {
      best = s
      bestBin = i
    }
  }
  const score = totalWeight > 0 ? best / (4 * totalWeight) : 0
  if (!wantPhase) return { score, phase: 0, share: 0 }
  // Centroid of the winning neighbourhood gives sub-bin phase.
  let num = 0
  let den = 0
  for (let d = -2; d <= 2; d++) {
    const w = hist[(bestBin + d + FOLD_BINS) % FOLD_BINS]
    num += w * d
    den += w
  }
  const centre = bestBin + 0.5 + (den > 0 ? num / den : 0)
  const phase = (((centre / FOLD_BINS) % 1) + 1) % 1
  return { score, phase, share: totalWeight > 0 ? den / totalWeight : 0 }
}

/**
 * Smooth alignment score: how strongly the onset peaks form a pulse train at
 * `bpm`, measured as the magnitude of the first few harmonics of the beat
 * frequency. Unlike the histogram fold it has no bin-edge jitter, so it can
 * rank two tempos a few thousandths of a BPM apart.
 */
function harmonicScore(peaks: Peaks, bpm: number): number {
  const { times, weights, totalWeight } = peaks
  if (totalWeight <= 0) return 0
  const H = HARMONICS
  const beatsPerSec = bpm / 60
  harmonicRe.fill(0)
  harmonicIm.fill(0)
  for (let i = 0; i < times.length; i++) {
    const b = times[i] * beatsPerSec
    const angle = 2 * Math.PI * (b - Math.floor(b))
    const c1 = Math.cos(angle)
    const s1 = Math.sin(angle)
    const w = weights[i]
    let c = c1
    let s = s1
    for (let h = 0; h < H; h++) {
      harmonicRe[h] += w * c
      harmonicIm[h] += w * s
      const nc = c * c1 - s * s1
      s = s * c1 + c * s1
      c = nc
    }
  }
  let sum = 0
  for (let h = 0; h < H; h++) sum += Math.sqrt(harmonicRe[h] * harmonicRe[h] + harmonicIm[h] * harmonicIm[h])
  return sum / (H * totalWeight)
}

/** Finds the BPM near `coarse` whose grid stays aligned with onsets across the whole track. */
function refineTempo(peaks: Peaks, coarse: number): number {
  const hist = new Float64Array(FOLD_BINS)
  const n = peaks.times.length
  const span = n > 1 ? Math.max(1, peaks.times[n - 1] - peaks.times[0]) : 1
  // A BPM error of `step` shifts the last beat by under half a fold bin, so the
  // (narrow) true peak cannot fall between two candidates.
  const binSec = 60 / coarse / FOLD_BINS
  const step = (0.4 * binSec * coarse) / span
  const lo = Math.max(MIN_BPM * 0.98, coarse * 0.985)
  const hi = Math.min(MAX_BPM * 1.02, coarse * 1.015)
  let rough = coarse
  let roughScore = -1
  for (let bpm = lo; bpm <= hi; bpm += step) {
    const s = foldScore(peaks, bpm, hist, false).score
    if (s > roughScore) {
      roughScore = s
      rough = bpm
    }
  }

  // Polish with the jitter-free score, then interpolate its peak.
  const POINTS = 49
  const fine = (12 * step) / (POINTS - 1)
  const scores = new Float64Array(POINTS)
  let bestAt = 0
  for (let i = 0; i < POINTS; i++) {
    scores[i] = harmonicScore(peaks, rough - 6 * step + i * fine)
    if (scores[i] > scores[bestAt]) bestAt = i
  }
  let best = rough - 6 * step + bestAt * fine
  const bestScore = scores[bestAt]
  if (bestAt > 0 && bestAt < POINTS - 1) {
    const a = scores[bestAt - 1]
    const c = scores[bestAt + 1]
    const denom = a - 2 * bestScore + c
    if (denom < 0) best += clamp((0.5 * (a - c)) / denom, -0.5, 0.5) * fine
  }

  // Prefer a whole, then a half BPM if it explains the onsets practically as well.
  for (const candidate of [Math.round(best), Math.round(best * 2) / 2]) {
    if (Math.abs(candidate - best) > 0.3) continue
    if (harmonicScore(peaks, candidate) >= bestScore * ROUND_TEMPO_MARGIN) return candidate
  }
  return Math.round(best * 1000) / 1000
}

/**
 * Averages the signal's energy around every beat and returns how far (seconds)
 * the start of the attack sits from the coarse beat position, or null when the
 * beats have no clear attack. The grid belongs on the start of the kick, which
 * the smeared spectral-flux envelope can only place to within a few ms.
 */
function attackOffset(signal: Float32Array, rate: number, bpm: number, coarseFirstBeatSec: number): number | null {
  const half = Math.round(0.03 * rate)
  const width = 2 * half + 1
  const profile = new Float64Array(width)
  const period = (60 / bpm) * rate
  let beats = 0
  for (let k = 0; ; k++) {
    const centre = Math.round(coarseFirstBeatSec * rate + k * period)
    if (centre + half >= signal.length) break
    if (centre - half < 0) continue
    for (let j = 0; j < width; j++) {
      const v = signal[centre - half + j]
      profile[j] += v * v
    }
    beats++
  }
  if (beats < 4) return null

  // Light smoothing only: anything longer than ~0.5 ms would move the crossing.
  const smooth = Math.max(1, Math.round(0.0005 * rate))
  const env = new Float64Array(width)
  let acc = 0
  for (let j = 0; j < width; j++) {
    acc += profile[j]
    if (j >= smooth) acc -= profile[j - smooth]
    env[j] = acc / Math.min(j + 1, smooth)
  }
  // The first third of the window lies before the beat even if the coarse phase is a little off.
  const lead = Math.floor(width / 3)
  let base = 0
  for (let j = 0; j < lead; j++) base += env[j]
  base /= lead
  let top = 0
  for (let j = lead; j < width; j++) if (env[j] > top) top = env[j]
  if (top <= 0 || base > 0.5 * top) return null
  const threshold = base + 0.1 * (top - base)
  for (let j = lead; j < width; j++) {
    // The trailing average crosses as soon as the first loud sample enters it.
    if (env[j] >= threshold) return (j - half) / rate
  }
  return null
}

const NO_GRID: GridSuggestion = { bpm: 120, firstBeatSec: 0, confidence: 0 }

/** Detects the constant-tempo beat grid of a record. */
export function detectGrid(mono: Float32Array, sampleRate: number): GridSuggestion {
  const onset = onsetEnvelope(mono, sampleRate)
  if (onset.envelope.length < onset.frameRate * 4) return { ...NO_GRID }

  const detrended = detrend(onset.envelope, Math.round(onset.frameRate * 0.25))
  const coarse = coarseTempo(detrended, onset.frameRate)
  if (coarse <= 0) return { ...NO_GRID }

  const peaks = pickPeaks(detrended, onset.frameRate, onset.timeOffsetSec)
  if (peaks.times.length < 8) return { ...NO_GRID }

  const bpm = refineTempo(peaks, coarse)
  const period = 60 / bpm
  const fold = foldScore(peaks, bpm, new Float64Array(FOLD_BINS), true)

  let firstBeat = fold.phase * period
  const offset = attackOffset(onset.decimated, onset.decimatedRate, bpm, firstBeat)
  if (offset !== null) firstBeat += offset
  firstBeat = ((firstBeat % period) + period) % period
  // A beat a hair before the file start is the beat at 0, not one a full period later.
  if (period - firstBeat < 0.003) firstBeat = 0

  // Share of onset weight on the beat, relative to what a random spread would give.
  const uniform = 5 / FOLD_BINS
  const confidence = clamp((fold.share - uniform) / (0.45 - uniform), 0, 1)

  return {
    bpm,
    firstBeatSec: Math.round(firstBeat * 1e5) / 1e5,
    confidence: Math.round(confidence * 1000) / 1000,
  }
}
