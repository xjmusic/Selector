/**
 * Turns the planner's transitions into gain automation for the `auto` band
 * gains of the two decks involved (README 9i).
 *
 * A deck's band gain over its whole life is one list of corner points: the
 * fade-in of the transition that brings it in, then the fade-out of the
 * transition that takes it away. The list is pure data in master beats, so it
 * can be checked against core's `gainsAt`; scheduling it on an AudioParam is a
 * separate, small step that can be repeated whenever a human edits the plan.
 */
import { BANDS } from '@shared/types'
import type { Band, BandMove, Transition } from '@shared/types'

export interface AutomationPoint {
  masterBeat: number
  /** Linear gain, 0..1. */
  value: number
}

/** `out`: the deck being mixed out of. `in`: the deck being mixed in. */
export type AutomationRole = 'out' | 'in'

export type BandAutomation = Record<Band, AutomationPoint[]>

/** Corner points of one band's move for one of the two decks. A zero-length ramp is two points on the same beat: a step. */
export function moveAutomationPoints(move: BandMove, role: AutomationRole): AutomationPoint[] {
  return role === 'out'
    ? [
        { masterBeat: move.outStart, value: 1 },
        { masterBeat: Math.max(move.outStart, move.outEnd), value: 0 },
      ]
    : [
        { masterBeat: move.inStart, value: 0 },
        { masterBeat: Math.max(move.inStart, move.inEnd), value: 1 },
      ]
}

/** Corner points of every band of a transition for the outgoing (`out`) or incoming (`in`) deck. */
export function automationPoints(transition: Transition, role: AutomationRole): BandAutomation {
  return {
    low: moveAutomationPoints(transition.moves.low, role),
    mid: moveAutomationPoints(transition.moves.mid, role),
    high: moveAutomationPoints(transition.moves.high, role),
  }
}

/**
 * The whole life of one deck: faded in by `incoming` (absent for the first
 * record of a session, which simply starts at full level) and faded out by
 * `outgoing` (absent until the next record is planned).
 */
export function deckAutomationPoints(incoming: Transition | undefined, outgoing: Transition | undefined): BandAutomation {
  const result: BandAutomation = { low: [], mid: [], high: [] }
  for (const band of BANDS) {
    const points = incoming ? moveAutomationPoints(incoming.moves[band], 'in') : []
    if (outgoing) {
      const last = points.length > 0 ? points[points.length - 1].masterBeat : Number.NEGATIVE_INFINITY
      // A deck cannot leave before it has arrived; keep the list ordered whatever the plan says.
      for (const point of moveAutomationPoints(outgoing.moves[band], 'out')) {
        points.push({ masterBeat: Math.max(point.masterBeat, last), value: point.value })
      }
    }
    result[band] = points
  }
  return result
}

/**
 * Gain at `masterBeat` of a point list: linear between points, held outside
 * them, and for a step the value after it from the step's beat on. An empty
 * list is a deck nobody is fading: `whenEmpty`.
 */
export function valueAtBeat(points: readonly AutomationPoint[], masterBeat: number, whenEmpty = 1): number {
  if (points.length === 0) return whenEmpty
  if (masterBeat < points[0].masterBeat) return points[0].value
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i]
    if (masterBeat < point.masterBeat) continue
    const next = points[i + 1]
    if (!next || next.masterBeat <= point.masterBeat) return point.value
    return point.value + ((next.value - point.value) * (masterBeat - point.masterBeat)) / (next.masterBeat - point.masterBeat)
  }
  return points[0].value
}

// --- scheduling -------------------------------------------------------------

export interface ParamEvent {
  /** Context time, seconds. */
  time: number
  value: number
}

/** A planned step is played as a ramp this long ending on the step, so a hard cut never clicks. */
export const STEP_RAMP_SEC = 0.005
/** When the plan has nothing left in the future but the gain is not where it should end up. */
export const SETTLE_SEC = 0.03

function eventValueAt(events: readonly ParamEvent[], time: number, fallback: number): number {
  if (events.length === 0) return fallback
  if (time <= events[0].time) return events[0].value
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (time < event.time) continue
    const next = events[i + 1]
    if (!next || next.time <= event.time) return event.value
    return event.value + ((next.value - event.value) * (time - event.time)) / (next.time - event.time)
  }
  return events[0].value
}

/**
 * The events to schedule from context time `from` on: the gain starts at
 * `held` (whatever is sounding at that instant) and joins the plan at its next
 * corner, so re-applying after an edit never jumps. Consecutive events are
 * joined by linear ramps.
 */
export function planParamEvents(
  points: readonly AutomationPoint[],
  contextTimeOf: (masterBeat: number) => number,
  from: number,
  held: number,
): ParamEvent[] {
  const events: ParamEvent[] = [{ time: from, value: held }]
  const push = (time: number, value: number): void => {
    const last = events[events.length - 1]
    events.push({ time: Math.max(time, last.time), value })
  }
  let anyFuture = false
  for (let i = 0; i < points.length; i++) {
    const time = contextTimeOf(points[i].masterBeat)
    if (time <= from) continue
    if (!anyFuture && i === 0 && Math.abs(points[0].value - held) > 1e-9) {
      // Ahead of its first corner the gain waits at the plan's opening value.
      push(Math.min(time, from + SETTLE_SEC), points[0].value)
    }
    anyFuture = true
    const next = points[i + 1]
    const opensStep = next !== undefined && contextTimeOf(next.masterBeat) <= time
    // The value before a step is held until just ahead of it, leaving a short ramp instead of a jump.
    push(opensStep ? Math.max(events[events.length - 1].time, time - STEP_RAMP_SEC) : time, points[i].value)
  }
  if (!anyFuture) {
    const final = points.length > 0 ? points[points.length - 1].value : held
    if (Math.abs(final - held) > 1e-9) push(from + SETTLE_SEC, final)
  }
  return events
}

/** The subset of AudioParam the scheduler needs; lets tests stand in for it. */
export interface AutomatableParam {
  value: number
  setValueAtTime(value: number, time: number): unknown
  linearRampToValueAtTime(value: number, time: number): unknown
  cancelScheduledValues(time: number): unknown
  cancelAndHoldAtTime?(time: number): unknown
}

/**
 * One automated gain. Remembers what it scheduled, so that when the plan is
 * applied again it knows the value that will be sounding at the hand-over
 * instant without asking the audio thread.
 */
export class GainAutomation {
  private events: ParamEvent[] = []
  private readonly initial: number

  constructor(
    private readonly param: AutomatableParam,
    initial: number,
  ) {
    this.initial = initial
    param.value = initial
  }

  valueAt(time: number): number {
    return eventValueAt(this.events, time, this.initial)
  }

  /**
   * Replaces everything scheduled after `from` with `points`. `from` should be
   * a few milliseconds ahead of the context's current time so the audio thread
   * has not yet rendered it.
   */
  apply(points: readonly AutomationPoint[], contextTimeOf: (masterBeat: number) => number, from: number): void {
    // Until something has been scheduled nothing of this gain has been heard, so it may start wherever the plan is by then.
    const held =
      this.events.length > 0
        ? this.valueAt(from)
        : eventValueAt(
            points.map((point) => ({ time: contextTimeOf(point.masterBeat), value: point.value })),
            from,
            this.initial,
          )
    const events = planParamEvents(points, contextTimeOf, from, held)
    const { param } = this
    // cancelAndHoldAtTime keeps the part of a ramp in flight that precedes `from`;
    // plain cancelScheduledValues would drop the whole ramp and the gain would jump back.
    if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(from)
    else param.cancelScheduledValues(from)
    param.setValueAtTime(events[0].value, events[0].time)
    for (let i = 1; i < events.length; i++) param.linearRampToValueAtTime(events[i].value, events[i].time)
    this.events = events
  }
}
