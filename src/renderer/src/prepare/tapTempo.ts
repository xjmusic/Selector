/**
 * Tap tempo: the human taps along and the tempo is the slope of a straight
 * line fitted through the tap times. A fit over all taps is steadier than the
 * mean of the last few intervals, because one early or late tap barely moves it.
 */
import { MAX_BPM, MIN_BPM } from '@core/grid'

/** A pause this long means the human started over. */
export const TAP_RESET_MS = 2000
export const TAP_MIN_COUNT = 4
const TAP_KEEP = 32

export interface TapState {
  /** Tap times in milliseconds, oldest first. */
  times: number[]
}

export const EMPTY_TAPS: TapState = { times: [] }

export function tap(state: TapState, timeMs: number): TapState {
  const last = state.times[state.times.length - 1]
  if (last !== undefined && (timeMs - last > TAP_RESET_MS || timeMs <= last)) return { times: [timeMs] }
  return { times: [...state.times, timeMs].slice(-TAP_KEEP) }
}

/** The tapped tempo to one decimal (a hand is no more precise than that), or null until there are enough taps. */
export function tapBpm(state: TapState): number | null {
  const n = state.times.length
  if (n < TAP_MIN_COUNT) return null
  const meanIndex = (n - 1) / 2
  const meanTime = state.times.reduce((sum, t) => sum + t, 0) / n
  let numerator = 0
  let denominator = 0
  for (let i = 0; i < n; i++) {
    numerator += (i - meanIndex) * (state.times[i] - meanTime)
    denominator += (i - meanIndex) * (i - meanIndex)
  }
  const intervalMs = numerator / denominator
  if (!(intervalMs > 0)) return null
  const bpm = 60000 / intervalMs
  if (bpm < MIN_BPM || bpm > MAX_BPM) return null
  return Math.round(bpm * 10) / 10
}
