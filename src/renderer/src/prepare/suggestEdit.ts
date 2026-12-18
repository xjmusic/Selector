/**
 * How suggested Drops and Breaks (core `suggestStructure`) enter, leave and
 * turn into the human's own labels in a Preparation. Pure reducers, like
 * prepEdit.ts: each returns a new Preparation, or the same object when nothing
 * changed.
 *
 * README 8c says the human expert labels the record. Suggestions are therefore
 * only ever a draft: they carry `suggested` until the human handles them, they
 * are never confirmed by the app, and the Prime Drop is always the human's
 * choice — `pickPrime` is that choice made with one key.
 */
import type { CueHint } from '@core/cueHints'
import { DOWNBEAT_TRUST, suggestStructure, type StructureSuggestion } from '@core/suggest'
import type { Marker, MarkerId, Meter, Preparation, RecordAnalysis } from '@shared/types'
import { DEFAULT_METER, newMarkerId, touched } from './prepEdit'

type SuggestInput = Pick<RecordAnalysis, 'beatEnergy' | 'lowPattern' | 'beatCount'>

const byBeat = (a: Marker, b: Marker): number => a.beat - b.beat
const BARS_PER_PHRASE = 4
/** Where a Break is placed for a Prime Drop that has none on that side: a comfortable runway away. */
const RUNWAY_BARS = 16
/** P pressed this close before a Drop (the build is still playing) means that Drop. */
const NEAR_BARS = 2

export const suggestedMarkers = (prep: Preparation): Marker[] => prep.markers.filter((m) => m.suggested)

/**
 * The suggestion for this record. The bar phase is taken from the audio only
 * when the human has not set one and the evidence is clear; otherwise the
 * suggestions are made on the bar lines the human already sees, so they never
 * land between them. `cues` are the DJ's own cue points on this grid
 * (core `cueHintsOf`): they count as evidence for both.
 */
export function suggestFor(analysis: SuggestInput, meter: Meter, estimateDownbeat: boolean, cues: readonly CueHint[] = []): StructureSuggestion {
  const options = cues.length > 0 ? { cues } : {}
  if (estimateDownbeat) {
    const free = suggestStructure(analysis, { beatsPerBar: meter.beatsPerBar, beatUnit: meter.beatUnit }, options)
    if (free.downbeatConfidence >= DOWNBEAT_TRUST) return free
  }
  return suggestStructure(analysis, meter, options)
}

/**
 * Puts a suggestion into the preparation. Labels the human has handled stay
 * exactly where they are; suggestions still untouched are replaced by the new
 * ones; a new suggestion on a beat the human has already labelled is dropped.
 * The meter is taken from the suggestion (it differs from the current one only
 * when `suggestFor` was allowed to estimate the bar phase).
 */
export function applySuggestion(prep: Preparation, suggestion: StructureSuggestion, makeId: () => MarkerId = newMarkerId): Preparation {
  const kept = prep.markers.filter((m) => !m.suggested)
  const taken = new Set(kept.map((m) => m.beat))
  const added: Marker[] = suggestion.markers.filter((m) => !taken.has(m.beat)).map((m) => ({ id: makeId(), beat: m.beat, kind: m.kind, ...(m.label ? { label: m.label } : {}), suggested: true }))
  const current = prep.meter ?? DEFAULT_METER
  const sameMeter = current.beatsPerBar === suggestion.meter.beatsPerBar && current.beatUnit === suggestion.meter.beatUnit && current.downbeatOffset === suggestion.meter.downbeatOffset
  const before = suggestedMarkers(prep)
  const sameMarkers = before.length === added.length && before.every((m, i) => m.beat === added[i].beat && m.kind === added[i].kind)
  if (sameMeter && sameMarkers) return prep
  const next: Preparation = { ...prep, markers: [...kept, ...added].sort(byBeat), confirmed: false }
  if (!sameMeter) next.meter = { ...suggestion.meter }
  return next
}

/** Removes every suggestion the human has not handled. Their own labels, and the Prime Drop, stay. */
export function clearSuggestions(prep: Preparation): Preparation {
  if (!prep.markers.some((m) => m.suggested)) return prep
  return { ...prep, markers: prep.markers.filter((m) => !m.suggested), confirmed: false }
}

/**
 * Takes every remaining suggestion as it stands. This is what confirming a
 * record does: the human has looked at the labels and signed the record off,
 * so they are the human's labels from then on.
 */
export function acceptSuggestions(prep: Preparation): Preparation {
  if (!prep.markers.some((m) => m.suggested)) return prep
  return { ...prep, markers: prep.markers.map(touched) }
}

export interface PickPrimeContext {
  meter: Meter
  /** Whole grid beats in the audio, or 0 when not yet known. */
  beatCount: number
  /** The Drop selected in the list, used when the playhead is not in or near a Drop. */
  selectedMarkerId?: MarkerId | null
  /** Beats of the suggested Drops, most likely signature drop first (`StructureSuggestion.primeCandidates`). */
  candidateBeats?: readonly number[]
  makeId?: () => MarkerId
}

export interface PickPrimeResult {
  prep: Preparation
  /** The Drop that is now the Prime Drop; undefined when nothing could be designated. */
  markerId: MarkerId | undefined
  /** A Drop was created at the playhead because none was there. */
  createdDrop: boolean
  /** Breaks placed on phrase lines so the Prime Drop has one on each side (flagged as suggestions). */
  addedBreaks: number
  /** A suggested Drop away from the playhead was taken (P pressed in the intro or a suggested Break); the caller shows it. */
  tookSuggested: boolean
}

const mod = (a: number, n: number): number => ((a % n) + n) % n

/**
 * "This is my favourite part": designates the Prime Drop from where the human
 * is in the record (README 8d), in one act.
 *
 * - Inside a Drop, or within two bars before one (the build still playing):
 *   that Drop.
 * - Otherwise the Drop selected in the list, if any.
 * - Otherwise, when Drops are suggested and the playhead is still in the
 *   intro (before every label): the most likely signature drop. The human
 *   pressed P before going anywhere, which means "the obvious one"; a Drop on
 *   bar 1 over the intro, which can never have a Break before it, is never
 *   what was meant.
 * - Otherwise a new Drop on the bar line at the playhead.
 *
 * When the human has placed no Break of their own yet, a missing Break before
 * or after is added on a phrase line, flagged as a suggestion, so the Preprime
 * and Postprime Breaks exist at once and the record can be confirmed. Someone
 * labelling by hand (who has set a Break) is left to place theirs.
 */
export function pickPrime(prep: Preparation, playheadBeat: number, context: PickPrimeContext): PickPrimeResult {
  const { meter, beatCount } = context
  const makeId = context.makeId ?? newMarkerId
  const bar = Math.max(1, meter.beatsPerBar)
  const ordered = [...prep.markers].sort(byBeat)
  const at = Math.max(0, playheadBeat)
  const containing = [...ordered].reverse().find((m) => m.beat <= at + 1e-6)
  const ahead = ordered.find((m) => m.kind === 'drop' && m.beat > at && m.beat - at <= NEAR_BARS * bar)
  const selected = ordered.find((m) => m.id === context.selectedMarkerId && m.kind === 'drop')
  let target = containing?.kind === 'drop' ? containing : (ahead ?? selected)
  let next = prep
  let createdDrop = false
  let tookSuggested = false
  if (!target && containing === undefined) {
    const drops = ordered.filter((m) => m.kind === 'drop' && m.suggested)
    target = (context.candidateBeats ?? []).map((beat) => drops.find((m) => m.beat === beat)).find((m) => m !== undefined) ?? drops[0]
    tookSuggested = target !== undefined
  }
  if (!target) {
    // The bar line at or before the playhead: the human pressed while hearing the part, so it has already begun.
    let beat = Math.floor(at + 1e-6)
    beat -= mod(beat - meter.downbeatOffset, bar)
    if (beat < 0) beat += bar
    if (beatCount > 0 && beat >= beatCount) return { prep, markerId: undefined, createdDrop: false, addedBreaks: 0, tookSuggested: false }
    const existing = ordered.find((m) => m.beat === beat)
    if (existing) {
      // A Break sits on that very bar line: the human says it is the drop.
      target = { ...touched(existing), kind: 'drop' }
      next = { ...next, markers: next.markers.map((m) => (m.id === existing.id ? (target as Marker) : m)) }
    } else {
      target = { id: makeId(), beat, kind: 'drop' }
      next = { ...next, markers: [...next.markers, target].sort(byBeat) }
    }
    createdDrop = true
  }
  const prime = target
  const markers = next.markers.map((m) => (m.id === prime.id ? touched(m) : m))
  let addedBreaks = 0
  const humanBreak = markers.some((m) => m.kind === 'break' && !m.suggested)
  if (!humanBreak) {
    const free = (beat: number): boolean => !markers.some((m) => m.beat === beat)
    const place = (beat: number | undefined): void => {
      if (beat === undefined) return
      markers.push({ id: makeId(), beat, kind: 'break', suggested: true })
      addedBreaks++
    }
    if (!markers.some((m) => m.kind === 'break' && m.beat < prime.beat)) {
      // A comfortable runway back if the record has it, else as many whole phrases as fit, else its first bar line.
      const barsBack = Math.floor((prime.beat - meter.downbeatOffset) / bar)
      const leads = [RUNWAY_BARS, 8, BARS_PER_PHRASE, barsBack].filter((lead) => lead > 0 && lead <= barsBack)
      place(leads.map((lead) => prime.beat - lead * bar).find(free))
    }
    if (!markers.some((m) => m.kind === 'break' && m.beat > prime.beat)) {
      // A runway on; in a short tail, halfway to the end of the audio.
      const fits = (beat: number): boolean => beat > prime.beat && (beatCount <= 0 || beat < beatCount) && free(beat)
      const barsLeft = beatCount > 0 ? Math.floor((beatCount - 1 - prime.beat) / bar) : RUNWAY_BARS * 2
      const leads = [RUNWAY_BARS, 8, BARS_PER_PHRASE, Math.max(1, Math.floor(barsLeft / 2))]
      place(leads.map((lead) => prime.beat + lead * bar).find(fits))
    }
  }
  if (prep.primeDropMarkerId === prime.id && !createdDrop && addedBreaks === 0 && markers.every((m, i) => m === next.markers[i])) {
    return { prep, markerId: prime.id, createdDrop: false, addedBreaks: 0, tookSuggested }
  }
  const result: Preparation = { ...next, markers: markers.sort(byBeat), primeDropMarkerId: prime.id, confirmed: false }
  delete result.quick
  return { prep: result, markerId: prime.id, createdDrop, addedBreaks, tookSuggested }
}
