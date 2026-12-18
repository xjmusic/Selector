/**
 * A DJ's own cue points as hints for the suggested Drops and Breaks.
 *
 * A hot cue or a saved loop that a DJ set in Serato marks a place they play the
 * record from: usually the first beat of a section. Each is put on the nearest
 * beat of our grid, because the position is on Serato's timeline, which for
 * MP3 can sit some tens of milliseconds away from ours (measured on Serato's
 * own files: 50 ms between the MP3 and the FLAC of one song). A beat is at
 * least 240 ms long at any tempo the app plays, so the nearest beat is safe.
 */
import type { BeatGrid, MarkerKind, SeratoHints } from '@shared/types'

export interface CueHint {
  /** Record beat (integer) on the grid the hints were made for. */
  beat: number
  name?: string
  /** What the cue's name says it is, when it says so. */
  kind?: MarkerKind
}

const DROP_NAME = /\b(drop|chorus|hook|main|peak)\b/i
const BREAK_NAME = /\b(break|breakdown|bridge|verse|intro|outro|build|buildup|mix ?in|mix ?out)\b/i

/** A Drop or a Break, when the DJ named the cue after one. */
export function kindOfCueName(name: string | undefined): MarkerKind | undefined {
  if (!name) return undefined
  // "Break" wins over "drop" in "break before the drop": the cue sits where the name starts.
  const drop = DROP_NAME.exec(name)
  const brk = BREAK_NAME.exec(name)
  if (drop && brk) return drop.index < brk.index ? 'drop' : 'break'
  return drop ? 'drop' : brk ? 'break' : undefined
}

/** Serato's hot cues and loop starts as beats of `grid`, in order, one per beat (a named one wins a shared beat). */
export function cueHintsOf(serato: SeratoHints | undefined, grid: BeatGrid | undefined): CueHint[] {
  if (!serato || !grid || !(grid.bpm > 0)) return []
  const points = [...serato.cues.map((c) => ({ sec: c.sec, name: c.name })), ...serato.loops.map((l) => ({ sec: l.startSec, name: l.name }))]
  const byBeat = new Map<number, CueHint>()
  for (const point of points) {
    const beat = Math.round(((point.sec - grid.firstBeatSec) * grid.bpm) / 60)
    if (!Number.isFinite(beat) || beat < 0) continue
    const kind = kindOfCueName(point.name)
    const hint: CueHint = { beat, ...(point.name ? { name: point.name } : {}), ...(kind ? { kind } : {}) }
    const there = byBeat.get(beat)
    if (!there || (!there.name && hint.name)) byBeat.set(beat, hint)
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat)
}
