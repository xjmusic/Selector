/**
 * Suggested Drops and Breaks (README 8c): a draft of the labels for the human
 * expert to check, move, delete or redo. Pure: it reads only the per-beat band
 * energies and the sixteenth-note low pattern the cached analysis already
 * holds, so existing libraries get suggestions without re-analysis.
 *
 * The suggestions never choose the Prime Drop and never confirm anything: that
 * stays the human's act. What they guarantee is that whichever suggested Drop
 * the human picks, a Break stands before and after it, so the structure
 * validates (README 8d) the moment the Prime Drop is chosen.
 *
 * Tuned on synthetic records only (the demo synth and `@dsp/testing/arrangement`).
 * When the record does not separate clearly into full and reduced sections the
 * function proposes fewer labels rather than doubtful ones.
 */
import type { Marker, MarkerKind, Meter, RecordAnalysis } from '@shared/types'
import { PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type { CueHint } from './cueHints'

export interface SuggestOptions {
  /** Bars either side of a bar line that are compared to measure novelty. */
  windowBars?: number
  /** Sections shorter than this are merged into a neighbour. */
  minSectionBars?: number
  /** A bar line is a boundary when its novelty is at least this (features are 0..1). */
  noveltyFloor?: number
  /** ...and at least this share of the record's strongest boundary. */
  noveltyRelative?: number
  /** A segment is a Drop when its fullness is at least this share of the fullest long segment. */
  dropShare?: number
  /**
   * The DJ's own cue points (see cueHints.ts). One on a bar line is a section
   * boundary whatever the audio says, and a Drop that carries one is more
   * likely the Prime Drop. When the bar phase is not given and most of them
   * agree on one, the bar lines are theirs.
   */
  cues?: readonly CueHint[]
}

export interface SuggestedBoundary {
  beat: number
  kind: MarkerKind
  /** Novelty at the bar line, 0..1; 0 for a boundary that was placed only so a Drop has a Break on that side. */
  strength: number
  /** Fullness of the section that starts here, relative to the fullest section (0..1). */
  fullness: number
  /** True when the audio does not clearly change to a break here: the label is a mix point on a phrase line, to be checked by ear. */
  inferred: boolean
  /** The DJ's cue point this label stands on, when there is one. */
  cue?: CueHint
}

export interface PrimeCandidate {
  markerId: string
  beat: number
  /** Higher is more likely the record's signature drop. Only meaningful relative to the other candidates. */
  score: number
  /** Length of the drop, bars. */
  bars: number
}

export interface StructureSuggestion {
  /** The meter the suggestion was made in: the hint, with the estimated bar phase when none was given. */
  meter: Meter
  /** Share of boundary evidence that agrees with the chosen downbeat: 1/beatsPerBar (no idea) .. 1. Always 1 when the downbeat was given. */
  downbeatConfidence: number
  boundaries: SuggestedBoundary[]
  /** `boundaries` as labels, flagged `suggested`. No Prime Drop is designated: that is the human's choice. */
  markers: Marker[]
  /** Drop markers, most likely signature drop first. */
  primeCandidates: PrimeCandidate[]
  /** 0..1: how clearly the record separates into full and reduced sections. */
  confidence: number
  /** Remarks for the human, e.g. why little or nothing was suggested. */
  notes: string[]
}

/** Below this the record has no clear full/reduced contrast and only the strongest evidence is kept. */
export const LOW_CONFIDENCE = 0.4
/** The bar phase is only taken from the audio when this share of the evidence agrees on it. */
export const DOWNBEAT_TRUST = 0.6

/** Cues need this share of their votes (and two of them) on one beat of the bar to set the bar phase. */
export const CUE_DOWNBEAT_SHARE = 0.6
/** A Drop the DJ put a cue on is this much more likely the one they play the record for. */
const CUE_PRIME_BOOST = 1.25

const DEFAULTS: Required<Omit<SuggestOptions, 'cues'>> = { windowBars: 4, minSectionBars: 4, noveltyFloor: 0.1, noveltyRelative: 0.3, dropShare: 0.8 }
/** Weights of each feature in the novelty measure (sum 1). */
const WEIGHT: Record<'low' | 'kick' | 'bass' | 'mid' | 'high', number> = { low: 0.2, kick: 0.15, bass: 0.15, mid: 0.25, high: 0.25 }
type Feature = keyof typeof WEIGHT
const FEATURES: Feature[] = ['low', 'kick', 'bass', 'mid', 'high']
/** What a full section has all of at once. `low` is left out: kick and bass say the same thing more precisely. */
const FULLNESS: Feature[] = ['kick', 'bass', 'mid', 'high']

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]
}

/** How strongly the low band rises onto each beat: a kick does, a sustained sub or pad does not. */
export function kickStrength(lowPattern: readonly number[], beatCount: number): number[] {
  const S = PATTERN_STEPS_PER_BEAT
  const out = new Array<number>(beatCount).fill(0)
  for (let b = 0; b < beatCount; b++) {
    const on = lowPattern[b * S] ?? 0
    const before = b > 0 ? (lowPattern[b * S - 1] ?? 0) : 0
    out[b] = Math.max(0, on - before)
  }
  return out
}

/** Low-band level in the back half of each beat: where a bass line sits between the kicks. */
export function bassBetweenKicks(lowPattern: readonly number[], beatCount: number): number[] {
  const S = PATTERN_STEPS_PER_BEAT
  const out = new Array<number>(beatCount).fill(0)
  for (let b = 0; b < beatCount; b++) {
    let sum = 0
    for (let j = S >> 1; j < S; j++) sum += lowPattern[b * S + j] ?? 0
    out[b] = sum / (S - (S >> 1))
  }
  return out
}

/** Per-beat features, each divided by its own 90th percentile and capped at 1. */
function beatFeatures(analysis: Pick<RecordAnalysis, 'beatEnergy' | 'lowPattern' | 'beatCount'>): Record<Feature, number[]> {
  const n = analysis.beatCount
  const raw: Record<Feature, number[]> = {
    low: analysis.beatEnergy.low.slice(0, n),
    mid: analysis.beatEnergy.mid.slice(0, n),
    high: analysis.beatEnergy.high.slice(0, n),
    kick: kickStrength(analysis.lowPattern, n),
    bass: bassBetweenKicks(analysis.lowPattern, n),
  }
  for (const f of FEATURES) {
    // The kick saturates at half its reference: a kick with bass filling the gap before it rises less, and is no less a kick.
    const ref = percentile(raw[f], 0.9) * (f === 'kick' ? 0.5 : 1)
    raw[f] = raw[f].map((v) => (ref > 1e-6 ? Math.min(1, v / ref) : 0))
  }
  return raw
}

const meanOf = (values: readonly number[], from: number, to: number): number => {
  const a = Math.max(0, from)
  const b = Math.min(values.length, to)
  if (b <= a) return 0
  let sum = 0
  for (let i = a; i < b; i++) sum += values[i]
  return sum / (b - a)
}

/** Weighted L1 distance of the feature means either side of `at` (in units of the arrays: beats or bars). */
function noveltyAt(features: Record<Feature, number[]>, at: number, window: number, length: number): number {
  const before = Math.min(window, at)
  const after = Math.min(window, length - at)
  if (before < 1 || after < 1) return 0
  let d = 0
  for (const f of FEATURES) d += WEIGHT[f] * Math.abs(meanOf(features[f], at, at + after) - meanOf(features[f], at - before, at))
  return d
}

/**
 * Bar phase: structural changes fall on bar lines, so the beats where the sound changes most vote for their
 * position in the bar. Returns the winning offset and its share of the vote.
 */
export function estimateDownbeat(features: Record<Feature, number[]>, beatCount: number, beatsPerBar: number): { offset: number; confidence: number } {
  if (beatsPerBar <= 1 || beatCount < beatsPerBar * 8) return { offset: 0, confidence: beatsPerBar <= 1 ? 1 : 1 / beatsPerBar }
  const window = beatsPerBar * 2
  const novelty = new Array<number>(beatCount).fill(0)
  for (let b = 1; b < beatCount; b++) novelty[b] = noveltyAt(features, b, window, beatCount)
  const top = Math.max(...novelty)
  const votes = new Array<number>(beatsPerBar).fill(0)
  if (top <= 0) return { offset: 0, confidence: 1 / beatsPerBar }
  for (let b = 1; b < beatCount - 1; b++) {
    const v = novelty[b]
    if (v < 0.25 * top) continue
    let isPeak = true
    for (let d = -window; d <= window && isPeak; d++) {
      const o = novelty[b + d]
      if (d !== 0 && o !== undefined && (o > v || (o === v && d < 0))) isPeak = false
    }
    if (isPeak) votes[b % beatsPerBar] += v
  }
  const total = votes.reduce((a, b) => a + b, 0)
  if (total <= 0) return { offset: 0, confidence: 1 / beatsPerBar }
  let offset = 0
  for (let i = 1; i < beatsPerBar; i++) if (votes[i] > votes[offset]) offset = i
  return { offset, confidence: votes[offset] / total }
}


/**
 * DJs set cues on the first beat of a bar. Two or more that agree, with a clear majority, say where the bar
 * lines are more reliably than the audio does.
 */
export function downbeatOfCues(cues: readonly CueHint[], beatsPerBar: number): { offset: number; confidence: number } | undefined {
  if (beatsPerBar <= 1 || cues.length < 2) return undefined
  const votes = new Array<number>(beatsPerBar).fill(0)
  for (const cue of cues) votes[cue.beat % beatsPerBar]++
  let offset = 0
  for (let i = 1; i < beatsPerBar; i++) if (votes[i] > votes[offset]) offset = i
  const share = votes[offset] / cues.length
  return votes[offset] >= 2 && share >= CUE_DOWNBEAT_SHARE ? { offset, confidence: share } : undefined
}

/** Bars in the phrase unit sections are built from. */
const PHRASE_BARS = 4
/** A Break is placed this far before a Drop that has none (and this far before the end after one), when the audio offers no better line. */
const INFERRED_RUNWAY_BARS = 16

/**
 * `drop`: everything plays. `empty`: the kick is gone (what a DJ hears as a
 * break). `groove`: the kick runs but the section is not full — drum intros
 * and outros, a build coming out of a break.
 */
type SegmentClass = 'drop' | 'empty' | 'groove'

interface Segment {
  startBar: number
  endBar: number
  fullness: number
  /** Mean kick strength inside the segment. */
  kick: number
  /** Novelty of the bar line this segment starts on. */
  strength: number
  klass: SegmentClass
}

/**
 * A fill or a kick roll in the last bar of a section pulls the measured
 * boundary one bar early (or late). Sections are built from 4-bar phrases, so
 * when most of the boundary evidence agrees on a phrase line, a boundary one
 * bar off it is moved onto it. Boundaries further off are left alone: a record
 * can have an odd section, and then everything after it is honestly shifted.
 */
function snapToPhrases(cuts: readonly number[], novelty: readonly number[], bars: number): Map<number, number> {
  const strengthAt = new Map<number, number>()
  for (const k of cuts) strengthAt.set(k, novelty[k])
  if (cuts.length < 3) return strengthAt
  const votes = new Array<number>(PHRASE_BARS).fill(0)
  for (const k of cuts) votes[k % PHRASE_BARS] += novelty[k]
  const total = votes.reduce((a, b) => a + b, 0)
  let phase = 0
  for (let i = 1; i < PHRASE_BARS; i++) if (votes[i] > votes[phase]) phase = i
  if (total <= 0 || votes[phase] / total < 0.5) return strengthAt
  const snapped = new Map<number, number>()
  // Strongest first, so when two boundaries want the same line the clearer one has it.
  for (const k of [...cuts].sort((a, b) => novelty[b] - novelty[a] || a - b)) {
    let target = k
    if (k % PHRASE_BARS !== phase) {
      if ((k + 1) % PHRASE_BARS === phase && k + 1 < bars) target = k + 1
      else if ((k - 1 + PHRASE_BARS) % PHRASE_BARS === phase && k - 1 > 0) target = k - 1
    }
    if (!snapped.has(target)) snapped.set(target, novelty[k])
  }
  return snapped
}

/**
 * Proposes Drops and Breaks on bar lines, the bar phase when it is not given,
 * and a ranking of the Drops as Prime Drop candidates.
 */
export function suggestStructure(
  analysis: Pick<RecordAnalysis, 'beatEnergy' | 'lowPattern' | 'beatCount'>,
  meterHint?: { beatsPerBar?: number; beatUnit?: number; downbeatOffset?: number },
  options: SuggestOptions = {},
): StructureSuggestion {
  const opt = { ...DEFAULTS, ...options }
  const beatsPerBar = Math.max(1, Math.round(meterHint?.beatsPerBar ?? 4))
  const beatUnit = meterHint?.beatUnit ?? 4
  const notes: string[] = []
  const beat = beatFeatures(analysis)
  const n = Math.max(0, Math.floor(analysis.beatCount))

  const cues = (options.cues ?? []).filter((c) => Number.isInteger(c.beat) && c.beat >= 0 && c.beat < n)
  const downbeat =
    meterHint?.downbeatOffset !== undefined
      ? { offset: ((Math.round(meterHint.downbeatOffset) % beatsPerBar) + beatsPerBar) % beatsPerBar, confidence: 1 }
      : (downbeatOfCues(cues, beatsPerBar) ?? estimateDownbeat(beat, n, beatsPerBar))
  const meter: Meter = { beatsPerBar, beatUnit, downbeatOffset: downbeat.offset }
  const empty: StructureSuggestion = { meter, downbeatConfidence: downbeat.confidence, boundaries: [], markers: [], primeCandidates: [], confidence: 0, notes }

  // Whole bars only, from the first bar line.
  const bars = Math.floor((n - downbeat.offset) / beatsPerBar)
  if (bars < opt.minSectionBars * 3) {
    notes.push('The record is too short to suggest sections.')
    return empty
  }
  const beatOfBar = (bar: number): number => downbeat.offset + bar * beatsPerBar
  const bar: Record<Feature, number[]> = { low: [], mid: [], high: [], kick: [], bass: [] }
  for (const f of FEATURES) for (let k = 0; k < bars; k++) bar[f].push(meanOf(beat[f], beatOfBar(k), beatOfBar(k + 1)))
  // Fullness: everything present at once. A geometric mean, so one missing element pulls it down hard.
  const fullness = new Array<number>(bars)
  for (let k = 0; k < bars; k++) {
    let logSum = 0
    for (const f of FULLNESS) logSum += Math.log(Math.max(0.02, bar[f][k])) / FULLNESS.length
    fullness[k] = Math.exp(logSum)
  }

  // --- boundaries: peaks of novelty on bar lines --------------------------------------------
  const novelty = new Array<number>(bars + 1).fill(0)
  for (let k = 1; k < bars; k++) {
    const before = Math.min(opt.windowBars, k)
    const after = Math.min(opt.windowBars, bars - k)
    // Either cue is enough: the mix of bands changed, or the section became fuller or emptier as a whole.
    const fullnessStep = Math.abs(meanOf(fullness, k, k + after) - meanOf(fullness, k - before, k))
    novelty[k] = Math.max(noveltyAt(bar, k, opt.windowBars, bars), fullnessStep)
  }
  const top = Math.max(...novelty)
  // The DJ's cues that stand on a bar line, by bar. One over the intro's first bars or the last bars is not a boundary.
  const cueAtBar = new Map<number, CueHint>()
  for (const cue of cues) {
    const offsetBeats = cue.beat - downbeat.offset
    if (offsetBeats % beatsPerBar !== 0) continue
    const k = offsetBeats / beatsPerBar
    if (k >= opt.minSectionBars && bars - k >= Math.min(opt.minSectionBars, 2) && !cueAtBar.has(k)) cueAtBar.set(k, cue)
  }
  const pickCuts = (threshold: number): Map<number, number> => {
    const candidates: number[] = []
    for (let k = 1; k < bars; k++) if (novelty[k] >= threshold && !cueAtBar.has(k)) candidates.push(k)
    // Strongest first; a boundary silences its neighbours closer than the minimum section length.
    candidates.sort((a, b) => novelty[b] - novelty[a] || a - b)
    // A cue is a boundary first: what the audio suggests a bar or two away from one is the same change, heard less exactly.
    const fixed = [...cueAtBar.keys()]
    const cut: number[] = []
    for (const k of candidates) {
      const room = k >= opt.minSectionBars && bars - k >= Math.min(opt.minSectionBars, 2)
      if (room && [...fixed, ...cut].every((other) => Math.abs(other - k) >= opt.minSectionBars)) cut.push(k)
    }
    const snapped = snapToPhrases(cut, novelty, bars)
    // Snapping must not walk a heard boundary into a cue's section, nor move a cue.
    for (const k of [...snapped.keys()]) if (fixed.some((other) => Math.abs(other - k) < opt.minSectionBars)) snapped.delete(k)
    for (const k of fixed) snapped.set(k, novelty[k])
    return snapped
  }

  // --- segments and their class -----------------------------------------------------------
  const segment = (cuts: Map<number, number>): { segments: Segment[]; topFullness: number; confidence: number } => {
    const edges = [0, ...[...cuts.keys()].sort((a, b) => a - b), bars]
    const segments: Segment[] = []
    for (let i = 0; i + 1 < edges.length; i++) {
      // The bar either side of a boundary can hold a fill or a riser; judge a long segment by its inside.
      const trim = edges[i + 1] - edges[i] >= 4 ? 1 : 0
      const from = edges[i] + trim
      const to = edges[i + 1] - trim
      segments.push({ startBar: edges[i], endBar: edges[i + 1], fullness: meanOf(fullness, from, to), kick: meanOf(bar.kick, from, to), strength: cuts.get(edges[i]) ?? 0, klass: 'groove' })
    }
    const long = segments.filter((s) => s.endBar - s.startBar >= opt.minSectionBars)
    const topFullness = Math.max(...(long.length ? long : segments).map((s) => s.fullness))
    const isDrop = (s: Segment): boolean => topFullness > 0 && s.fullness >= opt.dropShare * topFullness
    // The kick of the full sections is the yardstick: a section with under half of it has lost its kick.
    const dropKick = Math.max(0, ...segments.filter(isDrop).map((s) => s.kick))
    for (const s of segments) s.klass = isDrop(s) ? 'drop' : s.kick < 0.5 * dropKick ? 'empty' : 'groove'
    // A cue the DJ named "drop" or "break" is that, whatever its section measures.
    for (const s of segments) {
      const named = cueAtBar.get(s.startBar)?.kind
      if (named === 'drop') s.klass = 'drop'
      else if (named === 'break' && s.klass === 'drop') s.klass = 'groove'
    }
    const lowFullness = Math.min(...segments.map((s) => s.fullness))
    const contrast = topFullness > 0 ? Math.min(1, Math.max(0, (topFullness - lowFullness) / topFullness)) : 0
    return { segments, topFullness, confidence: contrast * (cuts.size >= 2 ? 1 : 0.3) }
  }

  let cuts = pickCuts(Math.max(opt.noveltyFloor, opt.noveltyRelative * top))
  let built = segment(cuts)
  if (built.confidence < LOW_CONFIDENCE && cuts.size > 0) {
    // No clear contrast: weak boundaries are as likely noise as structure. Keep only the unmistakable ones.
    cuts = pickCuts(Math.max(2 * opt.noveltyFloor, 0.6 * top))
    built = segment(cuts)
    notes.push('This record has no clear contrast between full and reduced sections, so only the strongest changes are suggested.')
  }
  const { segments, topFullness } = built
  const confidence = Math.round(built.confidence * 1000) / 1000

  // --- labels: where the class changes -------------------------------------------------------
  const boundaries: SuggestedBoundary[] = []
  const relative = (s: Segment): number => (topFullness > 0 ? Math.min(1, s.fullness / topFullness) : 0)
  segments.forEach((s, i) => {
    if (i === 0) return // the audio before the first label is the intro
    const previous = segments[i - 1].klass
    let kind: MarkerKind | undefined
    // A Drop after a Drop is still worth a label: the later one is often the one a DJ wants.
    if (s.klass === 'drop') kind = 'drop'
    else if (s.klass === 'empty') kind = previous === 'empty' ? undefined : 'break'
    // Drums that carry on after a Drop are the way out of it. Drums after a break or after the intro are a build, not a section.
    else kind = previous === 'drop' ? 'break' : undefined
    const cue = cueAtBar.get(s.startBar)
    // A cue where the sound does not turn into a Drop is where the DJ mixes: the start of a build, or the way out.
    if (!kind && cue) kind = 'break'
    if (kind) boundaries.push({ beat: beatOfBar(s.startBar), kind, strength: Math.min(1, s.strength), fullness: relative(s), inferred: false, ...(cue ? { cue } : {}) })
  })
  const fromCues = boundaries.filter((b) => b.cue).length
  if (fromCues > 0) notes.unshift(`${fromCues} of these ${fromCues === 1 ? 'is' : 'are'} on your Serato cue points.`)

  // --- every suggested Drop gets a Break before and after it (README 8d) --------------------------
  const dropIndexes = segments.map((s, i) => i).filter((i) => i > 0 && segments[i].klass === 'drop')
  const has = (kind: MarkerKind, test: (beat: number) => boolean): boolean => boundaries.some((b) => b.kind === kind && test(b.beat))
  const taken = (atBar: number): boolean => boundaries.some((b) => b.beat === beatOfBar(atBar))
  let inferredAny = false
  if (dropIndexes.length > 0) {
    const first = segments[dropIndexes[0]]
    if (!has('break', (b) => b < beatOfBar(first.startBar))) {
      // Prefer a line where the audio does change (a build starting); otherwise a phrase line a comfortable runway ahead.
      const heard = segments
        .slice(1, dropIndexes[0])
        .map((s) => s.startBar)
        .filter((start) => first.startBar - start >= 8 && first.startBar - start <= 32)
        .pop()
      const lead = Math.min(INFERRED_RUNWAY_BARS, Math.floor(first.startBar / PHRASE_BARS) * PHRASE_BARS) || first.startBar
      const at = heard ?? first.startBar - lead
      if (at >= 0 && at < first.startBar && !taken(at)) {
        boundaries.push({ beat: beatOfBar(at), kind: 'break', strength: 0, fullness: 0, inferred: true })
        inferredAny = true
      }
    }
    const last = segments[dropIndexes[dropIndexes.length - 1]]
    if (!has('break', (b) => b > beatOfBar(last.startBar))) {
      // The last Drop runs to the end of the audio: the mix-out point goes a runway before the end, on one of its own phrase lines.
      const wanted = Math.max(last.startBar + 8, bars - INFERRED_RUNWAY_BARS)
      let at = last.startBar + Math.floor((wanted - last.startBar) / PHRASE_BARS) * PHRASE_BARS
      if (at >= bars) at = last.startBar + Math.max(1, Math.floor((bars - last.startBar) / 2))
      if (at > last.startBar && at < bars && !taken(at)) {
        boundaries.push({ beat: beatOfBar(at), kind: 'break', strength: 0, fullness: 0, inferred: true })
        inferredAny = true
      }
    }
  }
  boundaries.sort((a, b) => a.beat - b.beat)
  if (inferredAny) notes.push('No clear break was found on one side of a Drop, so a mix point was placed on a phrase line. Check it by ear.')
  if (dropIndexes.length === 0) notes.push('No section stood out as a Drop.')

  const markers: Marker[] = boundaries.map((b, i) => ({ id: `suggested-${i + 1}`, beat: b.beat, kind: b.kind, ...(b.cue?.name ? { label: b.cue.name } : {}), suggested: true }))
  const idAt = (atBeat: number): string => markers.find((m) => m.beat === atBeat)?.id ?? ''

  // --- Prime Drop candidates: long, full, out of a deep break, past the first third ----------------
  const primeCandidates = dropIndexes
    .map((index) => {
      const s = segments[index]
      const startBeat = beatOfBar(s.startBar)
      const lengthBars = s.endBar - s.startBar
      const position = s.startBar / bars
      let score = (s.fullness / topFullness) * Math.min(1, lengthBars / 16)
      // The step up into it: a drop out of a deep break is the moment the record is known for.
      const before = segments[index - 1]
      score *= 0.6 + 0.4 * Math.min(1, Math.max(0, (s.fullness - before.fullness) / topFullness) / 0.5)
      if (position >= 1 / 3 && position <= 0.8) score *= 1.15
      // Room to mix in: the Break that would become its Preprime Break.
      const preprime = [...boundaries].reverse().find((b) => b.kind === 'break' && b.beat < startBeat)
      if (preprime && (startBeat - preprime.beat) / beatsPerBar < 8) score *= 0.85
      if (preprime?.inferred) score *= 0.8
      if (cueAtBar.has(s.startBar)) score *= CUE_PRIME_BOOST
      return { markerId: idAt(startBeat), beat: startBeat, score: Math.round(score * 1000) / 1000, bars: lengthBars }
    })
    .sort((a, b) => b.score - a.score || a.beat - b.beat)

  return { meter, downbeatConfidence: downbeat.confidence, boundaries, markers, primeCandidates, confidence, notes }
}
