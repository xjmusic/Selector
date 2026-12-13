/**
 * The draggable corners of a transition's band moves (README 10: "a human
 * should be able to drag all the choices around"). Each BandMove has four
 * corners; this module says where they are, which may still be moved, which
 * one is under the pointer and what a drag of it asks of the planner.
 */
import { bandGainsAt } from '@core/transition'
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
  /** The transition is being withheld because its deck is not on yet; the controller refuses edits until it joins. */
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
      else if (context.held) reason = 'This transition is on hold for a late deck; it can be edited again once the record has joined.'
      else if (beat < context.clockBeat) reason = 'Already played: this part of the move is in the past.'
      out.push({ id: handleId(transition.id, band, key), transitionId: transition.id, band, key, beat, level: LEVEL[key], disabled: reason !== undefined, reason })
    }
  }
  return out
}

/** Inset of a handle from the top/bottom edge of its automation lane, CSS px. */
export const HANDLE_INSET = 4
export const HANDLE_RADIUS = 4.5
/** Generous, like a cue pad: handles are small, the timeline moves under the pointer and the booth is dark. */
export const HIT_RADIUS = 14
/** For a touch screen or pen (a coarse pointer), where a fingertip covers a handle. */
export const COARSE_HIT_RADIUS = 22
/** Radius of the ring drawn around a handle under the pointer, so it is plain what a press will grab. */
export const HOVER_RING_RADIUS = 11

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

/** Pieces a drawn fade is split into: enough for the curve to read as a curve at any zoom. */
const RAMP_CURVE_STEPS = 24

/**
 * Polyline (master beat, gain) of one side of a band move across the
 * transition window. Between the two corners it follows the band's fade law,
 * so what is drawn is the gain the engine plays, not a straight line.
 */
export function rampPoints(transition: Pick<Transition, 'startMasterBeat' | 'endMasterBeat' | 'moves'>, band: Band, side: 'out' | 'in'): { beat: number; gain: number }[] {
  const move = transition.moves[band]
  const a = transition.startMasterBeat
  const b = Math.max(a, transition.endMasterBeat)
  const from = side === 'out' ? move.outStart : move.inStart
  const to = side === 'out' ? move.outEnd : move.inEnd
  const before = side === 'out' ? 1 : 0
  const points = [
    { beat: a, gain: before },
    { beat: from, gain: before },
  ]
  if (to > from) {
    for (let step = 1; step < RAMP_CURVE_STEPS; step++) {
      const beat = from + ((to - from) * step) / RAMP_CURVE_STEPS
      points.push({ beat, gain: bandGainsAt(band, move, beat)[side] })
    }
  }
  points.push({ beat: to, gain: 1 - before }, { beat: b, gain: 1 - before })
  return points
}
