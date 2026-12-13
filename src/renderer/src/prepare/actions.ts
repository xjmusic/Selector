/**
 * The workbench's commands, shared by buttons and keyboard shortcuts. Every
 * command that needs "a beat" takes it from the playhead, which is also the
 * edit cursor: click to place it, or just hit the key while the record plays.
 */
import { beatToSec } from '@core/grid'
import type { BeatGrid, MarkerId, MarkerKind, Meter } from '@shared/types'
import { toast } from '../state/toasts'
import { alignBeatTo, lastBarsStartBeat, nearestBeat, snapToBeat } from './gridMath'
import { addMarker, deleteMarker, findMarker, markerAtBeat, setDownbeatAt, setFirstBeatAt, setGrid, setPrimeDrop } from './prepEdit'
import { currentPrep, editPrep, selectMarker, usePrepare } from './session'
import type { Workbench } from './workbench'

export interface Facts {
  grid: BeatGrid | undefined
  meter: Meter
  beatCount: number
  durationSec: number
}

export interface Commands {
  addLabel(kind: MarkerKind): void
  markPrime(): void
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
      const { grid, meter, beatCount } = facts()
      const prep = currentPrep()
      const selected = findMarker(prep, usePrepare.getState().selectedMarkerId ?? undefined)
      const underPlayhead = grid ? markerAtBeat(prep, snapToBeat(grid, meter, playhead(), { toBar: false, beatCount })) : undefined
      const target = selected?.kind === 'drop' ? selected : underPlayhead?.kind === 'drop' ? underPlayhead : undefined
      if (!target) return void toast.info('Select a Drop (or put the playhead on one) to make it the Prime Drop.')
      editPrep((current) => setPrimeDrop(current, target.id))
      selectMarker(target.id)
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
