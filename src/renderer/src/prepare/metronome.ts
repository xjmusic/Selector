/** Which grid beats fall in a stretch of the record: what the audible grid check clicks on (README 8a). */
import { beatToSec, isBarStart, secToBeat } from '@core/grid'
import type { BeatGrid, Meter } from '@shared/types'

export interface Click {
  beat: number
  /** Position in the record, seconds. */
  sec: number
  /** First beat of a bar: clicked higher and louder so the meter can be heard too (README 8b). */
  accent: boolean
}

/** Float error must not make a beat sitting exactly on a window edge click twice or not at all. */
const EDGE = 1e-9

/** Clicks for beats with fromSec <= time < toSec. Beats before beat 0 or at/after `beatCount` (when known) are silent. */
export function clicksBetween(grid: BeatGrid, meter: Meter, fromSec: number, toSec: number, beatCount = 0): Click[] {
  if (!(grid.bpm > 0) || !(toSec > fromSec)) return []
  const first = Math.max(0, Math.ceil(secToBeat(grid, fromSec) - EDGE))
  const clicks: Click[] = []
  for (let beat = first; ; beat++) {
    if (beatCount > 0 && beat >= beatCount) break
    const sec = beatToSec(grid, beat)
    if (sec >= toSec - EDGE) break
    clicks.push({ beat, sec, accent: isBarStart(meter, beat) })
  }
  return clicks
}
