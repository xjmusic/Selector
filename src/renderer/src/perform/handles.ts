/**
 * The draggable corners of a transition's band moves (README 10: "a human
 * should be able to drag all the choices around"). Each BandMove has four
 * corners; this module says where they are, which may still be moved, which
 * one is under the pointer and what a drag of it asks of the planner.
 */
import { BANDS } from '@shared/types'
import type { Band, BandMove, Transition, TransitionId } from '@shared/types'
import { snapBeat, xOfBeat, type TimelineLayout, type TimelineView } from './timelineMath'

export type MoveKey = 'outStart' | 'outEnd' | 'inStart' | 'inEnd'
export const MOVE_KEYS: readonly MoveKey[] = ['outStart', 'outEnd', 'inStart', 'inEnd']

export interface Handle {
  id: string
  transitionId: TransitionId
  band: Band
  key: MoveKey
  /** Master beat of the corner. */
  beat: number
  /** Gain at the corner: the outgoing ramp starts at 1 and ends at 0, the incoming one the other way round. */
  level: 0 | 1
  disabled: boolean
  /** Why it cannot be moved, for the tooltip. */
  reason?: string
}

export const handleId = (transitionId: TransitionId, band: Band, key: MoveKey): string => `${transitionId}:${band}:${key}`

const LEVEL: Record<MoveKey, 0 | 1> = { outStart: 1, outEnd: 0, inStart: 0, inEnd: 1 }

export const HANDLE_LABEL: Record<MoveKey, string> = {
  outStart: 'outgoing fade starts',
  outEnd: 'outgoing fade ends',
  inStart: 'incoming fade starts',
  inEnd: 'incoming fade ends',
}

export interface HandleContext {
  /** Scheduling clock: what the planner measures "the past" against. */
  clockBeat: number
  /** The transition is being held or was delayed by a late deck; the controller refuses edits. */
  held: boolean
  /** No session is playing. */
  stopped?: boolean
}

/** The twelve corners of a transition, with the planner's rules for which can still move. */
export function handlesOf(transition: Transition, context: HandleContext): Handle[] {
  const finished = context.clockBeat >= transition.endMasterBeat
  const out: Handle[] = []
  for (const band of BANDS) {
    const move = transition.moves[band]
    for (const key of MOVE_KEYS) {
      const beat = move[key]
      let reason: string | undefined
      if (context.stopped) reason = 'The session is not playing.'
      else if (finished) reason = 'This transition has already finished.'
      else if (context.held) reason = 'This transition was re-timed for a late deck and can no longer be edited.'
      else if (beat < context.clockBeat) reason = 'Already played: this part of the move is in the past.'
      out.push({ id: handleId(transition.id, band, key), transitionId: transition.id, band, key, beat, level: LEVEL[key], disabled: reason !== undefined, reason })
    }
  }
  return out
}

/** Inset of a handle from the top/bottom edge of its automation lane, CSS px. */
export const HANDLE_INSET = 4
export const HANDLE_RADIUS = 4.5
/** Generous: handles are small and the timeline moves under the pointer. */
export const HIT_RADIUS = 10

export function levelY(lane: { y: number; h: number }, level: number): number {
  const top = lane.y + HANDLE_INSET
  const bottom = lane.y + lane.h - HANDLE_INSET
  return bottom - (bottom - top) * level
}

export function handlePoint(handle: Pick<Handle, 'band' | 'beat' | 'level'>, view: TimelineView, layout: TimelineLayout): { x: number; y: number } {
  return { x: xOfBeat(view, handle.beat), y: levelY(layout.auto[handle.band], handle.level) }
}

/**
 * The handle under the pointer. Corners often coincide (the Low swap is one
 * point shared by the end of the outgoing fade and the start of the incoming
 * one): then the side the pointer is on decides, outgoing to the left and
 * incoming to the right, and a movable corner beats a frozen one.
 */
export function hitTestHandle(handles: readonly Handle[], view: TimelineView, layout: TimelineLayout, x: number, y: number, radius = HIT_RADIUS): Handle | null {
  let best: Handle | null = null
  let bestScore = Infinity
  for (const handle of handles) {
    const point = handlePoint(handle, view, layout)
    const dx = x - point.x
    const dy = y - point.y
    const distance = Math.hypot(dx, dy)
    if (distance > radius) continue
    const outgoing = handle.key === 'outStart' || handle.key === 'outEnd'
    const wrongSide = (outgoing && dx > 0) || (!outgoing && dx < 0) ? 0.25 : 0
    const score = distance + wrongSide + (handle.disabled ? 0.5 : 0)
    if (score < bestScore) {
      bestScore = score
      best = handle
    }
  }
  return best
}

export interface DragOptions {
  /** Shift held: snap to eighths of a beat instead of whole beats. */
  fine: boolean
  clockBeat: number
}

/**
 * What dragging `handle` to `pointerBeat` asks for: the snapped beat, kept
 * inside the transition window and ahead of the clock. Null when that is where
 * the corner already is (so a still pointer does not flood the planner).
 */
export function dragPatch(transition: Pick<Transition, 'startMasterBeat' | 'endMasterBeat' | 'moves'>, handle: Pick<Handle, 'band' | 'key'>, pointerBeat: number, options: DragOptions): Partial<BandMove> | null {
  const lo = Math.max(transition.startMasterBeat, options.clockBeat)
  const hi = transition.endMasterBeat
  if (hi < lo) return null
  let beat = snapBeat(pointerBeat, options.fine)
  // Snapping must not push a corner behind the clock: take the next grid step ahead of it instead.
  if (beat < lo) beat = Math.min(hi, options.fine ? Math.ceil(lo * 8) / 8 : Math.ceil(lo))
  if (beat > hi) beat = hi
  if (beat < lo) beat = lo
  const current = transition.moves[handle.band][handle.key]
  if (Math.abs(current - beat) < 1e-9) return null
  return { [handle.key]: beat }
}

export function editedBands(transition: Pick<Transition, 'moves'>): Band[] {
  return BANDS.filter((band) => transition.moves[band].edited === true)
}

/** Polyline (master beat, gain) of one side of a band move across the transition window. */
export function rampPoints(transition: Pick<Transition, 'startMasterBeat' | 'endMasterBeat' | 'moves'>, band: Band, side: 'out' | 'in'): { beat: number; gain: number }[] {
  const move = transition.moves[band]
  const a = transition.startMasterBeat
  const b = Math.max(a, transition.endMasterBeat)
  return side === 'out'
    ? [
        { beat: a, gain: 1 },
        { beat: move.outStart, gain: 1 },
        { beat: move.outEnd, gain: 0 },
        { beat: b, gain: 0 },
      ]
    : [
        { beat: a, gain: 0 },
        { beat: move.inStart, gain: 0 },
        { beat: move.inEnd, gain: 1 },
        { beat: b, gain: 1 },
      ]
}
