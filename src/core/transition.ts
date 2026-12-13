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
import { barSimilarity } from './similarity'
import { audioEndMasterBeat, primeDropMasterBeat } from './timeline'

/** Extra score for putting the low swap on a 4-bar phrase boundary, on the 0..1 similarity scale. */
export const PHRASE_BONUS = 0.15
/** Mild pull towards the middle of the window, so ties do not resolve to its edges. */
const CENTRE_PULL = 0.05
/** Longest high-band fade, in bars; beyond this a fade stops sounding like a blend and starts sounding like a leak. */
const MAX_HIGH_FADE_BARS = 8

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
  const hardEnd = Math.min(primeDropMasterBeat(input.incoming), audioEndMasterBeat(input.outgoing))
  const bpb = input.beatsPerBar
  return {
    start,
    end: Math.max(start, hardEnd),
    beatsPerBar: bpb !== undefined && Number.isFinite(bpb) && bpb >= 1 ? Math.floor(bpb) : 4,
  }
}

interface SwapChoice {
  /** Bar boundary index counted from the window start. */
  bar: number
  similarityAround: number
  onPhrase: boolean
  /** False when the window is too short to keep the swap out of its first and last bar. */
  interior: boolean
}

/**
 * Picks the bar line for the low swap: the boundary whose neighbouring bars
 * have the most alike low patterns, preferring phrase boundaries and keeping
 * clear of the first and last bar when there is room.
 */
function chooseLowSwap(window: Window, similarity: readonly number[]): SwapChoice {
  const length = window.end - window.start
  const lastInterior = Math.floor((length - window.beatsPerBar) / window.beatsPerBar)
  const around = (bar: number): number => {
    const before = bar > 0 ? similarity[bar - 1] : undefined
    const after = bar < similarity.length ? similarity[bar] : undefined
    if (before !== undefined && after !== undefined) return (before + after) / 2
    return before ?? after ?? 0
  }
  if (lastInterior < 1) {
    // Under two bars there is no interior bar line. Swapping at the very start gives the incoming
    // lows the whole window to settle before its Prime Drop.
    return { bar: 0, similarityAround: around(0), onPhrase: false, interior: false }
  }
  const centre = (lastInterior + 1) / 2
  let best: SwapChoice | undefined
  let bestScore = -Infinity
  for (let bar = 1; bar <= lastInterior; bar++) {
    const onPhrase = bar % BARS_PER_PHRASE === 0
    const similarityAround = around(bar)
    const score =
      similarityAround + (onPhrase ? PHRASE_BONUS : 0) - (CENTRE_PULL * Math.abs(bar - centre)) / Math.max(1, centre)
    if (score > bestScore + 1e-12) {
      bestScore = score
      best = { bar, similarityAround, onPhrase, interior: true }
    }
  }
  return best as SwapChoice
}

function describeSwap(choice: SwapChoice, similarity: readonly number[], measured: boolean): string {
  const position = choice.bar === 0 ? 'the very start of the transition' : `bar line ${choice.bar} of ${similarity.length}`
  if (!choice.interior) {
    return `Low swap at ${position}: the window is too short to keep the swap clear of its first and last bar.`
  }
  const phrase = choice.onPhrase ? ', a 4-bar phrase boundary' : ''
  return measured
    ? `Low swap at ${position}${phrase}: the low patterns around it are the most alike (similarity ${formatScore(choice.similarityAround)}).`
    : `Low swap at ${position}${phrase}: no low-pattern analysis to compare, so it sits on a phrase boundary near the middle.`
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

  const cutShort = audioEndMasterBeat(input.outgoing) < primeDropMasterBeat(input.incoming)
  rationale.push(
    `Transition window of ${formatBars(length / beatsPerBar)}, from the outgoing Postprime Break to ${cutShort ? 'the end of the outgoing audio (before the incoming Prime Drop)' : 'the incoming Prime Drop, which plays solo'}.`,
  )

  // Low: never both at once. The outgoing bass is gone exactly at the swap; the incoming bass starts there.
  const measured = Boolean(input.outgoingAnalysis && input.incomingAnalysis)
  const choice = chooseLowSwap(window, similarity)
  const swap = start + choice.bar * beatsPerBar
  const lowFade = beatsPerBar >= 4 ? 2 : 1
  const low: BandMove = {
    outStart: Math.max(start, swap - lowFade),
    outEnd: swap,
    inStart: swap,
    inEnd: Math.min(end, swap + lowFade),
  }
  rationale.push(describeSwap(choice, similarity, measured))
  rationale.push(
    `Low: outgoing fades out over ${formatBeats(low.outEnd - low.outStart)} ending on the swap, incoming fades in over ${formatBeats(low.inEnd - low.inStart)} starting on it, so the two basses are never heard together.`,
  )

  // Mid: a crossfade about a bar long, centred on the last phrase boundary before the low swap, or on the swap itself.
  const phraseBefore = Math.floor((choice.bar - 1) / BARS_PER_PHRASE) * BARS_PER_PHRASE
  const pivotBar = choice.interior && phraseBefore >= 1 ? phraseBefore : choice.bar
  const pivot = start + pivotBar * beatsPerBar
  const half = Math.max(1, Math.floor(beatsPerBar / 2))
  const midFrom = clamp(pivot - half, start, end)
  const midTo = clamp(Math.max(pivot + half, midFrom + Math.min(2 * half, length)), start, end)
  const mid: BandMove = { outStart: midFrom, outEnd: midTo, inStart: midFrom, inEnd: midTo }
  rationale.push(
    `Mid: crossfade over ${formatBeats(midTo - midFrom)} around ${pivotBar === choice.bar ? 'the low swap' : `bar line ${pivotBar}, the phrase boundary before the low swap`}, keeping the overlap brief.`,
  )

  // High: the forgiving band. Incoming highs arrive first and slowly; outgoing highs are the last thing to leave.
  const halfWindowBars = Math.max(1, Math.round(length / 2 / beatsPerBar))
  const highSpan = Math.min(length, Math.min(MAX_HIGH_FADE_BARS, halfWindowBars) * beatsPerBar)
  const high: BandMove = { outStart: end - highSpan, outEnd: end, inStart: start, inEnd: start + highSpan }
  rationale.push(
    `High: incoming fades in over the first ${formatBars(highSpan / beatsPerBar)}, outgoing fades out over the last ${formatBars(highSpan / beatsPerBar)}; highs blend the most forgivingly.`,
  )

  return { ...base, moves: { low, mid, high }, lowSwapMasterBeat: swap, barSimilarity: similarity, rationale }
}

/** 0 before `from`, 1 from `to` on, linear between. A zero-length ramp is a step at that beat. */
function ramp(from: number, to: number, beat: number): number {
  if (beat >= to) return 1
  if (beat <= from) return 0
  return (beat - from) / (to - from)
}

/** Linear gains of one band at `masterBeat`: `out` for the outgoing record, `in` for the incoming one. */
export function gainsAt(move: BandMove, masterBeat: number): { out: number; in: number } {
  return {
    out: 1 - ramp(move.outStart, move.outEnd, masterBeat),
    in: ramp(move.inStart, move.inEnd, masterBeat),
  }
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
