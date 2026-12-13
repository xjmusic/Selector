/**
 * Beat-grid arithmetic (README 8a, 8b).
 *
 * A record is a constant-tempo grid: seconds(beat) = firstBeatSec + beat * 60 / bpm.
 */
import type { BeatGrid, Meter } from '@shared/types'

// The fingerprint lives in shared so main (which stamps `record.analysisKey`) and core (which checks it) cannot drift apart.
export { analysisKeyFor, gridKey } from '@shared/grid'

/** Tempo range a human can plausibly set; outside it the grid is treated as a mistake. */
export const MIN_BPM = 40
export const MAX_BPM = 250

/** Bars in the phrase unit dance music is built from. */
export const BARS_PER_PHRASE = 4

/** Absorbs float error so a duration landing exactly on a beat counts that beat boundary. */
const BEAT_EPSILON = 1e-6

export function beatToSec(grid: BeatGrid, beat: number): number {
  return grid.firstBeatSec + (beat * 60) / grid.bpm
}

export function secToBeat(grid: BeatGrid, sec: number): number {
  return ((sec - grid.firstBeatSec) * grid.bpm) / 60
}

/** Seconds one beat lasts at the record's own tempo. */
export function beatDurationSec(grid: BeatGrid): number {
  return 60 / grid.bpm
}

/** Number of whole grid beats that fit between beat 0 and the end of the audio. */
export function beatCountFor(grid: BeatGrid, durationSec: number): number {
  if (!isUsableGrid(grid) || !Number.isFinite(durationSec)) return 0
  return Math.max(0, Math.floor(secToBeat(grid, durationSec) + BEAT_EPSILON))
}

export function isUsableGrid(grid: BeatGrid | undefined): grid is BeatGrid {
  return (
    grid !== undefined &&
    Number.isFinite(grid.bpm) &&
    grid.bpm >= MIN_BPM &&
    grid.bpm <= MAX_BPM &&
    Number.isFinite(grid.firstBeatSec)
  )
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n
}

export function isBarStart(meter: Meter, beat: number): boolean {
  return mod(beat - meter.downbeatOffset, meter.beatsPerBar) === 0
}

/** Length of [fromBeat, toBeat) in bars; fractional when the span is not a whole number of bars. */
export function barsBetween(meter: Meter, fromBeat: number, toBeat: number): number {
  return (toBeat - fromBeat) / meter.beatsPerBar
}

/** 1-based bar number containing `beat` (beats before the first downbeat are bar 0, the pickup). */
export function barNumberOf(meter: Meter, beat: number): number {
  return Math.floor((beat - meter.downbeatOffset) / meter.beatsPerBar) + 1
}

/** First bar start at or after `beat`. */
export function nextBarStart(meter: Meter, beat: number): number {
  return beat + mod(meter.downbeatOffset - beat, meter.beatsPerBar)
}

/** Last bar start at or before `beat`. */
export function prevBarStart(meter: Meter, beat: number): number {
  return beat - mod(beat - meter.downbeatOffset, meter.beatsPerBar)
}

export function isWholePhrases(meter: Meter, beats: number): boolean {
  return beats > 0 && beats % (meter.beatsPerBar * BARS_PER_PHRASE) === 0
}
