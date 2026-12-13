/**
 * Beat-grid arithmetic for the Prepare workbench (README 8a, 8b): everything
 * the grid tools do to a grid, as pure functions. Conversions between beats
 * and seconds themselves are core's (`beatToSec` / `secToBeat`).
 */
import { MAX_BPM, MIN_BPM, barNumberOf, beatToSec, isBarStart, nextBarStart, prevBarStart, secToBeat } from '@core/grid'
import type { BeatGrid, Meter } from '@shared/types'

/** The BPM field works in hundredths (README 8a asks for a grid that fits "perfectly"; finer steps come from stretching). */
export const BPM_STEP = 0.01
/** Stretching by dragging a beat this close to the anchor would turn pixels into wild tempo swings. */
export const MIN_STRETCH_BEATS = 8

export function clampBpm(bpm: number): number {
  return Math.min(MAX_BPM, Math.max(MIN_BPM, bpm))
}

/** Rounds to the field's precision; float noise like 124.00000000001 must not make two equal grids differ. */
export function roundBpm(bpm: number, step = BPM_STEP): number {
  return Math.round(clampBpm(Math.round(bpm / step) * step) * 1e4) / 1e4
}

export function roundSec(sec: number): number {
  // 0.01 ms: finer than a sample at any rate, coarse enough to survive the grid fingerprint (5 decimals).
  return Math.round(sec * 1e5) / 1e5
}

export function nudgeBpm(grid: BeatGrid, delta: number): BeatGrid {
  return { bpm: roundBpm(grid.bpm + delta), firstBeatSec: grid.firstBeatSec }
}

export function shiftGrid(grid: BeatGrid, deltaSec: number): BeatGrid {
  return { bpm: grid.bpm, firstBeatSec: roundSec(grid.firstBeatSec + deltaSec) }
}

/**
 * Tempo that puts beat `beatIndex` at `sec` while beat 0 stays where it is:
 * the "grab a far beat and pull it onto its kick" gesture. Null when the beat
 * is too close to the anchor or the result is not a plausible tempo.
 */
export function stretchGridTo(grid: BeatGrid, beatIndex: number, sec: number): BeatGrid | null {
  if (!Number.isFinite(beatIndex) || Math.abs(beatIndex) < MIN_STRETCH_BEATS) return null
  const span = sec - grid.firstBeatSec
  if (!(span * beatIndex > 0)) return null
  const bpm = (beatIndex * 60) / span
  if (!Number.isFinite(bpm) || bpm < MIN_BPM || bpm > MAX_BPM) return null
  // Not rounded to 0.01: over a long record a hundredth of a BPM is already tens of milliseconds at the end.
  return { bpm: Math.round(bpm * 1e4) / 1e4, firstBeatSec: grid.firstBeatSec }
}

/** The smallest shift that puts some beat line exactly on `sec`. */
export function alignBeatTo(grid: BeatGrid, sec: number): BeatGrid {
  const nearest = Math.round(secToBeat(grid, sec))
  return shiftGrid(grid, sec - beatToSec(grid, nearest))
}

export function nearestBeat(grid: BeatGrid, sec: number): number {
  return Math.round(secToBeat(grid, sec))
}

export interface SnapOptions {
  /** Snap to bar lines instead of beats. */
  toBar: boolean
  /** Number of whole beats in the audio (0 = unknown): the result stays below it. */
  beatCount: number
}

/** The record beat a label dropped at `sec` lands on (README 8c: labels sit on beats). */
export function snapToBeat(grid: BeatGrid, meter: Meter, sec: number, options: SnapOptions): number {
  const exact = secToBeat(grid, sec)
  let beat: number
  if (options.toBar) {
    const before = prevBarStart(meter, Math.floor(exact))
    const after = nextBarStart(meter, Math.ceil(exact))
    beat = exact - before <= after - exact ? before : after
    // The pickup before the first downbeat has no bar line at or before it.
    if (beat < 0) beat = nextBarStart(meter, 0)
  } else {
    beat = Math.round(exact)
  }
  const last = options.beatCount > 0 ? options.beatCount - 1 : Number.MAX_SAFE_INTEGER
  if (beat > last) beat = options.toBar ? prevBarStart(meter, last) : last
  return Math.max(0, beat)
}

export interface BarBeat {
  /** 1-based bar number (0 = the pickup before the first downbeat). */
  bar: number
  /** 1-based beat within the bar. */
  beat: number
}

export function barBeatOf(meter: Meter, beat: number): BarBeat {
  const whole = Math.floor(beat)
  return { bar: barNumberOf(meter, whole), beat: whole - prevBarStart(meter, whole) + 1 }
}

/** "17.1" — bar 17, first beat. */
export function formatBarBeat(meter: Meter, beat: number): string {
  const position = barBeatOf(meter, beat)
  return `${position.bar}.${position.beat}`
}

/**
 * The playhead readout. Before the first beat of the grid there is no bar to
 * be in: "0.4" there read like a position inside the record, so it says "—".
 */
export function playheadLabel(meter: Meter, beat: number): string {
  return beat < 0 ? '—' : formatBarBeat(meter, beat)
}

/** m:ss.mmm, for positions where a millisecond matters. */
export function formatTime(sec: number): string {
  const sign = sec < 0 ? '-' : ''
  const ms = Math.round(Math.abs(sec) * 1000)
  const minutes = Math.floor(ms / 60000)
  const seconds = Math.floor((ms % 60000) / 1000)
  return `${sign}${minutes}:${seconds.toString().padStart(2, '0')}.${(ms % 1000).toString().padStart(3, '0')}`
}

/** Where to start listening to judge whether the grid still fits at the end of the record. */
export function lastBarsStartBeat(meter: Meter, beatCount: number, bars = 16): number {
  if (beatCount <= 0) return 0
  const lastBar = prevBarStart(meter, beatCount - 1)
  // `bars` whole bars ending at the last bar line that still has audio after it.
  const start = lastBar - (bars - 1) * meter.beatsPerBar
  return Math.max(isBarStart(meter, 0) ? 0 : nextBarStart(meter, 0), start)
}

/** Whether two grids are the same to the precision the grid fingerprint keeps. */
export function sameGrid(a: BeatGrid | undefined, b: BeatGrid | undefined): boolean {
  if (!a || !b) return a === b
  return Math.abs(a.bpm - b.bpm) < 5e-5 && Math.abs(a.firstBeatSec - b.firstBeatSec) < 5e-6
}
