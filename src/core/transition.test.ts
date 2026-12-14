import { describe, expect, it } from 'vitest'
import { BANDS } from '@shared/types'
import type { BandMove, Play, Transition } from '@shared/types'
import { nextAnchorMasterBeat, primeDropMasterBeat, audioEndMasterBeat } from './timeline'
import { LOW_HANDOVER_BEATS, applyMoveEdit, bandGainsAt, constrainMove, fadeGain, fadeLawOf, gainsAt, isValidMove, planTransition, replanTransition } from './transition'
import type { FadeLaw } from './transition'
import {
  KICK_PATTERNS,
  buildRecord,
  playOf,
  randInt,
  randomSpec,
  seededRng,
  standardSpec,
} from './testing/fixtures'
import type { BuiltRecord, SectionSpec } from './testing/fixtures'

function pair(out: BuiltRecord, inc: BuiltRecord): { outgoing: Play; incoming: Play; t: Transition } {
  const outgoing = playOf(out, 100)
  const incoming = playOf(inc, nextAnchorMasterBeat(outgoing))
  const t = planTransition({ id: 't', outgoing, incoming, outgoingAnalysis: out.analysis, incomingAnalysis: inc.analysis, beatsPerBar: 4 })
  return { outgoing, incoming, t }
}

/** Checks every invariant a planned or edited transition must satisfy. */
function expectSound(t: Transition, outgoing: Play, incoming: Play): void {
  expect(t.startMasterBeat).toBe(incoming.anchorMasterBeat)
  expect(t.endMasterBeat).toBeGreaterThanOrEqual(t.startMasterBeat)
  // README 9e: the incoming Prime Drop is never inside the transition
  expect(primeDropMasterBeat(incoming)).toBeGreaterThanOrEqual(t.endMasterBeat)
  expect(t.endMasterBeat).toBeLessThanOrEqual(audioEndMasterBeat(outgoing))
  for (const band of BANDS) {
    const move = t.moves[band]
    expect(isValidMove(t, band, move)).toBe(true)
    expect(gainsAt(move, t.endMasterBeat)).toEqual({ out: 0, in: 1 })
    if (t.endMasterBeat > t.startMasterBeat) expect(gainsAt(move, t.startMasterBeat - 1)).toEqual({ out: 1, in: 0 })
  }
  // Low never audible from both records at once
  for (let beat = t.startMasterBeat - 2; beat <= t.endMasterBeat + 2; beat += 0.25) {
    const g = gainsAt(t.moves.low, beat)
    expect(Math.min(g.out, g.in)).toBe(0)
  }
  expect(t.lowSwapMasterBeat).toBeGreaterThanOrEqual(t.startMasterBeat)
  expect(t.lowSwapMasterBeat).toBeLessThanOrEqual(t.endMasterBeat)
}

/** The bar line the low hand-over leads into: where the incoming bass is fully open. */
const downbeatOf = (t: Transition): number => t.moves.low.inEnd

function withRunways(id: string, mixInBeats: number, mixOutBeats: number, lowBar = KICK_PATTERNS[0]): BuiltRecord {
  const sections: SectionSpec[] = [
    { kind: 'drop', beats: 32 },
    { kind: 'break', beats: mixInBeats },
    { kind: 'drop', beats: 64, prime: true },
    { kind: 'break', beats: mixOutBeats },
  ]
  return buildRecord({ id, introBeats: 16, sections, lowBar: [...lowBar] })
}

describe('gainsAt', () => {
  it('ramps linearly and clamps', () => {
    const move: BandMove = { outStart: 8, outEnd: 12, inStart: 0, inEnd: 4 }
    expect(gainsAt(move, -1)).toEqual({ out: 1, in: 0 })
    expect(gainsAt(move, 2)).toEqual({ out: 1, in: 0.5 })
    expect(gainsAt(move, 9)).toEqual({ out: 0.75, in: 1 })
    expect(gainsAt(move, 99)).toEqual({ out: 0, in: 1 })
  })
  it('treats a zero-length ramp as a step', () => {
    const cut: BandMove = { outStart: 4, outEnd: 4, inStart: 4, inEnd: 4 }
    expect(gainsAt(cut, 3.99)).toEqual({ out: 1, in: 0 })
    expect(gainsAt(cut, 4)).toEqual({ out: 0, in: 1 })
  })
})

describe('fade laws', () => {
  const laws: FadeLaw[] = ['linear', 'equal-power', 'smooth']

  it('start at exactly 0, end at exactly 1 and never go back', () => {
    for (const law of laws) {
      expect(fadeGain(law, 0)).toBe(0)
      expect(fadeGain(law, 1)).toBe(1)
      expect(fadeGain(law, -3)).toBe(0)
      expect(fadeGain(law, 7)).toBe(1)
      expect(fadeGain(law, Number.NaN)).toBe(0)
      for (let i = 1; i <= 100; i++) expect(fadeGain(law, i / 100)).toBeGreaterThan(fadeGain(law, (i - 1) / 100))
    }
  })

  it('keep the summed power of an equal-power crossfade constant, where a linear one dips 3 dB', () => {
    for (let i = 0; i <= 64; i++) {
      const x = i / 64
      expect(fadeGain('equal-power', x) ** 2 + fadeGain('equal-power', 1 - x) ** 2).toBeCloseTo(1, 12)
    }
    expect(10 * Math.log10(fadeGain('linear', 0.5) ** 2 * 2)).toBeCloseTo(-3.01, 2)
  })

  it('give the smooth law no corner at either end', () => {
    const slope = (x: number): number => (fadeGain('smooth', x + 1e-4) - fadeGain('smooth', x - 1e-4)) / 2e-4
    expect(Math.abs(slope(1e-4))).toBeLessThan(0.01)
    expect(Math.abs(slope(1 - 1e-4))).toBeLessThan(0.01)
    expect(fadeGain('smooth', 0.5)).toBeCloseTo(0.5, 12)
  })

  it('cross mids and highs at equal power and keep the lows click-free', () => {
    expect(fadeLawOf('low')).toBe('smooth')
    expect(fadeLawOf('mid')).toBe('equal-power')
    expect(fadeLawOf('high')).toBe('equal-power')
    const cross: BandMove = { outStart: 8, outEnd: 12, inStart: 8, inEnd: 12 }
    for (let beat = 7; beat <= 13; beat += 0.125) {
      const g = bandGainsAt('mid', cross, beat)
      expect(g.out ** 2 + g.in ** 2).toBeCloseTo(1, 12)
    }
    // the corner points are the same whatever the law
    for (const band of BANDS) {
      expect(bandGainsAt(band, cross, 8)).toEqual({ out: 1, in: 0 })
      expect(bandGainsAt(band, cross, 12)).toEqual({ out: 0, in: 1 })
    }
    expect(bandGainsAt('high', cross, 10).in).toBeCloseTo(Math.SQRT1_2, 12)
    expect(gainsAt(cross, 10).in).toBe(0.5)
  })
})

describe('planTransition', () => {
  it('hands the lows over in the tail of the last outgoing kick, so the incoming record owns the kick on the 1', () => {
    const { outgoing, incoming, t } = pair(buildRecord(standardSpec('a')), buildRecord(standardSpec('b')))
    expectSound(t, outgoing, incoming)
    const downbeat = downbeatOf(t)
    const low = (beat: number): { out: number; in: number } => bandGainsAt('low', t.moves.low, beat)
    // every outgoing kick up to the last beat of the bar is at full level, attack and body
    for (let beat = t.startMasterBeat; beat <= downbeat - 1; beat++) {
      expect(low(beat)).toEqual({ out: 1, in: 0 })
      expect(low(beat + 0.5)).toEqual({ out: 1, in: 0 })
    }
    // the kick on the downbeat is the incoming record's, at full level from its first sample
    expect(low(downbeat)).toEqual({ out: 0, in: 1 })
    for (let beat = downbeat; beat <= t.endMasterBeat; beat++) expect(low(beat)).toEqual({ out: 0, in: 1 })
    // in between, never both, and the gap is a quarter of a beat
    for (let beat = downbeat - 1; beat <= downbeat; beat += 1 / 256) {
      const g = low(beat)
      expect(Math.min(g.out, g.in)).toBe(0)
    }
    expect(downbeat - t.moves.low.outStart).toBe(2 * LOW_HANDOVER_BEATS)
    expect(2 * LOW_HANDOVER_BEATS).toBeLessThan(1)
  })

  it('lays out a standard 8-bar window: lows swap, mids cross briefly, highs blend', () => {
    const { outgoing, incoming, t } = pair(buildRecord(standardSpec('a')), buildRecord(standardSpec('b')))
    expectSound(t, outgoing, incoming)
    expect(t.startMasterBeat).toBe(100 + 96)
    expect(t.endMasterBeat - t.startMasterBeat).toBe(32)
    expect(t.barSimilarity).toHaveLength(8)
    // identical patterns everywhere: the phrase boundary in the middle wins
    expect(downbeatOf(t)).toBe(t.startMasterBeat + 16)
    const { low, mid, high } = t.moves
    // the swap sits just ahead of that bar line: out, then in, each an eighth of a beat, done on the downbeat
    expect(t.lowSwapMasterBeat).toBe(t.startMasterBeat + 16 - LOW_HANDOVER_BEATS)
    expect(low.outEnd).toBe(t.lowSwapMasterBeat)
    expect(low.inStart).toBe(t.lowSwapMasterBeat)
    expect(low.outEnd - low.outStart).toBe(LOW_HANDOVER_BEATS)
    expect(low.inEnd - low.inStart).toBe(LOW_HANDOVER_BEATS)
    expect(mid.outEnd - mid.inStart).toBeLessThanOrEqual(4)
    expect(mid.inStart).toBeLessThanOrEqual(t.lowSwapMasterBeat)
    expect(high.inStart).toBe(t.startMasterBeat)
    expect(high.outEnd).toBe(t.endMasterBeat)
    expect(high.inEnd - high.inStart).toBeGreaterThanOrEqual(8)
    expect(high.outEnd - high.outStart).toBeGreaterThanOrEqual(8)
    // forgiveness ordering: overlap is longest for highs, shortest for lows
    const overlap = (m: BandMove): number => m.outEnd - m.inStart
    expect(overlap(high)).toBeGreaterThan(overlap(mid))
    expect(overlap(mid)).toBeGreaterThan(overlap(low))
    expect(t.rationale.length).toBeGreaterThanOrEqual(4)
    expect(t.fromPlayId).toBe(outgoing.id)
    expect(t.toPlayId).toBe(incoming.id)
  })

  it('puts the low swap where the low patterns are most alike', () => {
    const out = withRunways('a', 64, 64)
    const inc = withRunways('b', 64, 64, KICK_PATTERNS[2])
    // make bars 9–12 of the incoming runway (around bar line 10) match the outgoing pattern
    const from = (16 + 32 + 9 * 4) * 4
    for (let i = 0; i < 3 * 16; i++) inc.analysis.lowPattern[from + i] = out.analysis.lowPattern[(16 + 32 + 64 + 64 + 9 * 4) * 4 + i]
    const { outgoing, incoming, t } = pair(out, inc)
    expectSound(t, outgoing, incoming)
    expect(t.barSimilarity).toHaveLength(16)
    // Both runways are breaks with the same, light low end, so every bar is scaled alike and the matching bars stand out.
    const top = Math.max(...t.barSimilarity)
    expect(t.barSimilarity[9]).toBeCloseTo(top, 6)
    expect(t.barSimilarity[10]).toBeCloseTo(top, 6)
    expect(t.barSimilarity[2]).toBeLessThan(0.8 * top)
    expect(downbeatOf(t)).toBe(t.startMasterBeat + 10 * 4)
    // mids change hands at the phrase boundary before the swap
    expect(t.moves.mid.inStart).toBeLessThan(t.startMasterBeat + 8 * 4 + 1)
    expect(t.moves.mid.outEnd).toBeLessThanOrEqual(t.lowSwapMasterBeat)
  })

  it('keeps the outgoing kick when its outro brings the kick back and the incoming break has none', () => {
    // Outgoing: 8 kickless bars of Postprime Break, then its outro kick for 8 more. Incoming: a 16-bar break with no low end.
    const out = buildRecord({
      id: 'out',
      introBeats: 16,
      sections: [
        { kind: 'drop', beats: 32 },
        { kind: 'break', beats: 32 },
        { kind: 'drop', beats: 64, prime: true },
        { kind: 'break', beats: 32 },
        // The outro kick is not labelled: it is simply what the record does after its Postprime Break.
        { kind: 'break', beats: 32 },
      ],
    })
    const outroFrom = 16 + 32 + 32 + 64 + 32
    for (let beat = outroFrom; beat < outroFrom + 32; beat++) {
      out.analysis.beatEnergy.low[beat] = 0.9
      for (let step = 0; step < 4; step++) out.analysis.lowPattern[beat * 4 + step] = 0.9 * KICK_PATTERNS[0][(beat * 4 + step) % 16]
    }
    const inc = withRunways('in', 64, 32)
    const breakFrom = 16 + 32
    for (let beat = breakFrom; beat < breakFrom + 64; beat++) {
      inc.analysis.beatEnergy.low[beat] = 0.01
      for (let step = 0; step < 4; step++) inc.analysis.lowPattern[beat * 4 + step] = 0.01 * (step === 0 ? 1 : 0.2)
    }
    // The outgoing break is just as empty down low.
    const outBreak = 16 + 32 + 32 + 64
    for (let beat = outBreak; beat < outBreak + 32; beat++) {
      out.analysis.beatEnergy.low[beat] = 0.01
      for (let step = 0; step < 4; step++) out.analysis.lowPattern[beat * 4 + step] = 0.01 * (step === 0 ? 1 : 0.2)
    }
    const { outgoing, incoming, t } = pair(out, inc)
    expectSound(t, outgoing, incoming)
    expect(t.endMasterBeat - t.startMasterBeat).toBe(64)
    // Two kickless bars do not "match": the shape of nothing is not a groove.
    for (let bar = 0; bar < 8; bar++) expect(t.barSimilarity[bar]).toBeLessThan(0.1)
    // The outgoing kick plays out to the incoming Prime Drop, and the incoming bass takes over on the drop.
    expect(downbeatOf(t)).toBe(t.endMasterBeat)
    for (let beat = t.startMasterBeat + 32; beat < t.endMasterBeat - 1; beat++) expect(bandGainsAt('low', t.moves.low, beat).out).toBe(1)
    // The mids stay with the outgoing kick until its last bar.
    expect(t.moves.mid.outStart).toBeGreaterThanOrEqual(t.endMasterBeat - 8)
    expect(t.rationale.join(' ')).toMatch(/Prime Drop downbeat: the incoming Preprime Break has no kick or bass/)
  })

  it('does not claim the low patterns are alike when nothing matches', () => {
    const out = withRunways('a', 64, 64)
    const inc = withRunways('b', 64, 64, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    for (let i = 0; i < inc.analysis.lowPattern.length; i++) inc.analysis.lowPattern[i] = i % 7 === 0 ? 0.15 : 0
    const { t } = pair(out, inc)
    const text = t.rationale.join(' ')
    if (Math.max(...t.barSimilarity) < 0.3) {
      expect(text).not.toMatch(/most alike/)
      expect(text).toMatch(/no good low-pattern match/)
    }
  })

  it("ends the window at the outgoing record's next Drop when its Postprime Break is shorter than the incoming runway", () => {
    // Outgoing: a 4-bar Postprime Break (a bridge), then hook 3, a Drop. Incoming: a 16-bar Preprime Break.
    const out = buildRecord({
      id: 'hiphop',
      introBeats: 16,
      sections: [
        { kind: 'drop', beats: 32 },
        { kind: 'break', beats: 32 },
        { kind: 'drop', beats: 32, prime: true },
        { kind: 'break', beats: 16 },
        { kind: 'drop', beats: 32 },
      ],
    })
    const { outgoing, incoming, t } = pair(out, withRunways('marathon', 64, 32))
    expectSound(t, outgoing, incoming)
    expect(t.endMasterBeat - t.startMasterBeat).toBe(16)
    expect(primeDropMasterBeat(incoming)).toBeGreaterThan(t.endMasterBeat)
    expect(t.rationale[0]).toMatch(/next Drop, where its Postprime Break ends/)
  })

  it('ends at the end of the outgoing audio when that comes before the incoming Prime Drop', () => {
    const { outgoing, incoming, t } = pair(withRunways('a', 32, 16), withRunways('b', 64, 32))
    expectSound(t, outgoing, incoming)
    expect(t.endMasterBeat).toBe(audioEndMasterBeat(outgoing))
    expect(t.endMasterBeat - t.startMasterBeat).toBe(16)
    expect(primeDropMasterBeat(incoming)).toBeGreaterThan(t.endMasterBeat)
  })

  it('avoids the first and last bar when the window allows, on a bar line', () => {
    for (const bars of [2, 3, 4, 5, 6, 8, 12, 16, 24, 32]) {
      const { outgoing, incoming, t } = pair(withRunways('a', 32, bars * 4), withRunways('b', 128, 32))
      expectSound(t, outgoing, incoming)
      expect(t.endMasterBeat - t.startMasterBeat).toBe(bars * 4)
      const offset = downbeatOf(t) - t.startMasterBeat
      expect(offset % 4).toBe(0)
      expect(offset).toBeGreaterThanOrEqual(4)
      expect(offset).toBeLessThanOrEqual((bars - 1) * 4)
      if (bars >= 8) expect(offset % 16).toBe(0)
    }
  })

  it('handles one-bar, sub-bar and zero-length windows', () => {
    for (const beats of [4, 3, 2, 1]) {
      const { outgoing, incoming, t } = pair(withRunways('a', 32, 32), withRunways('b', beats, 32))
      expectSound(t, outgoing, incoming)
      expect(t.endMasterBeat - t.startMasterBeat).toBe(beats)
      expect(t.lowSwapMasterBeat).toBe(t.startMasterBeat)
      expect(t.rationale.join(' ')).toMatch(/too short/)
    }
    // zero-length: the incoming Prime Drop sits right on its Preprime Break in master time
    const out = buildRecord(standardSpec('a'))
    const inc = buildRecord(standardSpec('b'))
    const outgoing = playOf(out, 0)
    const incoming = { ...playOf(inc, nextAnchorMasterBeat(outgoing)) }
    incoming.prime = { ...incoming.prime, primeDropBeat: incoming.prime.preprimeBreakBeat, mixInBeats: 0 }
    const t = planTransition({ id: 't', outgoing, incoming })
    expectSound(t, outgoing, incoming)
    expect(t.endMasterBeat).toBe(t.startMasterBeat)
    expect(t.barSimilarity).toEqual([])
    for (const band of BANDS) {
      expect(gainsAt(t.moves[band], t.startMasterBeat - 0.01)).toEqual({ out: 1, in: 0 })
      expect(gainsAt(t.moves[band], t.startMasterBeat)).toEqual({ out: 0, in: 1 })
    }
    expect(t.rationale.join(' ')).toMatch(/hard cut/)
  })

  it('works without analysis and with odd meters', () => {
    const out = buildRecord(standardSpec('a'))
    const inc = buildRecord(standardSpec('b'))
    const outgoing = playOf(out, 0)
    const incoming = playOf(inc, nextAnchorMasterBeat(outgoing))
    const blind = planTransition({ id: 't', outgoing, incoming })
    expectSound(blind, outgoing, incoming)
    expect(blind.barSimilarity).toEqual(new Array(8).fill(0))
    expect(downbeatOf(blind)).toBe(blind.startMasterBeat + 16)
    // the bar length the window was laid out in is part of the plan; 4 when nobody says otherwise
    expect(blind.beatsPerBar).toBe(4)
    expect(planTransition({ id: 't', outgoing, incoming, beatsPerBar: Number.NaN }).beatsPerBar).toBe(4)
    expect(planTransition({ id: 't', outgoing, incoming, beatsPerBar: 3.7 }).beatsPerBar).toBe(3)
    for (const beatsPerBar of [1, 2, 3, 5, 7]) {
      const t = planTransition({ id: 't', outgoing, incoming, outgoingAnalysis: out.analysis, incomingAnalysis: inc.analysis, beatsPerBar })
      expectSound(t, outgoing, incoming)
      expect((downbeatOf(t) - t.startMasterBeat) % beatsPerBar).toBe(0)
      expect(t.beatsPerBar).toBe(beatsPerBar)
      expect(t.barSimilarity).toHaveLength(Math.ceil((t.endMasterBeat - t.startMasterBeat) / beatsPerBar))
    }
  })

  it('holds its invariants over many random pairs', () => {
    const rng = seededRng(4242)
    for (let i = 0; i < 400; i++) {
      const out = buildRecord(randomSpec(`o${i}`, rng))
      const inc = buildRecord(randomSpec(`i${i}`, rng))
      const { outgoing, incoming, t } = pair(out, inc)
      expectSound(t, outgoing, incoming)
      expect(t.barSimilarity).toHaveLength(Math.ceil((t.endMasterBeat - t.startMasterBeat) / 4))
      expect((downbeatOf(t) - t.startMasterBeat) % 4).toBe(0)
      // deterministic
      expect(planTransition({ id: 't', outgoing, incoming, outgoingAnalysis: out.analysis, incomingAnalysis: inc.analysis, beatsPerBar: 4 })).toEqual(t)
    }
  })
})

describe('constrainMove', () => {
  const { outgoing, incoming, t } = pair(buildRecord(standardSpec('a')), buildRecord(standardSpec('b')))

  it('never produces an invalid move, whatever the patch', () => {
    const rng = seededRng(31337)
    const wild = (): number | undefined => {
      const roll = rng()
      if (roll < 0.25) return undefined
      if (roll < 0.3) return Number.NaN
      if (roll < 0.35) return Number.POSITIVE_INFINITY
      if (roll < 0.4) return -1e9
      return t.startMasterBeat - 20 + rng() * (t.endMasterBeat - t.startMasterBeat + 40)
    }
    let current = t
    for (let i = 0; i < 3000; i++) {
      const band = BANDS[randInt(rng, 0, 2)]
      const patch: Partial<BandMove> = {}
      for (const key of ['outStart', 'outEnd', 'inStart', 'inEnd'] as const) {
        const v = wild()
        if (v !== undefined) patch[key] = v
      }
      const move = constrainMove(current, band, patch)
      expect(isValidMove(current, band, move)).toBe(true)
      expect(move.edited).toBe(true)
      current = applyMoveEdit(current, band, patch)
      expectSound(current, outgoing, incoming)
    }
  })

  it('lets the dragged edge win and pushes the one in its way', () => {
    const s = t.startMasterBeat
    const high = constrainMove(t, 'high', { inStart: s + 30 })
    expect(high.inStart).toBe(s + 30)
    expect(high.inEnd).toBe(s + 30)
    const high2 = constrainMove(t, 'high', { outEnd: s + 1 })
    expect(high2.outEnd).toBe(s + 1)
    expect(high2.outStart).toBe(s + 1)
    // dragging the incoming low earlier drags the outgoing low out of its way
    const low = constrainMove(t, 'low', { inStart: s + 4 })
    expect(low.inStart).toBe(s + 4)
    expect(low.outEnd).toBe(s + 4)
    expect(low.outStart).toBeLessThanOrEqual(s + 4)
    // dragging the outgoing low later pushes the incoming low
    const low2 = constrainMove(t, 'low', { outEnd: s + 28 })
    expect(low2.outEnd).toBe(s + 28)
    expect(low2.inStart).toBe(s + 28)
    expect(low2.inEnd).toBeGreaterThanOrEqual(s + 28)
    // a valid patch is taken as-is and values are clamped to the window
    expect(constrainMove(t, 'mid', { outStart: s + 2, outEnd: s + 6 })).toMatchObject({ outStart: s + 2, outEnd: s + 6 })
    expect(constrainMove(t, 'mid', { inStart: -5, outEnd: 1e9 })).toMatchObject({ inStart: s, outEnd: t.endMasterBeat })
  })

  it('applyMoveEdit moves the swap marker with the low band only', () => {
    const edited = applyMoveEdit(t, 'low', { outEnd: t.startMasterBeat + 8, inStart: t.startMasterBeat + 8 })
    expect(edited.lowSwapMasterBeat).toBe(t.startMasterBeat + 8)
    expect(applyMoveEdit(t, 'high', { inEnd: t.startMasterBeat + 8 }).lowSwapMasterBeat).toBe(t.lowSwapMasterBeat)
    expect(t.moves.low.edited).toBeUndefined()
  })
})

describe('replanTransition', () => {
  it('recomputes only the moves no human has touched', () => {
    const out = buildRecord(standardSpec('a'))
    const inc = buildRecord(standardSpec('b'))
    const { outgoing, incoming, t } = pair(out, inc)
    const edited = applyMoveEdit(t, 'high', { inEnd: t.startMasterBeat + 4 })
    const scrambled: Transition = { ...edited, moves: { ...edited.moves, mid: { outStart: 0, outEnd: 0, inStart: 0, inEnd: 0 } } }
    const input = { outgoing, incoming, outgoingAnalysis: out.analysis, incomingAnalysis: inc.analysis, beatsPerBar: 4 }
    const replanned = replanTransition(scrambled, input)
    expect(replanned.id).toBe(t.id)
    expect(replanned.moves.high).toEqual(edited.moves.high)
    expect(replanned.moves.mid).toEqual(t.moves.mid)
    expect(replanned.moves.low).toEqual(t.moves.low)
    expect(replanned.lowSwapMasterBeat).toBe(t.lowSwapMasterBeat)
    expectSound(replanned, outgoing, incoming)

    // an edited low keeps its swap, and edited moves are re-fitted when the window shrinks
    const lowEdited = applyMoveEdit(t, 'low', { outEnd: t.startMasterBeat + 28, inStart: t.startMasterBeat + 28 })
    const shorter = { ...incoming, prime: { ...incoming.prime, primeDropBeat: incoming.prime.preprimeBreakBeat + 16, mixInBeats: 16 } }
    const refit = replanTransition(lowEdited, { ...input, incoming: shorter })
    expect(refit.endMasterBeat).toBe(t.startMasterBeat + 16)
    expectSound(refit, outgoing, shorter)
    expect(refit.moves.low.edited).toBe(true)
    expect(refit.lowSwapMasterBeat).toBe(refit.moves.low.outEnd)

    // the bar length follows the re-plan's input, not the transition being replaced
    expect(replanned.beatsPerBar).toBe(4)
    expect(replanTransition(t, { ...input, beatsPerBar: 3 }).beatsPerBar).toBe(3)
  })
})

describe('planTransition: keys that clash', () => {
  function keyed(id: string, tonic: number): BuiltRecord {
    const sections: SectionSpec[] = [
      { kind: 'drop', beats: 32 },
      { kind: 'break', beats: 64 },
      { kind: 'drop', beats: 64, prime: true },
      { kind: 'break', beats: 64 },
    ]
    return buildRecord({ id, introBeats: 16, sections, tonic, mode: 'minor', keyConfidence: 0.9 })
  }

  it('keeps the long high blend for keys that agree', () => {
    const { t } = pair(keyed('a', 9), keyed('b', 9))
    expect(t.moves.high.inStart).toBe(t.startMasterBeat)
    expect(t.rationale.join(' ')).not.toMatch(/clash/)
  })

  it('lets mids and highs of clashing keys overlap for two bars at most, and says why', () => {
    // A minor (8A) into E-flat minor (2A): six steps round the wheel.
    const { t, outgoing, incoming } = pair(keyed('a', 9), keyed('b', 3))
    expectSound(t, outgoing, incoming)
    for (const band of ['mid', 'high'] as const) {
      const move = t.moves[band]
      const overlap = Math.min(move.outEnd, move.inEnd) - Math.max(move.outStart, move.inStart)
      expect(overlap).toBeLessThanOrEqual(2 * 4)
      // Before the incoming band opens, the outgoing one is still fully up: nothing is left without sound.
      expect(move.inStart).toBeGreaterThanOrEqual(move.outStart)
    }
    expect(t.rationale.join(' ')).toMatch(/Keys clash \(8A → 2A/)
  })
})
