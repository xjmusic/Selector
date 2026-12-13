/**
 * Pure views of the plan the screen draws from: what the automation has each
 * band of a play at on any master beat, where a deck is inside its record, and
 * the facts shown on a deck strip.
 */
import { barNumberOf } from '@core/grid'
import { camelotRelation, describeCamelotMove } from '@core/harmony'
import { masterBeatOf, primeDropMasterBeat } from '@core/timeline'
import { bandGainsAt } from '@core/transition'
import { BANDS } from '@shared/types'
import type { Band, Meter, Play, PlayId, Section, SectionRole, Transition } from '@shared/types'
import type { DeckUserState } from '../engine/MixEngine'

export const ROLE_LABEL: Record<SectionRole, string> = {
  intro: 'Intro',
  drop: 'Drop',
  break: 'Break',
  'preprime-break': 'Preprime Break',
  'prime-drop': 'Prime Drop',
  'postprime-break': 'Postprime Break',
}

export interface PlayTransitions {
  /** The transition that brings this play in (undefined for the first record). */
  incoming?: Transition
  /** The transition that takes it out, once planned. */
  outgoing?: Transition
}

export function transitionsOf(playId: PlayId, transitions: readonly Transition[]): PlayTransitions {
  return {
    incoming: transitions.find((t) => t.toPlayId === playId),
    outgoing: transitions.find((t) => t.fromPlayId === playId),
  }
}

/** Planned automation gain of one band of a play at a master beat, along the band's fade law: fade-in × fade-out. */
export function plannedGain(links: PlayTransitions, band: Band, masterBeat: number): number {
  const fadeIn = links.incoming ? bandGainsAt(band, links.incoming.moves[band], masterBeat).in : 1
  const fadeOut = links.outgoing ? bandGainsAt(band, links.outgoing.moves[band], masterBeat).out : 1
  return fadeIn * fadeOut
}

/** Master beats at which a play's planned gain of `band` changes slope, ascending. */
export function gainBreakpoints(links: PlayTransitions, band: Band): number[] {
  const points: number[] = []
  if (links.incoming) points.push(links.incoming.moves[band].inStart, links.incoming.moves[band].inEnd)
  if (links.outgoing) points.push(links.outgoing.moves[band].outStart, links.outgoing.moves[band].outEnd)
  return points.sort((a, b) => a - b)
}

/** What the human's knobs do to a band, 0..1 for display (a boost above unity still shows as full). */
export function userBandGain(user: Pick<DeckUserState, 'eq' | 'kill' | 'fader'> | undefined, band: Band): number {
  if (!user) return 1
  if (user.kill[band]) return 0
  return Math.min(1, Math.max(0, user.eq[band])) * Math.min(1, Math.max(0, user.fader))
}

export function userBandGains(user: Pick<DeckUserState, 'eq' | 'kill' | 'fader'> | undefined): Record<Band, number> {
  return { low: userBandGain(user, 'low'), mid: userBandGain(user, 'mid'), high: userBandGain(user, 'high') }
}

/** True when every band of the user's deck controls is untouched. */
export function isNeutral(user: DeckUserState): boolean {
  return BANDS.every((band) => user.eq[band] === 1 && !user.kill[band]) && user.filter === 0 && user.echo === 0 && !user.echoOut && user.fader === 1
}

// --- position inside the record -----------------------------------------------------

export interface DeckPosition {
  section?: Section
  /** 1-based bar and beat counted from the start of the section. */
  barInSection: number
  beatInBar: number
  /** 1-based bar of the whole record (the record's own meter). */
  recordBar: number
  /** The next labelled beat ahead. */
  nextMarker?: { role: SectionRole; beats: number }
  /** Beats until the Prime Drop; undefined once it has passed. */
  beatsToPrime?: number
  /** Beats left of the solo Prime Drop section while inside it. */
  primeBeatsLeft?: number
  /** Beats until this record's Postprime Break, where the next record comes in; undefined once passed. */
  beatsToMixOut?: number
}

export function deckPosition(sections: readonly Section[], meter: Meter, play: Pick<Play, 'prime'>, recordBeat: number): DeckPosition {
  const beat = Math.floor(recordBeat + 1e-6)
  const section = sections.find((s) => recordBeat >= s.startBeat && recordBeat < s.endBeat)
  const into = section ? Math.max(0, beat - section.startBeat) : 0
  const next = sections.find((s) => s.startBeat > recordBeat && s.role !== 'intro')
  const { primeDropBeat, postprimeBreakBeat } = play.prime
  return {
    section,
    barInSection: Math.floor(into / meter.beatsPerBar) + 1,
    beatInBar: (into % meter.beatsPerBar) + 1,
    recordBar: barNumberOf(meter, beat),
    nextMarker: next ? { role: next.role, beats: next.startBeat - recordBeat } : undefined,
    beatsToPrime: recordBeat < primeDropBeat ? primeDropBeat - recordBeat : undefined,
    primeBeatsLeft: recordBeat >= primeDropBeat && recordBeat < postprimeBreakBeat ? postprimeBreakBeat - recordBeat : undefined,
    beatsToMixOut: recordBeat < postprimeBreakBeat ? postprimeBreakBeat - recordBeat : undefined,
  }
}

/** Whole beats left, never showing 0 before the moment has actually arrived. */
export const beatsLeft = (beats: number): number => Math.max(0, Math.ceil(beats - 1e-6))

// --- deck facts ------------------------------------------------------------------------

/** Time-stretch applied to reach the session tempo, in percent (README 9a). */
export function stretchPercent(originalBpm: number, targetBpm: number): number {
  return originalBpm > 0 ? (targetBpm / originalBpm - 1) * 100 : 0
}

/**
 * A stretch beyond this many percent is shown in the warning colour: past it a
 * time-stretch starts to colour the sound, and a record that far off the set's
 * tempo is worth a second look (README 9a).
 */
export const STRETCH_WARN_PERCENT = 8

export const isHardStretch = (percent: number): boolean => Math.abs(percent) > STRETCH_WARN_PERCENT

export function formatStretch(percent: number): string {
  const rounded = Math.round(percent * 10) / 10
  if (rounded === 0) return '±0.0%'
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}%`
}

export function formatHz(hz: number): string {
  if (!Number.isFinite(hz)) return '–'
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`
}

export type HarmonyTone = 'ok' | 'warn' | 'danger'

/** How a deck's key sits against the other deck's, with a traffic-light tone for the pill. */
export function harmonicRelation(camelot: string | undefined, otherCamelot: string | undefined): { text: string; tone: HarmonyTone } | null {
  if (!camelot || !otherCamelot) return null
  const relation = camelotRelation(camelot, otherCamelot)
  if (!relation) return null
  const distance = relation.steps + (relation.sameLetter ? 0 : 1)
  return { text: describeCamelotMove(otherCamelot, camelot), tone: distance <= 1 ? 'ok' : distance <= 2 ? 'warn' : 'danger' }
}

/** Master-beat span in which a play's Prime Drop section sounds alone (README 9e). */
export function soloSpan(play: Play): { from: number; to: number } {
  return { from: primeDropMasterBeat(play), to: masterBeatOf(play, play.prime.postprimeBreakBeat) }
}
