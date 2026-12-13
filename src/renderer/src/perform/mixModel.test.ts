import { describe, expect, it } from 'vitest'
import type { Meter, Play, Section, Transition } from '@shared/types'
import { beatsLeft, deckPosition, formatHz, formatStretch, gainBreakpoints, harmonicRelation, isNeutral, plannedGain, soloSpan, stretchPercent, transitionsOf, userBandGain, userBandGains } from './mixModel'

const move = (outStart: number, outEnd: number, inStart: number, inEnd: number): Transition['moves']['low'] => ({ outStart, outEnd, inStart, inEnd })
const transition = (id: string, from: string, to: string, start: number): Transition => ({
  id,
  fromPlayId: from,
  toPlayId: to,
  startMasterBeat: start,
  endMasterBeat: start + 32,
  moves: { low: move(start + 14, start + 16, start + 16, start + 18), mid: move(start + 6, start + 10, start + 6, start + 10), high: move(start + 16, start + 32, start, start + 16) },
  lowSwapMasterBeat: start + 16,
  beatsPerBar: 4,
  barSimilarity: [],
  rationale: [],
})
const transitions = [transition('t1', 'a', 'b', 96), transition('t2', 'b', 'c', 256)]

describe('planned gains', () => {
  it('finds the transitions on either side of a play', () => {
    expect(transitionsOf('b', transitions)).toEqual({ incoming: transitions[0], outgoing: transitions[1] })
    expect(transitionsOf('a', transitions)).toEqual({ incoming: undefined, outgoing: transitions[0] })
    expect(transitionsOf('z', transitions)).toEqual({ incoming: undefined, outgoing: undefined })
  })

  it('never has both lows up: the outgoing low is gone where the incoming one starts', () => {
    const out = transitionsOf('a', transitions)
    const inc = transitionsOf('b', transitions)
    for (let beat = 90; beat <= 135; beat += 0.5) {
      const a = plannedGain(out, 'low', beat)
      const b = plannedGain(inc, 'low', beat)
      expect(Math.min(a, b)).toBe(0)
    }
    expect(plannedGain(out, 'low', 100)).toBe(1)
    expect(plannedGain(inc, 'low', 100)).toBe(0)
    expect(plannedGain(inc, 'low', 113)).toBeCloseTo(0.5)
    expect(plannedGain(inc, 'low', 200)).toBe(1)
  })

  it('multiplies the fade-in by the fade-out for a play between two transitions', () => {
    const links = transitionsOf('b', transitions)
    // half-way through an equal-power fade: 0.707, the level the engine really plays
    expect(plannedGain(links, 'high', 104)).toBeCloseTo(Math.SQRT1_2)
    expect(plannedGain(links, 'high', 280)).toBeCloseTo(Math.SQRT1_2)
    expect(plannedGain(links, 'high', 300)).toBe(0)
    expect(plannedGain({}, 'mid', 5)).toBe(1)
  })

  it('lists the breakpoints in order', () => {
    expect(gainBreakpoints(transitionsOf('b', transitions), 'low')).toEqual([112, 114, 270, 272])
    expect(gainBreakpoints({}, 'low')).toEqual([])
  })
})

describe('user gains', () => {
  const user = { eq: { low: 1.5, mid: 0.5, high: 1 }, kill: { low: false, mid: false, high: true }, fader: 0.5 }
  it('shows a kill as silence, a boost as full, and scales by the fader', () => {
    expect(userBandGain(user, 'low')).toBe(0.5)
    expect(userBandGain(user, 'mid')).toBe(0.25)
    expect(userBandGain(user, 'high')).toBe(0)
    expect(userBandGains(undefined)).toEqual({ low: 1, mid: 1, high: 1 })
  })

  it('knows an untouched deck', () => {
    const neutral = { eq: { low: 1, mid: 1, high: 1 }, kill: { low: false, mid: false, high: false }, filter: 0, echo: 0, echoOut: false, fader: 1, pitch: null, brake: false, scratching: false, loopRoll: null }
    expect(isNeutral(neutral)).toBe(true)
    expect(isNeutral({ ...neutral, filter: -0.2 })).toBe(false)
    expect(isNeutral({ ...neutral, kill: { ...neutral.kill, mid: true } })).toBe(false)
  })
})

describe('deck position', () => {
  const meter: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }
  const section = (index: number, role: Section['role'], startBeat: number, endBeat: number): Section => ({
    index,
    role,
    kind: role === 'intro' ? 'intro' : role.includes('drop') ? 'drop' : 'break',
    startBeat,
    endBeat,
    beats: endBeat - startBeat,
    bars: (endBeat - startBeat) / 4,
    barAligned: true,
    phraseAligned: true,
  })
  const sections = [section(0, 'intro', 0, 16), section(1, 'preprime-break', 16, 48), section(2, 'prime-drop', 48, 112), section(3, 'postprime-break', 112, 144), section(4, 'drop', 144, 176)]
  const play = { prime: { preprimeBreakBeat: 16, primeDropBeat: 48, postprimeBreakBeat: 112, mixInBeats: 32, primeBeats: 64, mixOutBeats: 64 } }

  it('counts bars and beats from the start of the section', () => {
    const p = deckPosition(sections, meter, play, 57.4)
    expect(p.section?.role).toBe('prime-drop')
    expect(p.barInSection).toBe(3)
    expect(p.beatInBar).toBe(2)
    expect(p.recordBar).toBe(15)
  })

  it('reports the next label and the distance to the Prime Drop before it', () => {
    const p = deckPosition(sections, meter, play, 20)
    expect(p.nextMarker).toEqual({ role: 'prime-drop', beats: 28 })
    expect(p.beatsToPrime).toBe(28)
    expect(p.primeBeatsLeft).toBeUndefined()
    expect(p.beatsToMixOut).toBe(92)
  })

  it('reports what is left of the solo while inside the Prime Drop, and nothing prime-related after it', () => {
    const inside = deckPosition(sections, meter, play, 100)
    expect(inside.beatsToPrime).toBeUndefined()
    expect(inside.primeBeatsLeft).toBe(12)
    expect(inside.nextMarker?.role).toBe('postprime-break')
    const after = deckPosition(sections, meter, play, 150)
    expect(after.primeBeatsLeft).toBeUndefined()
    expect(after.beatsToMixOut).toBeUndefined()
    expect(after.nextMarker).toBeUndefined()
  })

  it('survives a position outside every section', () => {
    const p = deckPosition(sections, meter, play, 999)
    expect(p.section).toBeUndefined()
    expect(p.barInSection).toBe(1)
  })

  it('rounds remaining beats up so "0" means now', () => {
    expect(beatsLeft(3.01)).toBe(4)
    expect(beatsLeft(3)).toBe(3)
    expect(beatsLeft(0.0000001)).toBe(0)
    expect(beatsLeft(-2)).toBe(0)
  })
})

describe('deck facts', () => {
  it('computes the stretch to the target tempo', () => {
    expect(stretchPercent(124, 126)).toBeCloseTo(1.613, 3)
    expect(formatStretch(stretchPercent(124, 126))).toBe('+1.6%')
    expect(formatStretch(stretchPercent(130, 126))).toBe('−3.1%')
    expect(formatStretch(0)).toBe('±0.0%')
    expect(stretchPercent(0, 126)).toBe(0)
  })

  it('formats crossover frequencies', () => {
    expect(formatHz(182.4)).toBe('182 Hz')
    expect(formatHz(2400)).toBe('2.4 kHz')
    expect(formatHz(12000)).toBe('12 kHz')
    expect(formatHz(Number.NaN)).toBe('–')
  })

  it('grades the harmonic relation between two decks', () => {
    expect(harmonicRelation('8A', '8A')).toEqual({ text: 'same key', tone: 'ok' })
    expect(harmonicRelation('9A', '8A')?.tone).toBe('ok')
    expect(harmonicRelation('8B', '8A')?.tone).toBe('ok')
    expect(harmonicRelation('10A', '8A')?.tone).toBe('warn')
    expect(harmonicRelation('2A', '8A')?.tone).toBe('danger')
    expect(harmonicRelation(undefined, '8A')).toBeNull()
    expect(harmonicRelation('??', '8A')).toBeNull()
  })

  it('gives the solo span of a play in master beats', () => {
    const p = { id: 'p', recordId: 'r', playlistId: 'pl', anchorMasterBeat: 200, prime: { preprimeBreakBeat: 16, primeDropBeat: 48, postprimeBreakBeat: 112, mixInBeats: 32, primeBeats: 64, mixOutBeats: 64 }, startRecordBeat: 16, endRecordBeat: 176 } as Play
    expect(soloSpan(p)).toEqual({ from: 232, to: 296 })
  })
})
