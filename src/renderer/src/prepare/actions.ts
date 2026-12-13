/**
 * The workbench's commands, shared by buttons and keyboard shortcuts. Every
 * command that needs "a beat" takes it from the playhead, which is also the
 * edit cursor: click to place it, or just hit the key while the record plays.
 */
import { barNumberOf, beatToSec, secToBeat } from '@core/grid'
import type { BeatGrid, MarkerId, MarkerKind, Meter } from '@shared/types'
import { toast } from '../state/toasts'
import { alignBeatTo, lastBarsStartBeat, nearestBeat, snapToBeat } from './gridMath'
import { addMarker, deleteMarker, findMarker, markerAtBeat, setDownbeatAt, setFirstBeatAt, setGrid } from './prepEdit'
import { currentPrep, editPrep, selectMarker, usePrepare } from './session'
import { pickPrime, type PickPrimeResult } from './suggestEdit'
import type { Workbench } from './workbench'

export interface Facts {
  grid: BeatGrid | undefined
  meter: Meter
  beatCount: number
  durationSec: number
  /** Beats of the suggested Drops, most likely signature drop first; empty without suggestions. */
  candidateBeats?: readonly number[]
}

export interface Commands {
  addLabel(kind: MarkerKind): void
  /** "This is my favourite part": the Drop the playhead is in (or about to reach) becomes the Prime Drop; see `pickPrime`. */
  markPrime(): void
  /** Makes this Drop the Prime Drop, wherever the playhead is. */
  makePrime(markerId: MarkerId): void
  /** Shows the Preprime Break, the Prime Drop and the Postprime Break together. */
  showPrime(): void
  /** Moves the playhead to the first bar line of the record, or to the bar line at `beat` when given. */
  jumpToFirstBar(beat?: number): void
  deleteSelected(): void
  setDownbeatHere(): void
  setFirstBeatHere(): void
  alignBeatHere(): void
  step(beats: number): void
  jumpToMarker(markerId: MarkerId): void
  jumpToAdjacentMarker(direction: 1 | -1): void
  jumpToLastBars(): void
  jumpTo(sec: number): void
}

const NEED_GRID = 'Set the beat grid first.'

export function createCommands(bench: Workbench, facts: () => Facts): Commands {
  /** Where the human hears the record right now; while paused it is exactly the cursor. */
  const playhead = (): number => bench.audition.audiblePosition()

  const lastBeat = (): number => {
    const { beatCount } = facts()
    return beatCount > 0 ? beatCount - 1 : Number.MAX_SAFE_INTEGER
  }

  /** The stretch a DJ needs to see once the Prime Drop is chosen: the break it comes in on, the drop, the break it leaves on. */
  function showPrime(): void {
    const { grid, meter, durationSec } = facts()
    const prep = currentPrep()
    const prime = findMarker(prep, prep.primeDropMarkerId)
    if (!grid || !prime) return
    const before = [...prep.markers].reverse().find((m) => m.kind === 'break' && m.beat < prime.beat)
    const after = prep.markers.find((m) => m.kind === 'break' && m.beat > prime.beat)
    const bar = meter.beatsPerBar
    const from = beatToSec(grid, (before?.beat ?? prime.beat) - 4 * bar)
    const to = beatToSec(grid, (after?.beat ?? prime.beat + 16 * bar) + 8 * bar)
    bench.showRange(Math.max(0, from), Math.min(durationSec, to))
  }

  function designate(beat: number, selectedMarkerId: MarkerId | null): void {
    const { meter, beatCount, candidateBeats, grid } = facts()
    let result: PickPrimeResult | undefined
    editPrep((prep) => {
      result = pickPrime(prep, beat, { meter, beatCount, selectedMarkerId, candidateBeats })
      return result.prep
    })
    if (!result?.markerId) return void toast.info('Put the playhead inside the record first.')
    selectMarker(result.markerId)
    const marker = findMarker(currentPrep(), result.markerId)
    // Taken from the intro: the playhead goes to the drop, so the next Space plays what was chosen.
    if (result.tookSuggested && marker && grid) bench.seek(beatToSec(grid, marker.beat))
    showPrime()
    if (result.tookSuggested && marker) {
      toast.info(`Prime Drop: the suggested drop at bar ${barNumberOf(meter, marker.beat)}. Not your favourite? Play to the one you like and press P there.`)
    } else if (result.createdDrop && marker) {
      toast.info(
        result.addedBreaks > 0
          ? `Prime Drop set at bar ${barNumberOf(meter, marker.beat)}, with a Break before and after it. Drag them to where the record really changes.`
          : `Prime Drop set at bar ${barNumberOf(meter, marker.beat)}.`,
      )
    } else if (result.addedBreaks > 0) {
      toast.info('A Break was placed on a phrase line so the Prime Drop has one on each side. Drag it to where the record really changes.')
    }
  }

  return {
    addLabel(kind) {
      const { grid, meter, beatCount } = facts()
      if (!grid) return void toast.info(NEED_GRID)
      const beat = snapToBeat(grid, meter, playhead(), { toBar: usePrepare.getState().snapToBar, beatCount })
      let added: MarkerId | undefined
      editPrep((prep) => {
        const result = addMarker(prep, beat, kind)
        added = result.markerId
        return result.prep
      })
      added ??= markerAtBeat(currentPrep(), beat)?.id
      if (added) selectMarker(added)
    },

    markPrime() {
      const { grid } = facts()
      if (!grid) return void toast.info(NEED_GRID)
      designate(secToBeat(grid, playhead()), usePrepare.getState().selectedMarkerId)
    },

    makePrime(markerId) {
      const marker = findMarker(currentPrep(), markerId)
      if (marker?.kind === 'drop') designate(marker.beat, markerId)
    },

    showPrime,

    jumpToFirstBar(beat) {
      const { grid, meter } = facts()
      bench.seek(grid ? beatToSec(grid, beat ?? meter.downbeatOffset) : 0)
    },

    deleteSelected() {
      const id = usePrepare.getState().selectedMarkerId
      if (!id) return
      editPrep((prep) => deleteMarker(prep, id))
      selectMarker(null)
    },

    setDownbeatHere() {
      const { grid } = facts()
      if (!grid) return void toast.info(NEED_GRID)
      const beat = Math.max(0, nearestBeat(grid, playhead()))
      editPrep((prep) => setDownbeatAt(prep, beat))
    },

    setFirstBeatHere() {
      const sec = playhead()
      let refused = false
      editPrep((prep) => {
        const next = setFirstBeatAt(prep, sec)
        refused = next === null
        return next ?? prep
      })
      if (!facts().grid) toast.info(NEED_GRID)
      else if (refused) toast.error('A label sits before that point; the first beat cannot come after a label.')
    },

    alignBeatHere() {
      const { grid } = facts()
      if (!grid) return void toast.info(NEED_GRID)
      const sec = playhead()
      editPrep((prep) => (prep.grid ? setGrid(prep, alignBeatTo(prep.grid, sec)) : prep))
    },

    step(beats) {
      const { grid, durationSec } = facts()
      if (!grid) {
        // Without a grid there are no beats to step by; a second per "beat" still lets the keys move the cursor.
        bench.seek(Math.min(durationSec, Math.max(0, bench.audition.position() + beats)))
        return
      }
      const from = nearestBeat(grid, bench.audition.position())
      const to = Math.min(lastBeat(), Math.max(0, from + beats))
      bench.seek(beatToSec(grid, to))
    },

    jumpToMarker(markerId) {
      const { grid } = facts()
      const marker = findMarker(currentPrep(), markerId)
      if (!marker || !grid) return
      selectMarker(markerId)
      bench.seek(beatToSec(grid, marker.beat))
    },

    jumpToAdjacentMarker(direction) {
      const { grid } = facts()
      if (!grid) return
      const position = bench.audition.position()
      const markers = currentPrep().markers
      // Half a millisecond of slack: sitting exactly on a label must not count as being before or after it.
      const next =
        direction > 0
          ? markers.find((m) => beatToSec(grid, m.beat) > position + 5e-4)
          : [...markers].reverse().find((m) => beatToSec(grid, m.beat) < position - 5e-4)
      if (!next) return
      selectMarker(next.id)
      bench.seek(beatToSec(grid, next.beat))
    },

    jumpToLastBars() {
      const { grid, meter, beatCount, durationSec } = facts()
      if (!grid || beatCount <= 0) return void toast.info(NEED_GRID)
      const from = beatToSec(grid, lastBarsStartBeat(meter, beatCount, 16))
      bench.showRange(from, durationSec)
      bench.audition.seek(from)
    },

    jumpTo(sec) {
      bench.seek(sec)
    },
  }
}
