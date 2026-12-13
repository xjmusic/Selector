/**
 * Turns the planner's transitions into gain automation for the `auto` band
 * gains of the two decks involved (README 9i).
 *
 * A deck's band gain over its whole life is one list of corner points: the
 * fade-in of the transition that brings it in, then the fade-out of the
 * transition that takes it away. The list is pure data in master beats, so it
 * can be checked against core's `gainsAt`; scheduling it on an AudioParam is a
 * separate, small step that can be repeated whenever a human edits the plan.
 *
 * The corners are joined by the band's fade law (core's `fadeLawOf`): an
 * equal-power curve where two records share a band, so their sum does not dip.
 * The corners themselves stay where the plan put them.
 */
import { fadeGain, type FadeLaw } from '@core/transition'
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
 * Value at `position` of a corner list on any monotone axis (master beats or
 * context seconds): between two corners the gain follows `law`, outside them
 * it holds, and at a step it is the value after the step from that position on.
 */
function cornerValueAt(positions: readonly number[], values: readonly number[], position: number, law: FadeLaw, whenEmpty: number): number {
  if (values.length === 0) return whenEmpty
  if (position < positions[0]) return values[0]
  for (let i = values.length - 1; i >= 0; i--) {
    if (position < positions[i]) continue
    if (i + 1 >= values.length || positions[i + 1] <= positions[i]) return values[i]
    return fadeBetween(values[i], values[i + 1], (position - positions[i]) / (positions[i + 1] - positions[i]), law)
  }
  return values[0]
}

/** A fade from `from` to `to` at `progress` 0..1: a rise follows the law, a fall is its mirror image. */
function fadeBetween(from: number, to: number, progress: number, law: FadeLaw): number {
  if (to >= from) return from + (to - from) * fadeGain(law, progress)
  return to + (from - to) * fadeGain(law, 1 - progress)
}

/**
 * Gain at `masterBeat` of a point list: along `law` between points (a straight
 * line unless told otherwise), held outside them, and for a step the value
 * after it from the step's beat on. An empty list is a deck nobody is fading:
 * `whenEmpty`.
 */
export function valueAtBeat(points: readonly AutomationPoint[], masterBeat: number, whenEmpty = 1, law: FadeLaw = 'linear'): number {
  return cornerValueAt(
    points.map((point) => point.masterBeat),
    points.map((point) => point.value),
    masterBeat,
    law,
    whenEmpty,
  )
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
/**
 * A curved fade is scheduled as this many straight pieces. At 32 the largest
 * error against the true curve is below 0.001 of full scale for either law.
 */
export const CURVE_SEGMENTS = 32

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
 * `held` (whatever is sounding at that instant) and joins the plan by its next
 * corner, so re-applying after an edit never jumps. Consecutive events are
 * joined by linear ramps; a fade whose `law` is curved becomes CURVE_SEGMENTS
 * short ramps along the curve.
 *
 * When `from` falls inside a fade, the rest of that fade keeps the plan's
 * shape: if the gain is already on the plan (the usual case: the same plan
 * applied again) it simply continues along the curve, and if it is not (a
 * human moved the fade under the playhead) the difference melts away linearly
 * by the fade's end. When `from` falls where the plan is level (ahead of the
 * first corner, after the last, or on a flat stretch between two fades) and
 * the gain is elsewhere, it settles on that level within SETTLE_SEC.
 */
export function planParamEvents(
  points: readonly AutomationPoint[],
  contextTimeOf: (masterBeat: number) => number,
  from: number,
  held: number,
  law: FadeLaw = 'linear',
): ParamEvent[] {
  const events: ParamEvent[] = [{ time: from, value: held }]
  const push = (time: number, value: number): void => {
    const last = events[events.length - 1]
    events.push({ time: Math.max(time, last.time), value })
  }
  const times = points.map((point) => contextTimeOf(point.masterBeat))
  const values = points.map((point) => point.value)
  const first = times.findIndex((time) => time > from)
  if (first < 0) {
    const final = points.length > 0 ? values[values.length - 1] : held
    if (Math.abs(final - held) > 1e-9) push(from + SETTLE_SEC, final)
    return events
  }
  if (first === 0 && Math.abs(values[0] - held) > 1e-9) {
    // Ahead of its first corner the gain waits at the plan's opening value.
    push(Math.min(times[0], from + SETTLE_SEC), values[0])
  }
  if (first > 0 && values[first - 1] === values[first] && Math.abs(values[first - 1] - held) > 1e-9) {
    // `from` lies in a flat stretch between two fades (a deck that is fully in and not yet being taken out), but the
    // gain is not at the stretch's level: a human moved or reset a fade to the playhead, which leaves a step behind
    // `from`. The plan is at that level now, so the gain settles there at once. Ramping to the next corner instead
    // would take until the next transition begins, minutes away, with the band missing all that time.
    push(Math.min(times[first], from + SETTLE_SEC), values[first - 1])
  }
  for (let i = first; i < points.length; i++) {
    const opensStep = i + 1 < points.length && times[i + 1] <= times[i]
    // The value before a step is held until just ahead of it, leaving a short ramp instead of a jump.
    const arriveAt = opensStep ? Math.max(events[events.length - 1].time, times[i] - STEP_RAMP_SEC) : times[i]
    const segmentStart = i > 0 ? times[i - 1] : Number.NaN
    const curved = law !== 'linear' && i > 0 && segmentStart < times[i] && values[i - 1] !== values[i]
    if (curved) {
      // Only the fade that `from` cuts into can start off the plan; later ones begin on their own corner.
      const begin = i === first ? from : segmentStart
      // Measured against where the fade arrives, so shortening it for a step squeezes the curve instead of cutting it off.
      const fadeSpan = Math.max(arriveAt - segmentStart, 1e-9)
      const planAt = (time: number): number => fadeBetween(values[i - 1], values[i], (time - segmentStart) / fadeSpan, law)
      const offset = i === first ? held - planAt(from) : 0
      const span = arriveAt - begin
      for (let step = 1; step < CURVE_SEGMENTS && span > 0; step++) {
        const value = planAt(begin + (span * step) / CURVE_SEGMENTS) + offset * (1 - step / CURVE_SEGMENTS)
        push(begin + (span * step) / CURVE_SEGMENTS, Math.min(1, Math.max(0, value)))
      }
    }
    push(arriveAt, values[i])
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

  /** `law`: how the gain travels between two corner points of the plan (see core's `fadeLawOf`). */
  constructor(
    private readonly param: AutomatableParam,
    initial: number,
    private readonly law: FadeLaw = 'linear',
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
        : cornerValueAt(
            points.map((point) => contextTimeOf(point.masterBeat)),
            points.map((point) => point.value),
            from,
            this.law,
            this.initial,
          )
    const events = planParamEvents(points, contextTimeOf, from, held, this.law)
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
