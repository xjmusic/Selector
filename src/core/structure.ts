/**
 * Structure of a prepared record: validation of the human's labels (README 8a–8d)
 * and the sections derived from them. Insights (8e) live in `insights.ts`.
 */
import { ANALYSIS_VERSION } from '@shared/types'
import type {
  Marker,
  Meter,
  Preparation,
  PrimeStructure,
  RecordAnalysis,
  RecordStatus,
  RecordStructure,
  Section,
  SectionRole,
  SelectorRecord,
  ValidationIssue,
} from '@shared/types'
import { formatBars, plural } from './format'
import {
  MAX_BPM,
  MIN_BPM,
  analysisKeyFor,
  barNumberOf,
  barsBetween,
  beatCountFor,
  gridKey,
  isBarStart,
  isUsableGrid,
  isWholePhrases,
} from './grid'
import { buildInsights } from './insights'
import { meanEnergyByBand } from './similarity'

/** README 8c asks for "approximately a dozen" labels; outside this range the human is nudged. */
export const MIN_EXPECTED_MARKERS = 6
export const MAX_EXPECTED_MARKERS = 20
/** A runway shorter than this leaves too little room to choreograph a transition. */
export const MIN_RUNWAY_BARS = 8
/**
 * Below this many bars a file is a stab, a drop-in or an ident, not a record to mix: there is no room for one
 * 4-bar phrase each of Preprime Break, Prime Drop and Postprime Break. About 22 seconds at 128 BPM, so a short
 * radio edit or a 45-second jingle still qualifies; runways shorter than comfortable are warnings, not this.
 */
export const MIN_MIXABLE_BARS = 12
/** Tempo assumed for the length check before the record has a grid. */
const ASSUMED_BPM = 120

/** True when the audio is too short to mix at all (see MIN_MIXABLE_BARS). Unknown length is not too short. */
export function isTooShortToMix(durationSec: number | undefined, bpm: number | undefined, beatsPerBar = 4): boolean {
  if (durationSec === undefined || !(durationSec > 0)) return false
  const tempo = bpm !== undefined && bpm > 0 ? bpm : ASSUMED_BPM
  return (durationSec * tempo) / 60 < MIN_MIXABLE_BARS * Math.max(1, beatsPerBar)
}

/** "Too short to mix (0:12): …", the one thing worth saying about such a file. */
export function tooShortMessage(durationSec: number): string {
  const whole = Math.round(durationSec)
  const clock = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  return `Too short to mix (${clock}): XJ Selector needs room for a Preprime Break, a Prime Drop and a Postprime Break, at least ${MIN_MIXABLE_BARS} bars in all.`
}

/** Used only to keep deriving sections when the meter itself is invalid (which is reported as an error). */
const FALLBACK_METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }

export function isUsableMeter(meter: Meter | undefined): meter is Meter {
  return (
    meter !== undefined &&
    Number.isInteger(meter.beatsPerBar) &&
    meter.beatsPerBar >= 1 &&
    Number.isInteger(meter.downbeatOffset) &&
    meter.downbeatOffset >= 0 &&
    meter.downbeatOffset < meter.beatsPerBar
  )
}

function markerName(marker: Marker, role?: SectionRole): string {
  const base =
    role === 'prime-drop'
      ? 'Prime Drop'
      : role === 'preprime-break'
        ? 'Preprime Break'
        : role === 'postprime-break'
          ? 'Postprime Break'
          : marker.kind === 'drop'
            ? 'Drop'
            : 'Break'
  return marker.label ? `${base} "${marker.label}"` : base
}

function validateGridAndMeter(prep: Preparation, issues: ValidationIssue[]): void {
  const { grid, meter } = prep
  if (!grid) {
    issues.push({ severity: 'error', code: 'grid.missing', message: 'No beat grid: set the tempo and the first beat.' })
  } else {
    if (!Number.isFinite(grid.bpm) || grid.bpm < MIN_BPM || grid.bpm > MAX_BPM) {
      issues.push({
        severity: 'error',
        code: 'grid.bpm',
        message: `Tempo must be between ${MIN_BPM} and ${MAX_BPM} BPM.`,
      })
    }
    if (!Number.isFinite(grid.firstBeatSec)) {
      issues.push({ severity: 'error', code: 'grid.firstBeat', message: 'The position of the first beat is not a number.' })
    }
  }
  if (!meter) {
    issues.push({ severity: 'error', code: 'meter.missing', message: 'No meter: set the beats per bar.' })
  } else {
    if (!Number.isInteger(meter.beatsPerBar) || meter.beatsPerBar < 1) {
      issues.push({ severity: 'error', code: 'meter.beatsPerBar', message: 'Beats per bar must be a whole number of at least 1.' })
    } else if (
      !Number.isInteger(meter.downbeatOffset) ||
      meter.downbeatOffset < 0 ||
      meter.downbeatOffset >= meter.beatsPerBar
    ) {
      issues.push({
        severity: 'error',
        code: 'meter.downbeatOffset',
        message: `The downbeat must be one of the first ${meter.beatsPerBar} beats.`,
      })
    }
  }
}

/** Markers that can be placed on the grid, in beat order, with at most one per beat. */
function validateMarkers(prep: Preparation, beatCount: number, issues: ValidationIssue[]): Marker[] {
  const placeable: Marker[] = []
  for (const marker of prep.markers) {
    if (!Number.isInteger(marker.beat) || marker.beat < 0) {
      issues.push({
        severity: 'error',
        code: 'marker.beat.invalid',
        message: `${markerName(marker)} is not on a whole, non-negative beat.`,
        markerId: marker.id,
      })
      continue
    }
    if (beatCount > 0 && marker.beat >= beatCount) {
      issues.push({
        severity: 'error',
        code: 'marker.beat.beyond',
        message: `${markerName(marker)} at beat ${marker.beat} is past the end of the audio (${plural(beatCount, 'beat')}).`,
        markerId: marker.id,
      })
      continue
    }
    placeable.push(marker)
  }
  // Stable sort keeps the human's order for markers sharing a beat, so the first one wins.
  placeable.sort((a, b) => a.beat - b.beat)
  const unique: Marker[] = []
  for (const marker of placeable) {
    const previous = unique[unique.length - 1]
    if (previous && previous.beat === marker.beat) {
      issues.push({
        severity: 'error',
        code: 'marker.duplicate',
        message: `Two markers share beat ${marker.beat}; a beat can be a Drop or a Break, not both.`,
        markerId: marker.id,
      })
      continue
    }
    unique.push(marker)
  }
  return unique
}

function findPrime(
  prep: Preparation,
  markers: readonly Marker[],
  beatCount: number,
  issues: ValidationIssue[],
): { prime?: PrimeStructure; primeMarker?: Marker; preprime?: Marker; postprime?: Marker } {
  if (prep.primeDropMarkerId === undefined) {
    issues.push({ severity: 'error', code: 'prime.missing', message: 'No Prime Drop: designate the signature drop of the record.' })
    return {}
  }
  const primeMarker = markers.find((m) => m.id === prep.primeDropMarkerId)
  if (!primeMarker || primeMarker.kind !== 'drop') {
    issues.push({
      severity: 'error',
      code: 'prime.notDrop',
      message: primeMarker
        ? 'The Prime Drop must be a Drop, but the designated label is a Break.'
        : 'The designated Prime Drop no longer exists (or sits on an invalid beat).',
      markerId: prep.primeDropMarkerId,
    })
    return {}
  }
  let preprime: Marker | undefined
  let postprime: Marker | undefined
  for (const marker of markers) {
    if (marker.kind !== 'break') continue
    if (marker.beat < primeMarker.beat) preprime = marker
    else if (marker.beat > primeMarker.beat && !postprime) postprime = marker
  }
  if (!preprime) {
    issues.push({
      severity: 'error',
      code: 'prime.noBreakBefore',
      message: 'The Prime Drop needs at least one Break before it (the Preprime Break, where this record is mixed in).',
      markerId: primeMarker.id,
    })
  }
  if (!postprime) {
    issues.push({
      severity: 'error',
      code: 'prime.noBreakAfter',
      message: 'The Prime Drop needs at least one Break after it (the Postprime Break, where the next record is mixed in).',
      markerId: primeMarker.id,
    })
  }
  if (!preprime || !postprime) return { primeMarker, preprime, postprime }
  const nextDrop = markers.find((m) => m.kind === 'drop' && m.beat > postprime.beat)
  return {
    primeMarker,
    preprime,
    postprime,
    prime: {
      preprimeBreakBeat: preprime.beat,
      primeDropBeat: primeMarker.beat,
      postprimeBreakBeat: postprime.beat,
      mixInBeats: primeMarker.beat - preprime.beat,
      primeBeats: postprime.beat - primeMarker.beat,
      mixOutBeats: beatCount > 0 ? beatCount - postprime.beat : 0,
      ...(nextDrop ? { postprimeBreakBeats: nextDrop.beat - postprime.beat } : {}),
    },
  }
}

function buildSections(
  markers: readonly Marker[],
  meter: Meter,
  beatCount: number,
  roleOf: (marker: Marker) => SectionRole,
  analysis: RecordAnalysis | undefined,
): Section[] {
  const sections: Section[] = []
  const lastBeat = markers.length > 0 ? markers[markers.length - 1].beat : 0
  // With an unknown beat count the final section cannot be measured; it is given zero length rather than a guess.
  const end = beatCount > 0 ? beatCount : lastBeat
  const push = (
    role: SectionRole,
    kind: Section['kind'],
    startBeat: number,
    endBeat: number,
    markerId?: string,
  ): void => {
    const beats = Math.max(0, endBeat - startBeat)
    const section: Section = {
      index: sections.length,
      role,
      kind,
      startBeat,
      endBeat: startBeat + beats,
      beats,
      bars: barsBetween(meter, startBeat, startBeat + beats),
      barAligned: isBarStart(meter, startBeat),
      phraseAligned: isWholePhrases(meter, beats),
    }
    if (markerId !== undefined) section.markerId = markerId
    if (analysis && beats > 0) section.energy = meanEnergyByBand(analysis, startBeat, startBeat + beats)
    sections.push(section)
  }
  const firstMarkerBeat = markers.length > 0 ? markers[0].beat : end
  if (firstMarkerBeat > 0) push('intro', 'intro', 0, firstMarkerBeat)
  markers.forEach((marker, i) => {
    const next = i + 1 < markers.length ? markers[i + 1].beat : end
    push(roleOf(marker), marker.kind, marker.beat, next, marker.id)
  })
  return sections
}

function addWarnings(
  prep: Preparation,
  markers: readonly Marker[],
  sections: readonly Section[],
  meter: Meter,
  prime: PrimeStructure | undefined,
  beatCount: number,
  roleOf: (marker: Marker) => SectionRole,
  issues: ValidationIssue[],
): void {
  for (const marker of markers) {
    if (!isBarStart(meter, marker.beat)) {
      issues.push({
        severity: 'warning',
        code: 'marker.offBar',
        message: `${markerName(marker, roleOf(marker))} at beat ${marker.beat} is not on a bar line (bar ${barNumberOf(meter, marker.beat)}).`,
        markerId: marker.id,
      })
    }
  }
  sections.forEach((section, i) => {
    // The intro and the tail simply run to the edges of the file; only labelled-to-labelled spans are phrases.
    const isLast = i === sections.length - 1
    if (section.role === 'intro' || isLast || section.beats === 0 || section.phraseAligned) return
    const marker = markers.find((m) => m.id === section.markerId)
    issues.push({
      severity: 'warning',
      code: 'section.phrase',
      message: `${marker ? markerName(marker, section.role) : 'Section'} at beat ${section.startBeat} runs ${formatBars(section.bars)}, not a whole number of 4-bar phrases.`,
      markerId: section.markerId,
    })
  })
  if (prep.markers.length < MIN_EXPECTED_MARKERS || prep.markers.length > MAX_EXPECTED_MARKERS) {
    issues.push({
      severity: 'warning',
      code: 'markers.count',
      // README 8c asks for about a dozen; records prepared from suggestions often carry fewer and play fine, so this
      // reads as advice rather than as something missing.
      message: `${plural(prep.markers.length, 'marker')} set; most records have 6 to 12 Drops and Breaks, and more labels give the planner more places to mix.`,
    })
  }
  if (markers.length > 0 && markers[0].beat === 0) {
    issues.push({
      severity: 'warning',
      code: 'intro.none',
      message: 'The first marker sits on beat 0, so the record has no intro before it.',
      markerId: markers[0].id,
    })
  }
  if (prime) {
    const minRunway = MIN_RUNWAY_BARS * meter.beatsPerBar
    if (prime.mixInBeats < minRunway) {
      issues.push({
        severity: 'warning',
        code: 'runway.mixIn.short',
        message: `Only ${formatBars(prime.mixInBeats / meter.beatsPerBar)} from the Preprime Break to the Prime Drop; transitions into this record will be rushed (${MIN_RUNWAY_BARS} bars or more is comfortable).`,
      })
    }
    if (prime.postprimeBreakBeats !== undefined && prime.postprimeBreakBeats < minRunway && prime.postprimeBreakBeats < prime.mixOutBeats) {
      issues.push({
        severity: 'warning',
        code: 'runway.postprime.short',
        message: `The Postprime Break is only ${formatBars(prime.postprimeBreakBeats / meter.beatsPerBar)} before the next Drop; the mix out of this record ends there, so transitions out of it will be short (${MIN_RUNWAY_BARS} bars or more is comfortable). Move the next Drop later, or choose another Prime Drop.`,
      })
    } else if (beatCount > 0 && prime.mixOutBeats < minRunway) {
      issues.push({
        severity: 'warning',
        code: 'runway.mixOut.short',
        message: `Only ${formatBars(prime.mixOutBeats / meter.beatsPerBar)} of audio after the Postprime Break; transitions out of this record will be rushed (${MIN_RUNWAY_BARS} bars or more is comfortable).`,
      })
    }
  }
}

/**
 * Validates a preparation and derives its sections, prime structure and insights.
 * `beatCount` is the number of whole grid beats in the audio, or 0 if not yet known.
 */
export function analyzeStructure(prep: Preparation, beatCount: number, analysis?: RecordAnalysis): RecordStructure {
  const total = Number.isFinite(beatCount) && beatCount > 0 ? Math.floor(beatCount) : 0
  const issues: ValidationIssue[] = []
  validateGridAndMeter(prep, issues)
  const markers = validateMarkers(prep, total, issues)
  const { prime, primeMarker, preprime, postprime } = findPrime(prep, markers, total, issues)
  const meter = isUsableMeter(prep.meter) ? prep.meter : FALLBACK_METER
  const roleOf = (marker: Marker): SectionRole => {
    if (marker === primeMarker) return 'prime-drop'
    // The neighbouring breaks only carry their special role once the whole prime structure exists.
    if (prime && marker === preprime) return 'preprime-break'
    if (prime && marker === postprime) return 'postprime-break'
    return marker.kind
  }
  const sections = buildSections(markers, meter, total, roleOf, analysis)
  addWarnings(prep, markers, sections, meter, prime, total, roleOf, issues)
  if (total > 0 && total < MIN_MIXABLE_BARS * meter.beatsPerBar && isUsableGrid(prep.grid)) {
    // One clear sentence instead of a list of everything a stab lacks (no Prime Drop, too few markers, short runways).
    const durationSec = (total * 60) / prep.grid.bpm
    for (let i = issues.length - 1; i >= 0; i--) if (/^(prime|markers|runway)\./.test(issues[i].code)) issues.splice(i, 1)
    issues.unshift({ severity: 'error', code: 'record.tooShort', message: tooShortMessage(durationSec) })
  }
  const valid = !issues.some((issue) => issue.severity === 'error')
  const structure: RecordStructure = { valid, issues, sections, beatCount: total, insights: [] }
  if (prime) structure.prime = prime
  structure.insights = buildInsights({ prep, meter, sections, prime, beatCount: total, analysis, issues })
  return structure
}

export type Playability =
  | { playable: true; structure: RecordStructure & { prime: PrimeStructure }; analysis: RecordAnalysis }
  | { playable: false; reason: string }

/** Whether a record may enter the mix, and if not, the reason shown to the human. */
export function playabilityOf(record: SelectorRecord, analysis: RecordAnalysis | null | undefined): Playability {
  if (!record.audio) return { playable: false, reason: 'no audio file yet' }
  if (!record.prep.confirmed) {
    // A record nobody has worked on is simply not prepared yet; one with labels of the human's own is waiting for its sign-off.
    const started = record.prep.primeDropMarkerId !== undefined || record.prep.markers.some((m) => !m.suggested)
    return { playable: false, reason: started ? 'preparation not confirmed' : 'not prepared yet' }
  }
  if (!isUsableGrid(record.prep.grid)) return { playable: false, reason: 'no valid beat grid' }
  if (!analysis) return { playable: false, reason: 'analysis missing' }
  if (analysis.version !== ANALYSIS_VERSION || analysis.gridKey !== gridKey(record.prep.grid)) {
    return { playable: false, reason: 'analysis is stale (grid or analysis version changed)' }
  }
  const structure = analyzeStructure(record.prep, analysis.beatCount, analysis)
  if (!structure.valid || !structure.prime) {
    const firstError = structure.issues.find((issue) => issue.severity === 'error')
    return { playable: false, reason: `invalid structure: ${firstError?.message ?? 'unknown problem'}` }
  }
  return { playable: true, structure: { ...structure, prime: structure.prime }, analysis }
}

export function isPlayable(record: SelectorRecord, analysis: RecordAnalysis | null | undefined): boolean {
  return playabilityOf(record, analysis).playable
}

/**
 * Lifecycle status from the record alone (README 7). The cached analysis is
 * judged by `analysisKey`, so the library can be listed without loading it.
 */
export function recordStatus(record: SelectorRecord): RecordStatus {
  if (!record.audio) return 'wanted'
  const { prep } = record
  if (!prep.confirmed || !isUsableGrid(prep.grid)) return 'acquired'
  if (record.analysisKey !== analysisKeyFor(prep.grid)) return 'acquired'
  const beatCount = record.audio.durationSec !== undefined ? beatCountFor(prep.grid, record.audio.durationSec) : 0
  return analyzeStructure(prep, beatCount).valid ? 'prepared' : 'acquired'
}

