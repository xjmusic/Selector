/**
 * Conversions between a record's own beats and the session's master beats.
 *
 * Every record is stretched to the target BPM (README 9a) so the mapping is a
 * pure offset: a play's Preprime Break sits on `anchorMasterBeat` (README 9f).
 */
import type { Play } from '@shared/types'

type Anchored = Pick<Play, 'anchorMasterBeat' | 'prime'>

export function masterBeatOf(play: Anchored, recordBeat: number): number {
  return play.anchorMasterBeat + (recordBeat - play.prime.preprimeBreakBeat)
}

export function recordBeatOf(play: Anchored, masterBeat: number): number {
  return play.prime.preprimeBreakBeat + (masterBeat - play.anchorMasterBeat)
}

/** Master beat at which the play's audio starts. */
export function playStartMasterBeat(play: Pick<Play, 'anchorMasterBeat' | 'prime' | 'startRecordBeat'>): number {
  return masterBeatOf(play, play.startRecordBeat)
}

/** Master beat at which the play's audio stops (exclusive). */
export function playEndMasterBeat(play: Pick<Play, 'anchorMasterBeat' | 'prime' | 'endRecordBeat'>): number {
  return masterBeatOf(play, play.endRecordBeat)
}

export function primeDropMasterBeat(play: Anchored): number {
  return masterBeatOf(play, play.prime.primeDropBeat)
}

export function postprimeBreakMasterBeat(play: Anchored): number {
  return masterBeatOf(play, play.prime.postprimeBreakBeat)
}

/** Record beat where the audio file runs out, regardless of where the mix cuts it. */
export function audioEndRecordBeat(play: Pick<Play, 'prime'>): number {
  return play.prime.postprimeBreakBeat + play.prime.mixOutBeats
}

/** Master beat where the play's audio file runs out. */
export function audioEndMasterBeat(play: Anchored): number {
  return masterBeatOf(play, audioEndRecordBeat(play))
}

/**
 * Record beat by which the mix out of this play is over: the end of its audio, or the next Drop after its
 * Postprime Break when one is labelled (that Drop must not play under the next record's Preprime Break).
 */
export function mixOutEndRecordBeat(play: Pick<Play, 'prime'>): number {
  const runway = play.prime.postprimeBreakBeats
  return play.prime.postprimeBreakBeat + (runway !== undefined && runway > 0 ? Math.min(runway, play.prime.mixOutBeats) : play.prime.mixOutBeats)
}

/** Master beat of `mixOutEndRecordBeat`. */
export function mixOutEndMasterBeat(play: Anchored): number {
  return masterBeatOf(play, mixOutEndRecordBeat(play))
}

/** Where the following record's Preprime Break must land (README 9f). */
export function nextAnchorMasterBeat(play: Anchored): number {
  return play.anchorMasterBeat + (play.prime.postprimeBreakBeat - play.prime.preprimeBreakBeat)
}
