/**
 * Low-frequency pattern similarity and band-energy helpers (README 9i).
 *
 * Two records whose low-band patterns line up over a bar can have their bass
 * swapped there without the groove audibly changing shape.
 */
import { BANDS, PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type { Band, RecordAnalysis } from '@shared/types'
import { clamp01 } from './format'

/** Pearson correlation of two equally long sequences, with anti-correlation and flat input reported as 0. */
export function normalisedCorrelation(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length)
  if (n < 2) return 0
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < n; i++) {
    meanA += a[i]
    meanB += b[i]
  }
  meanA /= n
  meanB /= n
  let cov = 0
  let varA = 0
  let varB = 0
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA
    const db = b[i] - meanB
    cov += da * db
    varA += da * da
    varB += db * db
  }
  // A flat envelope has no pattern to match, so it cannot be "similar" to anything.
  if (varA <= 1e-12 || varB <= 1e-12) return 0
  const r = cov / Math.sqrt(varA * varB)
  return Number.isFinite(r) ? clamp01(r) : 0
}

export interface PatternWindow {
  outgoing: Pick<RecordAnalysis, 'lowPattern'> | undefined
  /** Outgoing record beat aligned to the start of the window. */
  outgoingBeat: number
  incoming: Pick<RecordAnalysis, 'lowPattern'> | undefined
  /** Incoming record beat aligned to the start of the window. */
  incomingBeat: number
  windowBeats: number
  beatsPerBar: number
}

/** A bar needs at least this many steps present in both patterns to be compared at all. */
const MIN_STEPS = PATTERN_STEPS_PER_BEAT

/**
 * One similarity value (0..1) per bar of the window, bars counted from the
 * window start. Where either pattern runs out, only the steps both records
 * still have are compared; a bar with too little left scores 0.
 */
export function barSimilarity(window: PatternWindow): number[] {
  const beatsPerBar = Math.max(1, Math.floor(window.beatsPerBar))
  const windowBeats = Number.isFinite(window.windowBeats) ? Math.max(0, window.windowBeats) : 0
  const barCount = Math.ceil(windowBeats / beatsPerBar - 1e-9)
  const out = window.outgoing?.lowPattern
  const inc = window.incoming?.lowPattern
  const result: number[] = []
  const outOffset = Math.round(window.outgoingBeat * PATTERN_STEPS_PER_BEAT)
  const incOffset = Math.round(window.incomingBeat * PATTERN_STEPS_PER_BEAT)
  const totalSteps = Math.round(windowBeats * PATTERN_STEPS_PER_BEAT)
  const stepsPerBar = beatsPerBar * PATTERN_STEPS_PER_BEAT
  for (let bar = 0; bar < barCount; bar++) {
    if (!out || !inc) {
      result.push(0)
      continue
    }
    const a: number[] = []
    const b: number[] = []
    const from = bar * stepsPerBar
    const to = Math.min(totalSteps, from + stepsPerBar)
    for (let step = from; step < to; step++) {
      const oi = outOffset + step
      const ii = incOffset + step
      if (oi < 0 || ii < 0 || oi >= out.length || ii >= inc.length) continue
      a.push(out[oi])
      b.push(inc[ii])
    }
    result.push(a.length >= MIN_STEPS ? normalisedCorrelation(a, b) : 0)
  }
  return result
}

/** Mean per-beat energy of one band over [fromBeat, toBeat), clamped to the audio; 0 if the range is empty. */
export function meanBandEnergy(
  analysis: Pick<RecordAnalysis, 'beatEnergy'>,
  band: Band,
  fromBeat: number,
  toBeat: number,
): number {
  const values = analysis.beatEnergy[band]
  if (!values) return 0
  const from = Math.max(0, Math.floor(fromBeat))
  const to = Math.min(values.length, Math.ceil(toBeat))
  if (to <= from) return 0
  let sum = 0
  for (let i = from; i < to; i++) sum += values[i]
  return sum / (to - from)
}

export function meanEnergyByBand(
  analysis: Pick<RecordAnalysis, 'beatEnergy'>,
  fromBeat: number,
  toBeat: number,
): Record<Band, number> {
  const result = { low: 0, mid: 0, high: 0 }
  for (const band of BANDS) result[band] = meanBandEnergy(analysis, band, fromBeat, toBeat)
  return result
}
