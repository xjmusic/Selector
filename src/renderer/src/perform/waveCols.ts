/**
 * Placing a record's stored waveform on the master beat grid. The overview is
 * indexed in seconds of the original audio; the record's own beat grid turns
 * that into record beats, and the play's anchor into master beats (README 9a,
 * 9f), so a waveform column lands exactly where the stretched audio sounds.
 */
import type { BeatGrid, Play } from '@shared/types'

export interface ColumnMapping {
  /** Waveform columns per master beat. */
  colsPerBeat: number
  colOfBeat(masterBeat: number): number
  beatOfCol(column: number): number
}

export function columnMapping(play: Pick<Play, 'anchorMasterBeat' | 'prime'>, grid: BeatGrid, pointsPerSecond: number): ColumnMapping {
  const colsPerBeat = (60 / grid.bpm) * pointsPerSecond
  // Column of master beat 0: the record beat that sounds there, in seconds of the file, in columns.
  const origin = (grid.firstBeatSec + ((play.prime.preprimeBreakBeat - play.anchorMasterBeat) * 60) / grid.bpm) * pointsPerSecond
  return {
    colsPerBeat,
    colOfBeat: (masterBeat) => origin + masterBeat * colsPerBeat,
    beatOfCol: (column) => (column - origin) / colsPerBeat,
  }
}

/**
 * Columns merged per drawn point. A power of two, and the buckets are aligned
 * to the waveform rather than to the screen, so the picture does not shimmer
 * as the timeline scrolls underneath the pixel grid.
 */
export function bucketSize(columnsPerPx: number): number {
  if (!(columnsPerPx > 1)) return 1
  return 2 ** Math.floor(Math.log2(columnsPerPx))
}

/** Peak of `data[from, to)`, 0..255; indices outside the array count as silence. */
export function peakOf(data: Uint8Array, from: number, to: number): number {
  const a = Math.max(0, from)
  const b = Math.min(data.length, to)
  let peak = 0
  for (let i = a; i < b; i++) if (data[i] > peak) peak = data[i]
  return peak
}

export interface BucketRange {
  bucket: number
  /** Index (in buckets) of the first and one-past-last bucket to draw. */
  first: number
  end: number
}

/** The waveform-aligned buckets covering master beats [fromBeat, toBeat]. */
export function bucketRange(mapping: ColumnMapping, fromBeat: number, toBeat: number, pxPerBeat: number, columnCount: number): BucketRange {
  const bucket = bucketSize(mapping.colsPerBeat / pxPerBeat)
  const first = Math.max(0, Math.floor(mapping.colOfBeat(fromBeat) / bucket))
  const end = Math.min(Math.ceil(columnCount / bucket), Math.ceil(mapping.colOfBeat(toBeat) / bucket) + 1)
  return { bucket, first, end: Math.max(first, end) }
}
