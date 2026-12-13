import { describe, expect, it } from 'vitest'
import { gainsAt, planTransition } from '@core/transition'
import { BANDS } from '@shared/types'
import type { BandMove, Play, Transition } from '@shared/types'
import {
  GainAutomation,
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
