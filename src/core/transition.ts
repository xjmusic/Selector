/**
 * Choreography of the mix from one record into the next (README 9e, 9f, 9i).
 *
 * The window opens on the outgoing Postprime Break (== the incoming Preprime
 * Break) and must be over by the incoming Prime Drop, which plays solo. Inside
 * it the three bands change hands separately, the less forgiving the band the
 * shorter the time both records share it: lows never, mids for about a bar,
 * highs for as long as the window allows.
 */
import { BANDS } from '@shared/types'
import type { Band, BandMove, Play, RecordAnalysis, Transition, TransitionId } from '@shared/types'
import { clamp, formatBars, formatBeats, formatScore } from './format'
import { BARS_PER_PHRASE } from './grid'
import { camelotOf, describeCamelotMove, harmonicCompatibility } from './harmony'
import { barSimilarity, lowPresence } from './similarity'
import { audioEndMasterBeat, mixOutEndMasterBeat, primeDropMasterBeat } from './timeline'

/** Extra score for putting the low swap on a 4-bar phrase boundary, on the 0..1 similarity scale. */
export const PHRASE_BONUS = 0.15
/** Mild pull towards the middle of the window, so ties do not resolve to its edges. */
const CENTRE_PULL = 0.05
/** Longest high-band fade, in bars; beyond this a fade stops sounding like a blend and starts sounding like a leak. */
const MAX_HIGH_FADE_BARS = 8
/**
 * Length, in beats, of each half of the low hand-over: the outgoing bass closes
 * over this long, then the incoming bass opens over this long and is fully up
 * exactly on the downbeat. An eighth of a beat is about 60 ms at 126 BPM:
 * several cycles of the lowest notes, so the fade does not click, yet all of it
 * sits in the tail of the outgoing record's last kick, so no kick goes missing.
 */
export const LOW_HANDOVER_BEATS = 0.125
/**
 * Below this key compatibility (harmonicCompatibility, 0..1) the two records
 * clash: blended for long over their breaks, which is where the pads and
 * chords are, the clash is what the floor hears. The mids and highs then
 * change hands quickly instead of blending, like a DJ who cuts a clashing
 * record in rather than riding it in over sixteen bars.
 */
export const KEY_CLASH_BELOW = 0.5
/** Longest the mids and highs of two clashing records sound together, in bars. */
export const CLASH_OVERLAP_BARS = 2

// --- fade laws -----------------------------------------------------------------

/**
 * Shape of a fade between its two corner points. The corner points of a
 * BandMove are what the human sees and drags, in beats; the law says how the
 * gain travels between them, and is the same function for the engine's
 * automation and for the curves drawn on the timeline.
 *
 * - `linear`       straight line (kept for tests and tools; no band uses it).
 * - `equal-power`  quarter sine: in² + out² = 1, so two unrelated signals
 *                  crossing over keep their summed power. A linear crossfade
 *                  dips 3 dB in the middle.
 * - `smooth`       raised cosine: no corners at either end, for fades so short
 *                  that a corner would be heard as a click.
 */
export type FadeLaw = 'linear' | 'equal-power' | 'smooth'

/**
 * The law each band fades by. Mids and highs of two records overlap, so they
 * cross at equal power. Lows never overlap (README 9i); their fades are a
 * fraction of a beat and only have to be click-free.
 */
export function fadeLawOf(band: Band): FadeLaw {
  return band === 'low' ? 'smooth' : 'equal-power'
}

/**
 * Gain of a fade-in at `progress` 0..1 (clamped). A fade-out by the same law is
 * `fadeGain(law, 1 - progress)`. Exactly 0 at 0 and exactly 1 at 1 for every law.
 */
export function fadeGain(law: FadeLaw, progress: number): number {
  if (!(progress > 0)) return 0
  if (progress >= 1) return 1
  if (law === 'equal-power') return Math.sin((progress * Math.PI) / 2)
  if (law === 'smooth') return 0.5 - 0.5 * Math.cos(progress * Math.PI)
  return progress
}

export interface TransitionInput {
  id: TransitionId
  outgoing: Play
  incoming: Play
  outgoingAnalysis?: RecordAnalysis | null
  incomingAnalysis?: RecordAnalysis | null
  /** Bar length used to lay out the window (the incoming record's meter); defaults to 4. */
  beatsPerBar?: number
}

interface Window {
  start: number
  end: number
  beatsPerBar: number
}

function windowOf(input: TransitionInput): Window {
  const start = input.incoming.anchorMasterBeat
  // The outgoing side ends at its next Drop when one follows the Postprime Break, else at the end of its audio.
  const hardEnd = Math.min(primeDropMasterBeat(input.incoming), mixOutEndMasterBeat(input.outgoing))
  const bpb = input.beatsPerBar
  return {
    start,
    end: Math.max(start, hardEnd),
    beatsPerBar: bpb !== undefined && Number.isFinite(bpb) && bpb >= 1 ? Math.floor(bpb) : 4,
  }
}

interface SwapChoice {
  /** Bar boundary index counted from the window start; `barCount` means the window end (the incoming Prime Drop). */
  bar: number
  similarityAround: number
  onPhrase: boolean
  /** False when the window is too short to keep the swap out of its first and last bar. */
  interior: boolean
  /** Bars' worth of low end the floor loses with the swap here, against the best spot (0 = none lost). */
  lowLost: number
  /** The swap sits where it does to keep the low end (kick and bass) going, not for the pattern match. */
  forLowEnd: boolean
}

/**
 * Cost, on the similarity scale, of one bar in which the floor hears no low end because the swap came too early
 * (the outgoing kick still to come is cut) or too late (the incoming bass is held back). Larger than the phrase
 * bonus: a missing kick is worse than a swap off the 4-bar grid.
 */
export const LOW_LOSS_COST = 0.25
/** Below this similarity the patterns do not really match anywhere, and the rationale does not claim they do. */
export const POOR_MATCH_BELOW = 0.3

/**
 * Picks the bar line for the low swap. Before the swap the floor hears the outgoing record's low end, after it
 * the incoming one's, so the first concern is where both records actually have kick and bass (`presence`): the
 * swap must not cut an outgoing kick that is still to come, nor wait while the incoming bass is already there.
 * Among spots that keep the low end equally well, it prefers the most alike low patterns, phrase boundaries, and
 * keeping clear of the first and last bar. When the incoming break has no low end at all, that puts the swap on
 * the incoming Prime Drop downbeat (the window end).
 */
function chooseLowSwap(window: Window, similarity: readonly number[], presence?: { out: readonly number[]; in: readonly number[] }): SwapChoice {
  const length = window.end - window.start
  const barCount = similarity.length
  const lastInterior = Math.floor((length - window.beatsPerBar) / window.beatsPerBar)
  const around = (bar: number): number => {
    const before = bar > 0 ? similarity[bar - 1] : undefined
    const after = bar < similarity.length ? similarity[bar] : undefined
    if (before !== undefined && after !== undefined) return (before + after) / 2
    return before ?? after ?? 0
  }
  // Low end the floor hears with the swap at bar line `bar`: outgoing bars before it, incoming bars from it on.
  const heard = (bar: number): number => {
    if (!presence) return 0
    let sum = 0
    for (let i = 0; i < barCount; i++) sum += i < bar ? (presence.out[i] ?? 0) : (presence.in[i] ?? 0)
    return sum
  }
  if (lastInterior < 1) {
    // Under two bars there is no interior bar line. Swapping at the very start gives the incoming
    // lows the whole window to settle before its Prime Drop.
    return { bar: 0, similarityAround: around(0), onPhrase: false, interior: false, lowLost: 0, forLowEnd: false }
  }
  const candidates: number[] = []
  for (let bar = 1; bar <= lastInterior; bar++) candidates.push(bar)
  // The window end is a candidate only when the analysis can say the incoming break has no low end to swap to:
  // without it the swap stays clear of the Prime Drop as before.
  const endsOnBarLine = Math.abs(barCount * window.beatsPerBar - length) < 1e-6
  // It is the edge of the window, so it is taken only when it keeps clearly more low end than any interior bar line.
  if (presence && endsOnBarLine && barCount > lastInterior && heard(barCount) >= Math.max(...candidates.map(heard)) + 0.5) candidates.push(barCount)
  const best = Math.max(...candidates.map(heard))
  const centre = (lastInterior + 1) / 2
  let chosen: SwapChoice | undefined
  let bestScore = -Infinity
  let bestForPattern = -Infinity
  let patternBar = candidates[0]
  for (const bar of candidates) {
    const onPhrase = bar % BARS_PER_PHRASE === 0 && bar < barCount
    const similarityAround = around(bar)
    const lowLost = best - heard(bar)
    const patternScore = similarityAround + (onPhrase ? PHRASE_BONUS : 0) - (CENTRE_PULL * Math.abs(Math.min(bar, lastInterior) - centre)) / Math.max(1, centre)
    if (patternScore > bestForPattern + 1e-12) {
      bestForPattern = patternScore
      patternBar = bar
    }
    const score = patternScore - LOW_LOSS_COST * lowLost
    if (score > bestScore + 1e-12) {
      bestScore = score
      chosen = { bar, similarityAround, onPhrase, interior: true, lowLost, forLowEnd: false }
    }
  }
  const result = chosen as SwapChoice
  // Worth saying only when the low end moved the swap: the pattern alone would have put it somewhere that loses a kick.
  result.forLowEnd = Boolean(presence) && patternBar !== result.bar && best - heard(patternBar) >= 0.5
  return result
}

const formatHandover = (beats: number): string => (beats === 0.125 ? 'an eighth of a beat' : `${beats} of a beat`)

function describeSwap(choice: SwapChoice, similarity: readonly number[], measured: boolean, cutShort: boolean): string {
  const atEnd = choice.bar === similarity.length && choice.bar > 0
  const position =
    choice.bar === 0 ? 'the very start of the transition' : atEnd ? (cutShort ? 'the end of the transition window' : 'the incoming Prime Drop downbeat') : `bar line ${choice.bar} of ${similarity.length}`
  if (!choice.interior) {
    return `Low swap at ${position}: the window is too short to keep the swap clear of its first and last bar.`
  }
  const phrase = choice.onPhrase && !atEnd ? ', a 4-bar phrase boundary' : ''
  if (!measured) return `Low swap at ${position}${phrase}: no low-pattern analysis to compare, so it sits on a phrase boundary near the middle.`
  if (atEnd) {
    return `Low swap at ${position}: the incoming Preprime Break has no kick or bass to hand over to earlier, so the outgoing record keeps its low end until ${cutShort ? 'the window ends' : 'the drop'}.`
  }
  if (choice.forLowEnd) {
    return `Low swap at ${position}${phrase}: placed so the low end never drops out (the outgoing kick and bass play up to here, the incoming ones from here on); low-pattern similarity there ${formatScore(choice.similarityAround)}.`
  }
  if (choice.similarityAround < POOR_MATCH_BELOW) {
    return `Low swap at ${position}${phrase}: no good low-pattern match anywhere in the window (similarity ${formatScore(choice.similarityAround)}), so it is the shortest possible swap, on the bar line.`
  }
  return `Low swap at ${position}${phrase}: the low patterns around it are the most alike (similarity ${formatScore(choice.similarityAround)}).`
}

/**
 * Plans the transition from `outgoing` into `incoming`. Pure: the same input
 * always yields the same plan.
 */
export function planTransition(input: TransitionInput): Transition {
  const window = windowOf(input)
  const { start, end, beatsPerBar } = window
  const length = end - start
  const rationale: string[] = []

  const similarity = barSimilarity({
    outgoing: input.outgoingAnalysis ?? undefined,
    outgoingBeat: input.outgoing.prime.postprimeBreakBeat,
    incoming: input.incomingAnalysis ?? undefined,
    incomingBeat: input.incoming.prime.preprimeBreakBeat,
    windowBeats: length,
    beatsPerBar,
    weightByLowEnergy: true,
  })
  const base = { id: input.id, fromPlayId: input.outgoing.id, toPlayId: input.incoming.id, startMasterBeat: start, endMasterBeat: end, beatsPerBar }

  if (length <= 0) {
    const cut: BandMove = { outStart: start, outEnd: start, inStart: start, inEnd: start }
    return {
      ...base,
      moves: { low: { ...cut }, mid: { ...cut }, high: { ...cut } },
      lowSwapMasterBeat: start,
      barSimilarity: [],
      rationale: ['No room to overlap the two records: a hard cut on the incoming Preprime Break.'],
    }
  }

  const cutShort = mixOutEndMasterBeat(input.outgoing) < primeDropMasterBeat(input.incoming)
  const beforeNextDrop = cutShort && mixOutEndMasterBeat(input.outgoing) < audioEndMasterBeat(input.outgoing)
  rationale.push(
    `Transition window of ${formatBars(length / beatsPerBar)}, from the outgoing Postprime Break to ${
      beforeNextDrop
        ? "the outgoing record's next Drop, where its Postprime Break ends (before the incoming Prime Drop): the incoming Preprime Break then plays on alone"
        : cutShort
          ? 'the end of the outgoing audio (before the incoming Prime Drop)'
          : 'the incoming Prime Drop, which plays solo'
    }.`,
  )

  // Low: never both at once, and never neither for longer than the tail of one kick. The hand-over is
  // tucked in just ahead of the chosen bar line: the outgoing record keeps every kick up to the last beat
  // of the bar, its bass closes in that kick's tail, and the incoming bass is fully open on the downbeat,
  // so the incoming record owns the kick on the 1 and no beat is left without one.
  const measured = Boolean(input.outgoingAnalysis && input.incomingAnalysis)
  const presence =
    input.outgoingAnalysis && input.incomingAnalysis
      ? {
          out: lowPresence(input.outgoingAnalysis, input.outgoing.prime.postprimeBreakBeat, similarity.length, beatsPerBar),
          in: lowPresence(input.incomingAnalysis, input.incoming.prime.preprimeBreakBeat, similarity.length, beatsPerBar),
        }
      : undefined
  const choice = chooseLowSwap(window, similarity, presence)
  const downbeat = start + choice.bar * beatsPerBar
  // On the very first beat of the window there is no "just ahead": the incoming audio starts there, so it is a cut.
  const handover = choice.bar > 0 ? LOW_HANDOVER_BEATS : 0
  const swap = downbeat - handover
  const low: BandMove = { outStart: swap - handover, outEnd: swap, inStart: swap, inEnd: downbeat }
  rationale.push(describeSwap(choice, similarity, measured, cutShort))
  rationale.push(
    handover > 0
      ? `Low: the outgoing bass closes over ${formatHandover(handover)} in the tail of its last kick and the incoming bass opens over the same span right after it, fully up on the downbeat, so the two basses are never heard together and no kick is missing.`
      : 'Low: a cut on the first beat of the window: the incoming bass takes over with its first kick, so the two basses are never heard together.',
  )

  // Mid: a crossfade about a bar long, centred on the last phrase boundary before the low swap, or on the swap itself.
  const phraseBefore = Math.floor((choice.bar - 1) / BARS_PER_PHRASE) * BARS_PER_PHRASE
  // A swap placed to keep the low end going sits late, often under an outgoing kick that is still playing: the mids
  // then follow it within the last bar, so that kick is not left without its body for a phrase.
  const swapAtEnd = choice.bar === similarity.length
  const pivotBar = (swapAtEnd || choice.forLowEnd) && choice.bar >= 2 ? choice.bar - 1 : choice.interior && phraseBefore >= 1 ? phraseBefore : choice.bar
  const pivot = start + pivotBar * beatsPerBar
  const half = Math.max(1, Math.floor(beatsPerBar / 2))
  const midFrom = clamp(pivot - half, start, end)
  const midTo = clamp(Math.max(pivot + half, midFrom + Math.min(2 * half, length)), start, end)
  const mid: BandMove = { outStart: midFrom, outEnd: midTo, inStart: midFrom, inEnd: midTo }
  rationale.push(
    `Mid: equal-power crossfade over ${formatBeats(midTo - midFrom)} around ${pivotBar === choice.bar ? 'the low swap' : pivotBar === choice.bar - 1 && pivotBar !== phraseBefore ? `bar line ${pivotBar}, the bar before the low swap` : `bar line ${pivotBar}, the phrase boundary before the low swap`}, keeping the overlap brief.`,
  )

  // High: the forgiving band. Incoming highs arrive first and slowly; outgoing highs are the last thing to leave.
  const clash = keyClash(input)
  if (clash) {
    // Keys that clash: the highs change hands around the same point as the mids, so the two keys share the air briefly.
    const span = Math.min(length, CLASH_OVERLAP_BARS * beatsPerBar)
    const from = clamp(pivot - span / 2, start, Math.max(start, end - span))
    const high: BandMove = { outStart: from, outEnd: from + span, inStart: from, inEnd: from + span }
    rationale.push(
      `Keys clash (${clash.move}, harmony ${formatScore(clash.harmony)}): instead of a long blend over the breaks, where the pads and chords are, the highs cross over ${formatBars(span / beatsPerBar)} with the mids, so the two keys are heard together only briefly.`,
    )
    return { ...base, moves: { low, mid, high }, lowSwapMasterBeat: swap, barSimilarity: similarity, rationale }
  }
  const halfWindowBars = Math.max(1, Math.round(length / 2 / beatsPerBar))
  const highSpan = Math.min(length, Math.min(MAX_HIGH_FADE_BARS, halfWindowBars) * beatsPerBar)
  const high: BandMove = { outStart: end - highSpan, outEnd: end, inStart: start, inEnd: start + highSpan }
  rationale.push(
    `High: incoming fades in over the first ${formatBars(highSpan / beatsPerBar)}, outgoing fades out over the last ${formatBars(highSpan / beatsPerBar)}; highs blend the most forgivingly.`,
  )

  return { ...base, moves: { low, mid, high }, lowSwapMasterBeat: swap, barSimilarity: similarity, rationale }
}

/** The two records' keys when they clash (see KEY_CLASH_BELOW); undefined when they agree or either key is unknown. */
function keyClash(input: TransitionInput): { harmony: number; move: string } | undefined {
  const out = input.outgoingAnalysis?.key
  const inc = input.incomingAnalysis?.key
  if (!out || !inc) return undefined
  const harmony = harmonicCompatibility(out, inc)
  if (!(harmony < KEY_CLASH_BELOW)) return undefined
  const from = camelotOf(out.tonic, out.mode)
  const to = camelotOf(inc.tonic, inc.mode)
  return { harmony, move: `${from} → ${to}, ${describeCamelotMove(from, to)}` }
}

/** Progress 0..1 of a ramp: 0 before `from`, 1 from `to` on. A zero-length ramp is a step at that beat. */
function progressOf(from: number, to: number, beat: number): number {
  if (beat >= to) return 1
  if (beat <= from) return 0
  return (beat - from) / (to - from)
}

/**
 * Gains of one band at `masterBeat`: `out` for the outgoing record, `in` for
 * the incoming one, along straight lines between the corner points unless a
 * `law` is given. What is heard is `bandGainsAt`.
 */
export function gainsAt(move: BandMove, masterBeat: number, law: FadeLaw = 'linear'): { out: number; in: number } {
  return {
    // The fade-out is the mirror image of the fade-in, so an equal-power pair sums to constant power.
    out: fadeGain(law, 1 - progressOf(move.outStart, move.outEnd, masterBeat)),
    in: fadeGain(law, progressOf(move.inStart, move.inEnd, masterBeat)),
  }
}

/** Gains of `band` at `masterBeat` as the engine plays them: the move's corner points joined by the band's fade law. */
export function bandGainsAt(band: Band, move: BandMove, masterBeat: number): { out: number; in: number } {
  return gainsAt(move, masterBeat, fadeLawOf(band))
}

type MoveKey = 'outStart' | 'outEnd' | 'inStart' | 'inEnd'
const MOVE_KEYS: readonly MoveKey[] = ['outStart', 'outEnd', 'inStart', 'inEnd']

/**
 * Applies a human edit to one band's move and returns the nearest valid move:
 * every point inside the window, each ramp ordered, and for the Low band the
 * outgoing fade finished before the incoming one begins. The edge being
 * dragged wins; the edge in its way is pushed along.
 */
export function constrainMove(
  transition: Pick<Transition, 'startMasterBeat' | 'endMasterBeat' | 'moves'>,
  band: Band,
  patch: Partial<BandMove>,
): BandMove {
  const lo = transition.startMasterBeat
  const hi = Math.max(lo, transition.endMasterBeat)
  const current = transition.moves[band]
  const touched = (key: MoveKey): boolean => {
    const value = patch[key]
    return typeof value === 'number' && Number.isFinite(value)
  }
  const value = (key: MoveKey): number => {
    const raw = touched(key) ? (patch[key] as number) : current[key]
    return clamp(Number.isFinite(raw) ? raw : lo, lo, hi)
  }
  const move = { outStart: value('outStart'), outEnd: value('outEnd'), inStart: value('inStart'), inEnd: value('inEnd') }

  const order = (startKey: 'outStart' | 'inStart', endKey: 'outEnd' | 'inEnd'): void => {
    if (move[startKey] <= move[endKey]) return
    if (touched(endKey) && !touched(startKey)) move[startKey] = move[endKey]
    else move[endKey] = move[startKey]
  }
  order('outStart', 'outEnd')
  order('inStart', 'inEnd')

  if (band === 'low' && move.outEnd > move.inStart) {
    const outTouched = touched('outStart') || touched('outEnd')
    const inTouched = touched('inStart') || touched('inEnd')
    if (inTouched && !outTouched) {
      move.outEnd = move.inStart
      move.outStart = Math.min(move.outStart, move.outEnd)
    } else {
      move.inStart = move.outEnd
      move.inEnd = Math.max(move.inEnd, move.inStart)
    }
  }
  return { ...move, edited: true }
}

/** True when a move satisfies every invariant `constrainMove` enforces. */
export function isValidMove(
  transition: Pick<Transition, 'startMasterBeat' | 'endMasterBeat'>,
  band: Band,
  move: BandMove,
): boolean {
  const inside = MOVE_KEYS.every(
    (key) => Number.isFinite(move[key]) && move[key] >= transition.startMasterBeat && move[key] <= transition.endMasterBeat,
  )
  const ordered = move.outStart <= move.outEnd && move.inStart <= move.inEnd
  return inside && ordered && (band !== 'low' || move.outEnd <= move.inStart)
}

/** Returns the transition with one band's move edited by a human (see `constrainMove`). */
export function applyMoveEdit(transition: Transition, band: Band, patch: Partial<BandMove>): Transition {
  const move = constrainMove(transition, band, patch)
  return {
    ...transition,
    moves: { ...transition.moves, [band]: move },
    // The swap marker follows the hand: it is where the outgoing bass is finally gone.
    lowSwapMasterBeat: band === 'low' ? move.outEnd : transition.lowSwapMasterBeat,
  }
}

/**
 * Re-plans a transition (e.g. after fresh analysis arrives) while leaving every
 * move a human has edited where they put it, re-fitted to the new window.
 */
export function replanTransition(transition: Transition, input: Omit<TransitionInput, 'id'>): Transition {
  const fresh = planTransition({ ...input, id: transition.id })
  const moves = { ...fresh.moves }
  const rationale = [...fresh.rationale]
  for (const band of BANDS) {
    const previous = transition.moves[band]
    if (!previous.edited) continue
    moves[band] = constrainMove({ ...fresh, moves: transition.moves }, band, {})
    rationale.push(`${band[0].toUpperCase()}${band.slice(1)} move kept where it was placed by hand.`)
  }
  return {
    ...fresh,
    moves,
    lowSwapMasterBeat: transition.moves.low.edited ? moves.low.outEnd : fresh.lowSwapMasterBeat,
    rationale,
  }
}

// --- a late incoming deck -------------------------------------------------------

/** A late record still gets at least this long a blend when the outgoing audio allows it. */
export const MIN_LATE_WINDOW_BEATS = 4
/** Fade-in of a late record that has nothing left to blend with. */
export const LATE_FADE_IN_BEATS = 1

/**
 * The transition as it can still be played when the incoming deck only came on
 * at `joinBeat`, after the planned start. The planned choreography is kept and
 * compressed into what is left of the window (order of the moves, and with it
 * "never two basses at once", survives a monotone remap).
 *
 * `blendUntilMasterBeat` is where the blend has to be over at the latest: the
 * end of the audio that is really being mixed out of, and never later than the
 * incoming Prime Drop, which plays solo (README 9e). The caller that knows the
 * two plays works it out (see `SessionPlanner.delayTransition`). If almost
 * nothing of the planned window is left, the moves are given up to
 * MIN_LATE_WINDOW_BEATS, but only as far as that limit. If the deck joins at or
 * after the limit there is nothing left to blend: the outgoing record is cut
 * on the join and the incoming one fades in on its own.
 *
 * `startMasterBeat` stays the planned one (it is the incoming anchor, README
 * 9f, and bars are counted from it); `endMasterBeat` is where the moves now
 * end. The result carries `delayed`, so later edits and resets know the floor
 * under its moves. Delaying a transition that already is delayed re-times it
 * from its current moves.
 */
export function delayTransition(transition: Transition, joinBeat: number, blendUntilMasterBeat: number): Transition {
  const { startMasterBeat: start, endMasterBeat: end } = transition
  if (!(joinBeat > start)) return transition
  const delayed = { joinMasterBeat: joinBeat, blendUntilMasterBeat }

  if (joinBeat >= blendUntilMasterBeat) {
    const fadeEnd = joinBeat + LATE_FADE_IN_BEATS
    const moves = mapMoves(transition, () => ({ outStart: joinBeat, outEnd: joinBeat, inStart: joinBeat, inEnd: fadeEnd }))
    return {
      ...transition,
      moves,
      endMasterBeat: fadeEnd,
      lowSwapMasterBeat: joinBeat,
      delayed,
      rationale: [
        ...transition.rationale,
        `Delayed: the incoming record was only ready on master beat ${joinBeat.toFixed(1)}, after the point where the blend had to be over (the end of the outgoing audio or its own Prime Drop), so the outgoing record is cut there and it fades in on its own over ${LATE_FADE_IN_BEATS} beat.`,
      ],
    }
  }

  const newEnd = Math.min(blendUntilMasterBeat, Math.max(end, joinBeat + MIN_LATE_WINDOW_BEATS))
  const span = end - start
  const scale = span > 0 ? (newEnd - joinBeat) / span : 0
  const map = (beat: number): number => joinBeat + (Math.min(end, Math.max(start, beat)) - start) * scale
  const moves = mapMoves(transition, (move) => ({
    outStart: map(move.outStart),
    outEnd: map(move.outEnd),
    inStart: map(move.inStart),
    inEnd: map(move.inEnd),
  }))
  // A squeezed window puts the low swap anywhere; put it back on a kick, unless a human chose the spot.
  if (!transition.moves.low.edited) moves.low = reseatLowHandover(moves.low.inEnd, joinBeat, newEnd, start, transition.beatsPerBar) ?? moves.low
  return {
    ...transition,
    moves,
    endMasterBeat: newEnd,
    lowSwapMasterBeat: moves.low.outEnd,
    delayed,
    rationale: [
      ...transition.rationale,
      `Delayed: the incoming record was only ready on master beat ${joinBeat.toFixed(1)} (${(joinBeat - start).toFixed(1)} beats late), so the planned moves were compressed into the ${(newEnd - joinBeat).toFixed(1)} beats up to master beat ${newEnd.toFixed(1)}.`,
    ],
  }
}

/**
 * The low hand-over of a re-timed transition, moved to the kick nearest to
 * where the squeeze put it: a bar line (counted from `start`) when one is
 * within two beats, else a whole beat. Undefined when no whole beat is left
 * between `from` and `to`; the squeezed move is then as good as it gets.
 */
function reseatLowHandover(wanted: number, from: number, to: number, start: number, beatsPerBar: number): BandMove | undefined {
  const firstBeat = Math.ceil(from - 1e-9)
  const lastBeat = Math.floor(to + 1e-9)
  if (lastBeat < firstBeat) return undefined
  let beat = clamp(Math.round(wanted), firstBeat, lastBeat)
  const bars = (wanted - start) / beatsPerBar
  for (const bar of [Math.round(bars), Math.floor(bars), Math.ceil(bars)]) {
    const line = start + bar * beatsPerBar
    if (line >= firstBeat && line <= lastBeat && Math.abs(line - wanted) <= 2) {
      beat = line
      break
    }
  }
  // With no room ahead of that beat for the two short fades, the incoming bass takes over with a cut on the kick.
  const handover = beat - 2 * LOW_HANDOVER_BEATS >= from ? LOW_HANDOVER_BEATS : 0
  return { outStart: beat - 2 * handover, outEnd: beat - handover, inStart: beat - handover, inEnd: beat }
}

function mapMoves(transition: Transition, remap: (move: BandMove) => BandMove): Transition['moves'] {
  const moves = { ...transition.moves }
  for (const band of BANDS) {
    const source = transition.moves[band]
    moves[band] = { ...remap(source), ...(source.edited ? { edited: true } : {}) }
  }
  return moves
}
