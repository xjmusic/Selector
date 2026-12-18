/**
 * "Accept the suggestions" for records nobody has opened yet.
 *
 * README 7 says every record is prepared by hand, and that stays true: nothing
 * here plays a record on its own say-so. What it does is the work the Prepare
 * screen would do for a record whose analysis is clear (a steady grid, a clear
 * contrast between full and reduced sections, a Drop that stands out), so that
 * the human can sign off a whole crate in one deliberate act and recheck any
 * record by ear later. Records whose analysis is doubtful are refused with the
 * reason, and stay for the human to open.
 *
 * Pure: the renderer loads the analyses, calls this, and saves the result.
 */
import { STEADY_GRID_CONFIDENCE, gridKey } from '@shared/grid'
import { ANALYSIS_VERSION } from '@shared/types'
import type { BeatGrid, Meter, Preparation, RecordAnalysis, SelectorRecord } from '@shared/types'
import { isUsableGrid } from './grid'
import { analyzeStructure, isUsableMeter } from './structure'
import { cueHintsOf } from './cueHints'
import { DOWNBEAT_TRUST, LOW_CONFIDENCE, suggestStructure } from './suggest'

/** A file's tag and the detected tempo are taken to agree within this share (a tagged 124 against a detected 124.4). */
export const TAG_AGREEMENT = 0.01

const DEFAULT_METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }

export type QuickPreparation = { ok: true; prep: Preparation } | { ok: false; reason: string }

/**
 * The grid a quick preparation would use: the record's own, else the detected
 * one with its tempo rounded as the Prepare screen rounds it (`round`). The
 * analysis must have been computed against exactly this grid before
 * `quickPreparation` can use it.
 */
export function quickGridOf(record: SelectorRecord, analysis: RecordAnalysis | null | undefined, round: (bpm: number) => number): BeatGrid | undefined {
  if (isUsableGrid(record.prep.grid)) return record.prep.grid
  const detected = analysis?.suggestedGrid
  if (!detected) return undefined
  const grid = { bpm: round(detected.bpm), firstBeatSec: detected.firstBeatSec }
  return isUsableGrid(grid) ? grid : undefined
}

/** True when a tag tempo says the same as the grid. A double or half is a different reading, and is reported. */
export function tagAgrees(tagBpm: number | undefined, bpm: number): boolean {
  if (tagBpm === undefined || !(tagBpm > 0)) return true
  return Math.abs(tagBpm - bpm) <= TAG_AGREEMENT * bpm
}

/**
 * What the record would look like prepared from its suggestions: the grid,
 * the suggested Drops and Breaks, the most likely signature Drop as the Prime
 * Drop, flagged `quick` and confirmed. `analysis` must be current for `grid`.
 */
export function quickPreparation(record: SelectorRecord, analysis: RecordAnalysis | null | undefined, grid: BeatGrid | undefined): QuickPreparation {
  if (!record.audio) return { ok: false, reason: 'no audio file yet' }
  if (record.prep.confirmed) return { ok: false, reason: 'already prepared' }
  if (!analysis || analysis.version !== ANALYSIS_VERSION) return { ok: false, reason: 'not analysed yet' }
  if (!grid || !isUsableGrid(grid)) return { ok: false, reason: 'no tempo was detected' }
  if (analysis.gridKey !== gridKey(grid)) return { ok: false, reason: 'the analysis is not of this grid yet' }
  const ownGrid = isUsableGrid(record.prep.grid)
  const detected = analysis.suggestedGrid
  if (!ownGrid && (!detected || detected.confidence < STEADY_GRID_CONFIDENCE)) {
    return { ok: false, reason: `the tempo (${grid.bpm.toFixed(2)} BPM) does not hold steadily: check the grid by ear` }
  }
  const tagBpm = record.serato?.bpm ?? record.tagHints?.bpm
  if (!tagAgrees(tagBpm, grid.bpm)) {
    return { ok: false, reason: `the file's tag says ${formatTag(tagBpm)} BPM but ${grid.bpm.toFixed(2)} was detected: check the grid by ear` }
  }

  const prep = record.prep
  const handLabels = prep.markers.filter((m) => !m.suggested)
  // A Prime Drop the human chose (P, without confirming) is their choice: it is kept if the structure around it holds.
  if (prep.primeDropMarkerId !== undefined) {
    const own: Preparation = { ...prep, grid, meter: prep.meter ?? DEFAULT_METER, confirmed: false }
    const structure = analyzeStructure(own, analysis.beatCount, analysis)
    if (structure.valid) return { ok: true, prep: signedOff(own) }
    return { ok: false, reason: 'partly prepared by hand: finish it in Prepare' }
  }
  if (handLabels.length > 0) return { ok: false, reason: 'partly prepared by hand: finish it in Prepare' }

  // The same suggestion the Prepare screen would place: the bar phase from the audio only when the evidence is clear.
  const humanMeter = isUsableMeter(prep.meter) && (prep.meter.beatsPerBar !== DEFAULT_METER.beatsPerBar || prep.meter.downbeatOffset !== DEFAULT_METER.downbeatOffset)
  const hint = humanMeter && prep.meter ? prep.meter : DEFAULT_METER
  const cues = cueHintsOf(record.serato, grid)
  const options = cues.length > 0 ? { cues } : {}
  let suggestion = suggestStructure(analysis, { beatsPerBar: hint.beatsPerBar, beatUnit: hint.beatUnit }, options)
  if (humanMeter || suggestion.downbeatConfidence < DOWNBEAT_TRUST) suggestion = suggestStructure(analysis, hint, options)
  if (suggestion.confidence < LOW_CONFIDENCE) return { ok: false, reason: 'no clear contrast between full and reduced sections: mark the drop by ear' }
  const candidate = suggestion.primeCandidates[0]
  if (!candidate || !candidate.markerId) return { ok: false, reason: 'no drop stood out: mark it by ear' }

  const draft: Preparation = {
    grid,
    meter: { ...suggestion.meter },
    markers: suggestion.markers.map((m) => ({ ...m })),
    primeDropMarkerId: candidate.markerId,
    confirmed: false,
  }
  if (prep.notes) draft.notes = prep.notes
  const structure = analyzeStructure(draft, analysis.beatCount, analysis)
  if (!structure.valid) {
    const firstError = structure.issues.find((issue) => issue.severity === 'error')
    return { ok: false, reason: `the suggestions do not make a valid structure (${firstError?.message ?? 'unknown problem'})` }
  }
  return { ok: true, prep: signedOff(draft) }
}

/** Confirmed, every label the human's from now on (as the Prepare screen's Confirm does), and flagged as not heard. */
function signedOff(prep: Preparation): Preparation {
  return {
    ...prep,
    markers: prep.markers.map((m) => {
      const own = { id: m.id, beat: m.beat, kind: m.kind }
      return m.label ? { ...own, label: m.label } : own
    }),
    confirmed: true,
    quick: true,
  }
}

const formatTag = (bpm: number | undefined): string => (bpm === undefined ? '?' : Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(2))
