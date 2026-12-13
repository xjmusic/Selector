import { describe, expect, it } from 'vitest'
import { SessionPlanner, primeDropMasterBeat } from '@core/session'
import { randomLibrary, seededRng } from '@core/testing/fixtures'
import { bandGainsAt, fadeLawOf, gainsAt, planTransition } from '@core/transition'
import type { FadeLaw } from '@core/transition'
import { BANDS, DEFAULT_SETTINGS } from '@shared/types'
import type { BandMove, Play, Transition } from '@shared/types'
import {
  CURVE_SEGMENTS,
  GainAutomation,
  SETTLE_SEC,
  STEP_RAMP_SEC,
  automationPoints,
  deckAutomationPoints,
  moveAutomationPoints,
  planParamEvents,
  valueAtBeat,
  type AutomatableParam,
  type ParamEvent,
} from './automation'

function play(id: string, anchor: number, pre: number, drop: number, post: number, mixOut: number): Play {
  return {
    id,
    recordId: `r-${id}`,
    playlistId: 'p',
    anchorMasterBeat: anchor,
    prime: { preprimeBreakBeat: pre, primeDropBeat: drop, postprimeBreakBeat: post, mixInBeats: drop - pre, primeBeats: post - drop, mixOutBeats: mixOut },
    startRecordBeat: pre,
    endRecordBeat: post + mixOut,
    selection: { mode: 'auto', chosen: `r-${id}`, playlistId: 'p', excludedRecent: [], excludedOther: [], candidates: [], rationale: [] },
  }
}

const a = play('a', 0, 16, 48, 112, 64)
const b = play('b', 96, 32, 64, 128, 64)
const c = play('c', 192, 0, 32, 96, 64)
const ab = planTransition({ id: 't1', outgoing: a, incoming: b })
const bc = planTransition({ id: 't2', outgoing: b, incoming: c })

const moves: BandMove[] = [
  ...BANDS.map((band) => ab.moves[band]),
  { outStart: 10, outEnd: 10, inStart: 10, inEnd: 10 },
  { outStart: 4, outEnd: 9, inStart: 9, inEnd: 9.5 },
  { outStart: 0, outEnd: 32, inStart: 0, inEnd: 32, edited: true },
]

describe('automation points', () => {
  it('match core gainsAt at every beat, for ramps and steps', () => {
    for (const move of moves) {
      const lo = Math.min(move.outStart, move.inStart) - 4
      const hi = Math.max(move.outEnd, move.inEnd) + 4
      for (let beat = lo; beat <= hi; beat += 0.125) {
        const expected = gainsAt(move, beat)
        expect(valueAtBeat(moveAutomationPoints(move, 'out'), beat)).toBeCloseTo(expected.out, 12)
        expect(valueAtBeat(moveAutomationPoints(move, 'in'), beat)).toBeCloseTo(expected.in, 12)
      }
    }
  })

  it('cover all three bands of a transition', () => {
    const out = automationPoints(ab, 'out')
    const incoming = automationPoints(ab, 'in')
    for (const band of BANDS) {
      for (let beat = ab.startMasterBeat - 2; beat <= ab.endMasterBeat + 2; beat += 0.25) {
        expect(valueAtBeat(out[band], beat)).toBeCloseTo(gainsAt(ab.moves[band], beat).out, 12)
        expect(valueAtBeat(incoming[band], beat)).toBeCloseTo(gainsAt(ab.moves[band], beat).in, 12)
      }
    }
  })

  it('never let both lows sound together (README 9i)', () => {
    const out = automationPoints(ab, 'out').low
    const incoming = automationPoints(ab, 'in').low
    for (let beat = ab.startMasterBeat; beat <= ab.endMasterBeat; beat += 1 / 64) {
      expect(Math.min(valueAtBeat(out, beat), valueAtBeat(incoming, beat))).toBe(0)
    }
  })

  it('chain a deck through its way in and its way out', () => {
    const life = deckAutomationPoints(ab, bc)
    for (const band of BANDS) {
      expect(valueAtBeat(life[band], ab.startMasterBeat - 1)).toBe(0)
      expect(valueAtBeat(life[band], ab.endMasterBeat)).toBe(1)
      expect(valueAtBeat(life[band], (ab.endMasterBeat + bc.startMasterBeat) / 2)).toBe(1)
      expect(valueAtBeat(life[band], bc.endMasterBeat)).toBe(0)
      for (let beat = bc.startMasterBeat; beat <= bc.endMasterBeat; beat += 0.5) {
        expect(valueAtBeat(life[band], beat)).toBeCloseTo(gainsAt(bc.moves[band], beat).out, 12)
      }
    }
  })

  it('leave the first record of a session at full level until it is mixed out', () => {
    const first = deckAutomationPoints(undefined, ab)
    expect(valueAtBeat(first.low, -100)).toBe(1)
    expect(valueAtBeat(first.low, ab.endMasterBeat)).toBe(0)
    expect(valueAtBeat(deckAutomationPoints(undefined, undefined).mid, 5)).toBe(1)
  })
})

const SEC_PER_BEAT = 60 / 126
const timeOf = (beat: number): number => 1 + beat * SEC_PER_BEAT

function valueOfEvents(events: readonly ParamEvent[], time: number): number {
  let value = events[0].value
  for (let i = 0; i < events.length; i++) {
    if (time < events[i].time) break
    const next = events[i + 1]
    value = next && next.time > events[i].time && time < next.time
      ? events[i].value + ((next.value - events[i].value) * (time - events[i].time)) / (next.time - events[i].time)
      : events[i].value
  }
  return value
}

describe('planParamEvents', () => {
  it('reproduces the plan when applied before it starts', () => {
    for (const move of moves) {
      for (const role of ['out', 'in'] as const) {
        const points = moveAutomationPoints(move, role)
        const events = planParamEvents(points, timeOf, 0.5, points[0].value)
        expect(events[0]).toEqual({ time: 0.5, value: points[0].value })
        for (let i = 1; i < events.length; i++) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time)
        for (let beat = -1; beat < 40; beat += 0.25) {
          const time = timeOf(beat)
          // Just ahead of a step the gain is already on its short ramp.
          const nearStep = points[0].masterBeat === points[1].masterBeat && time > timeOf(points[0].masterBeat) - STEP_RAMP_SEC - 1e-9 && time < timeOf(points[0].masterBeat)
          if (!nearStep) expect(valueOfEvents(events, time)).toBeCloseTo(valueAtBeat(points, beat), 9)
        }
      }
    }
  })

  it('picks a ramp up from the held value when re-applied part-way through', () => {
    const points = moveAutomationPoints({ outStart: 8, outEnd: 16, inStart: 8, inEnd: 16 }, 'out')
    const from = timeOf(10)
    const events = planParamEvents(points, timeOf, from, 0.75)
    expect(events).toEqual([
      { time: from, value: 0.75 },
      { time: timeOf(16), value: 0 },
    ])
  })

  it('settles quickly when the whole plan is already in the past', () => {
    const points = moveAutomationPoints({ outStart: 8, outEnd: 16, inStart: 8, inEnd: 16 }, 'out')
    const events = planParamEvents(points, timeOf, timeOf(20), 0.4)
    expect(events).toHaveLength(2)
    expect(events[1].value).toBe(0)
    expect(events[1].time - events[0].time).toBeLessThan(0.05)
  })

  it('turns a planned step into a short ramp ending on the step', () => {
    const points = moveAutomationPoints({ outStart: 10, outEnd: 10, inStart: 10, inEnd: 10 }, 'out')
    const events = planParamEvents(points, timeOf, 0, 1)
    const last = events[events.length - 1]
    const before = events[events.length - 2]
    expect(last).toEqual({ time: timeOf(10), value: 0 })
    expect(before.value).toBe(1)
    expect(last.time - before.time).toBeCloseTo(STEP_RAMP_SEC, 9)
  })

  // A deck that is fully in and whose way out is already planned: fade-in corners behind `from`, fade-out corners far ahead.
  const life = [
    { masterBeat: 114, value: 0 },
    { masterBeat: 114, value: 1 },
    { masterBeat: 208, value: 1 },
    { masterBeat: 212, value: 0 },
  ]

  it('settles at once on a flat stretch between two fades when the gain is off the plan', () => {
    for (const law of ['linear', 'equal-power', 'smooth'] as const) {
      for (const held of [0, 0.385, 0.9]) {
        const from = timeOf(114) + 0.012
        const events = planParamEvents(life, timeOf, from, held, law)
        expect(events[0]).toEqual({ time: from, value: held })
        // Not one ramp lasting until the next transition: the band is back within the settle time.
        expect(events[1]).toEqual({ time: from + SETTLE_SEC, value: 1 })
        expect(valueOfEvents(events, from + SETTLE_SEC)).toBe(1)
        expect(valueOfEvents(events, timeOf(128))).toBe(1)
        expect(valueOfEvents(events, timeOf(207.9))).toBe(1)
        // The way out is still the plan's.
        expect(valueOfEvents(events, timeOf(212))).toBe(0)
        expect(valueOfEvents(events, timeOf(210))).toBeCloseTo(valueAtBeat(life, 210, 1, law), 2)
        for (let i = 1; i < events.length; i++) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time)
      }
    }
  })

  it('settles the same way on a flat stretch at 0', () => {
    // Out of the mix, then brought back in later (0 -> 0 between the two fades), with the gain left open.
    const points = [
      { masterBeat: 100, value: 1 },
      { masterBeat: 104, value: 0 },
      { masterBeat: 200, value: 0 },
      { masterBeat: 204, value: 1 },
    ]
    const from = timeOf(110)
    const events = planParamEvents(points, timeOf, from, 0.6, 'equal-power')
    expect(events[1]).toEqual({ time: from + SETTLE_SEC, value: 0 })
    expect(valueOfEvents(events, timeOf(150))).toBe(0)
    expect(valueOfEvents(events, timeOf(199.9))).toBe(0)
    expect(valueOfEvents(events, timeOf(204))).toBe(1)
  })

  it('does not settle past the corner that ends the flat stretch, and adds nothing when the gain is on the plan', () => {
    const close = timeOf(208) - 0.01
    const events = planParamEvents(life, timeOf, close, 0.5)
    expect(events[1]).toEqual({ time: timeOf(208), value: 1 })
    expect(events[events.length - 1]).toEqual({ time: timeOf(212), value: 0 })
    expect(planParamEvents(life, timeOf, timeOf(150), 1)).toEqual([
      { time: timeOf(150), value: 1 },
      { time: timeOf(208), value: 1 },
      { time: timeOf(212), value: 0 },
    ])
  })

  it('still melts an off-plan gain along a fade in progress instead of settling', () => {
    const from = timeOf(210)
    expect(planParamEvents(life, timeOf, from, 0.9)).toEqual([
      { time: from, value: 0.9 },
      { time: timeOf(212), value: 0 },
    ])
  })
})

describe('a move changed under the playhead (README 10)', () => {
  const AUTOMATION_LEAD_SEC = 0.012

  /** The planner and the three band gains of both decks of its first transition, driven as the engine drives them. */
  function rig() {
    const lib = randomLibrary(20, 10)
    const planner = new SessionPlanner({ settings: { ...DEFAULT_SETTINGS }, rng: seededRng(3), getLibrary: () => lib, getAnalysis: (id) => lib.analyses.get(id) })
    planner.start('pl-1')
    const planned = planner.getUpcomingTransition()
    const incoming = planner.getUpcomingPlay()
    if (!planned || !incoming) throw new Error('no upcoming play')
    const gain = (): Record<'low' | 'mid' | 'high', GainAutomation> => ({
      low: new GainAutomation(new FakeParam(), 1, fadeLawOf('low')),
      mid: new GainAutomation(new FakeParam(), 1, fadeLawOf('mid')),
      high: new GainAutomation(new FakeParam(), 1, fadeLawOf('high')),
    })
    const outDeck = gain()
    const inDeck = gain()
    /** What MixEngine.refreshAutomation does for both decks, `AUTOMATION_LEAD_SEC` ahead of the clock. */
    const apply = (nowBeat: number): number => {
      const state = planner.getState()
      const index = state.transitions.findIndex((t) => t.id === planned.id)
      const from = timeOf(nowBeat) + AUTOMATION_LEAD_SEC
      const out = deckAutomationPoints(index > 0 ? state.transitions[index - 1] : undefined, state.transitions[index])
      const into = deckAutomationPoints(state.transitions[index], state.transitions[index + 1])
      for (const band of BANDS) {
        outDeck[band].apply(out[band], timeOf, from)
        inDeck[band].apply(into[band], timeOf, from)
      }
      return from
    }
    const transition = (): Transition => planner.getState().transitions.find((t) => t.id === planned.id) as Transition
    return { planner, planned, incoming, outDeck, inDeck, apply, transition }
  }

  it('Reset after the automatic low swap has passed hands the bass over at once, not over the rest of the record', () => {
    const { planner, planned, incoming, outDeck, inDeck, apply, transition } = rig()
    const s = planned.startMasterBeat
    const primeDrop = primeDropMasterBeat(incoming)
    const auto = planned.moves.low
    apply(s - 40)
    // Before the transition the human drags the whole low hand-over two bars later.
    const later = { outStart: auto.outStart + 8, outEnd: auto.outEnd + 8, inStart: auto.inStart + 8, inEnd: auto.inEnd + 8 }
    expect(later.inEnd).toBeLessThan(primeDrop)
    expect(planner.editMove(planned.id, 'low', later, s - 30)).toEqual({ ok: true })
    apply(s - 30)
    // The incoming record becomes current, and its own way out is planned: its gains now have corners far ahead.
    planner.advance(s + 0.5)
    expect(planner.getState().transitions.length).toBeGreaterThan(1)
    apply(s + 0.5)

    // Reset between the automatic swap point (already passed) and the edited one (not yet reached).
    const now = auto.inEnd + 2
    expect(now).toBeLessThan(later.outStart)
    expect(outDeck.low.valueAt(timeOf(now))).toBe(1)
    expect(inDeck.low.valueAt(timeOf(now))).toBe(0)
    expect(planner.resetMoves(planned.id, now)).toEqual({ ok: true })
    expect(transition().moves.low).toMatchObject({ outStart: now, outEnd: now, inStart: now, inEnd: now })
    const from = apply(now)

    const settled = from + SETTLE_SEC + 1e-6
    expect(outDeck.low.valueAt(settled)).toBe(0)
    expect(inDeck.low.valueAt(settled)).toBe(1)
    expect(inDeck.low.valueAt(timeOf(primeDrop))).toBe(1)
    expect(outDeck.low.valueAt(timeOf(primeDrop))).toBe(0)
  })

  it("dragging the end of a fade-in to behind the playhead ('bring it in now') brings the band in at once", () => {
    for (const band of ['mid', 'high'] as const) {
      const { planner, planned, incoming, inDeck, apply, transition } = rig()
      const s = planned.startMasterBeat
      const primeDrop = primeDropMasterBeat(incoming)
      const move = planned.moves[band]
      expect(move.inEnd - move.inStart).toBeGreaterThanOrEqual(2)
      apply(s - 40)
      planner.advance(s + 0.5)
      apply(s + 0.5)
      // Part-way through the fade-in its end handle is pulled to the far left.
      const now = move.inStart + (move.inEnd - move.inStart) / 4
      const held = inDeck[band].valueAt(timeOf(now) + AUTOMATION_LEAD_SEC)
      expect(held).toBeGreaterThan(0)
      expect(held).toBeLessThan(0.9)
      expect(planner.editMove(planned.id, band, { inEnd: s }, now)).toEqual({ ok: true })
      expect(transition().moves[band].inEnd).toBe(now)
      const from = apply(now)
      // No jump at the hand-over instant, and fully in right after it.
      expect(inDeck[band].valueAt(from)).toBeCloseTo(held, 9)
      expect(inDeck[band].valueAt(from + SETTLE_SEC + 1e-6)).toBe(1)
      expect(inDeck[band].valueAt(timeOf(primeDrop))).toBe(1)
    }
  })
})

describe('fade laws in the automation', () => {
  const curved: FadeLaw[] = ['equal-power', 'smooth']

  it('valueAtBeat follows the band law that core draws', () => {
    for (const band of BANDS) {
      const law = fadeLawOf(band)
      for (const move of moves) {
        for (let beat = Math.min(move.outStart, move.inStart) - 2; beat <= Math.max(move.outEnd, move.inEnd) + 2; beat += 0.0625) {
          const expected = bandGainsAt(band, move, beat)
          expect(valueAtBeat(moveAutomationPoints(move, 'out'), beat, 1, law)).toBeCloseTo(expected.out, 12)
          expect(valueAtBeat(moveAutomationPoints(move, 'in'), beat, 1, law)).toBeCloseTo(expected.in, 12)
        }
      }
    }
  })

  it('schedules a curved fade as short ramps that stay within 0.001 of the true curve', () => {
    for (const law of curved) {
      for (const role of ['out', 'in'] as const) {
        const move: BandMove = { outStart: 8, outEnd: 24, inStart: 8, inEnd: 24 }
        const points = moveAutomationPoints(move, role)
        const events = planParamEvents(points, timeOf, 0.5, points[0].value, law)
        expect(events).toHaveLength(2 + CURVE_SEGMENTS)
        for (let i = 1; i < events.length; i++) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time)
        let worst = 0
        for (let beat = 6; beat <= 26; beat += 1 / 64) worst = Math.max(worst, Math.abs(valueOfEvents(events, timeOf(beat)) - gainsAt(move, beat, law)[role]))
        expect(worst).toBeLessThan(0.001)
        // exact where it matters: silent means silent, full means full
        expect(valueOfEvents(events, timeOf(8))).toBe(role === 'in' ? 0 : 1)
        expect(events[events.length - 1]).toEqual({ time: timeOf(24), value: role === 'in' ? 1 : 0 })
      }
    }
  })

  it('keeps two decks crossing at equal power through the scheduled ramps', () => {
    const move: BandMove = { outStart: 8, outEnd: 12, inStart: 8, inEnd: 12 }
    const out = planParamEvents(moveAutomationPoints(move, 'out'), timeOf, 0, 1, 'equal-power')
    const incoming = planParamEvents(moveAutomationPoints(move, 'in'), timeOf, 0, 0, 'equal-power')
    for (let beat = 8; beat <= 12; beat += 1 / 32) {
      const power = valueOfEvents(out, timeOf(beat)) ** 2 + valueOfEvents(incoming, timeOf(beat)) ** 2
      expect(Math.abs(10 * Math.log10(power))).toBeLessThan(0.02)
    }
  })

  it('carries on along the curve when the same plan is applied again part-way through a fade', () => {
    for (const law of curved) {
      const move: BandMove = { outStart: 8, outEnd: 24, inStart: 8, inEnd: 24 }
      const points = moveAutomationPoints(move, 'in')
      const from = timeOf(13)
      const held = gainsAt(move, 13, law).in
      const events = planParamEvents(points, timeOf, from, held, law)
      expect(events[0]).toEqual({ time: from, value: held })
      for (let beat = 13; beat <= 25; beat += 1 / 16) expect(Math.abs(valueOfEvents(events, timeOf(beat)) - gainsAt(move, beat, law).in)).toBeLessThan(0.001)
    }
  })

  it('melts an off-plan gain into an edited curve without a jump and without leaving 0..1', () => {
    const before: BandMove = { outStart: 8, outEnd: 24, inStart: 8, inEnd: 24 }
    const after: BandMove = { ...before, outEnd: 16, inEnd: 16 }
    for (const role of ['out', 'in'] as const) {
      const from = timeOf(12)
      const held = gainsAt(before, 12, 'equal-power')[role]
      const events = planParamEvents(moveAutomationPoints(after, role), timeOf, from, held, 'equal-power')
      expect(events[0]).toEqual({ time: from, value: held })
      expect(events[events.length - 1]).toEqual({ time: timeOf(16), value: role === 'in' ? 1 : 0 })
      let worstStep = 0
      for (let i = 1; i < events.length; i++) {
        expect(events[i].value).toBeGreaterThanOrEqual(0)
        expect(events[i].value).toBeLessThanOrEqual(1)
        // monotone: the gain keeps heading for the fade's end
        if (role === 'in') expect(events[i].value).toBeGreaterThanOrEqual(events[i - 1].value)
        else expect(events[i].value).toBeLessThanOrEqual(events[i - 1].value)
        worstStep = Math.max(worstStep, Math.abs(events[i].value - events[i - 1].value))
      }
      // no piece carries more than a few percent of the way: the correction is spread over the whole remainder
      expect(worstStep).toBeLessThan(0.08)
    }
  })

  it('squeezes the curve in ahead of a step instead of cutting it off', () => {
    // A fade-in that ends on the very beat the fade-out is a hard cut: one list, a fade and then a step.
    const points = [
      { masterBeat: 8, value: 0 },
      { masterBeat: 12, value: 1 },
      { masterBeat: 12, value: 0 },
    ]
    const events = planParamEvents(points, timeOf, 0, 0, 'equal-power')
    const last = events[events.length - 1]
    const before = events[events.length - 2]
    expect(last).toEqual({ time: timeOf(12), value: 0 })
    expect(before.value).toBe(1)
    expect(last.time - before.time).toBeCloseTo(STEP_RAMP_SEC, 9)
    for (let i = 1; i < events.length; i++) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time)
  })

  it('a deck channel gain keeps its law across applies', () => {
    const param = new FakeParam()
    const gain = new GainAutomation(param, 1, 'equal-power')
    const high = ab.moves.high
    gain.apply(automationPoints(ab, 'out').high, timeOf, 0)
    const mid = (high.outStart + high.outEnd) / 2
    expect(gain.valueAt(timeOf(mid))).toBeCloseTo(Math.SQRT1_2, 3)
    expect(gain.valueAt(timeOf(high.outStart))).toBe(1)
    expect(gain.valueAt(timeOf(high.outEnd))).toBe(0)
    // a late apply starts on the curve, not on the straight line
    const late = new GainAutomation(new FakeParam(), 0, 'equal-power')
    late.apply(automationPoints(ab, 'in').high, timeOf, timeOf(high.inStart + (high.inEnd - high.inStart) / 2))
    expect(late.valueAt(timeOf(high.inStart + (high.inEnd - high.inStart) / 2))).toBeCloseTo(Math.SQRT1_2, 9)
  })
})

class FakeParam implements AutomatableParam {
  value = 0
  calls: string[] = []
  setValueAtTime(value: number, time: number): void {
    this.calls.push(`set ${value.toFixed(3)} @${time.toFixed(3)}`)
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push(`ramp ${value.toFixed(3)} @${time.toFixed(3)}`)
  }
  cancelScheduledValues(time: number): void {
    this.calls.push(`cancel @${time.toFixed(3)}`)
  }
  cancelAndHoldAtTime(time: number): void {
    this.calls.push(`hold @${time.toFixed(3)}`)
  }
}

describe('GainAutomation', () => {
  const edited = (transition: Transition, move: Partial<BandMove>): Transition => ({
    ...transition,
    moves: { ...transition.moves, high: { ...transition.moves.high, ...move } },
  })

  it('re-schedules from the hand-over instant without a jump after an edit', () => {
    const param = new FakeParam()
    const gain = new GainAutomation(param, 1)
    const high = ab.moves.high
    gain.apply(automationPoints(ab, 'out').high, timeOf, 0)
    expect(param.calls[0]).toBe('hold @0.000')

    const midBeat = (high.outStart + high.outEnd) / 2
    const from = timeOf(midBeat)
    expect(gain.valueAt(from)).toBeCloseTo(0.5, 9)
    param.calls = []
    // The human drags the end of the fade earlier while it is running.
    const earlier = high.outEnd - (high.outEnd - midBeat) / 2
    gain.apply(automationPoints(edited(ab, { outEnd: earlier }), 'out').high, timeOf, from)
    expect(param.calls).toEqual([`hold @${from.toFixed(3)}`, `set 0.500 @${from.toFixed(3)}`, `ramp 0.000 @${timeOf(earlier).toFixed(3)}`])
    expect(gain.valueAt(from)).toBeCloseTo(0.5, 9)
    expect(gain.valueAt(timeOf(earlier))).toBe(0)
  })

  it('starts a late-applied plan where the plan is by then', () => {
    const param = new FakeParam()
    const gain = new GainAutomation(param, 0)
    const high = ab.moves.high
    const from = timeOf(high.inStart + (high.inEnd - high.inStart) / 4)
    gain.apply(automationPoints(ab, 'in').high, timeOf, from)
    expect(gain.valueAt(from)).toBeCloseTo(0.25, 9)
  })

  it('falls back to cancelScheduledValues where cancelAndHoldAtTime is missing', () => {
    const param = new FakeParam()
    ;(param as { cancelAndHoldAtTime?: unknown }).cancelAndHoldAtTime = undefined
    new GainAutomation(param, 1).apply(automationPoints(ab, 'out').low, timeOf, 0.2)
    expect(param.calls[0]).toBe('cancel @0.200')
    expect(param.calls[1]).toBe('set 1.000 @0.200')
  })
})
