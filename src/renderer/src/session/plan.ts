/**
 * Pure helpers of the session controller: when a record counts as not ready
 * for its transition, how far away the lock is, and how to explain a playlist
 * that cannot be played. No engine, no stores.
 */
import { recordStatus } from '@core/structure'
import type { Play, Playlist, RecordAnalysis, RecordId, SelectorRecord, Transition } from '@shared/types'

/**
 * How close to its transition an unscheduled deck may get before the
 * controller stops trusting it to make it: from here on the outgoing record is
 * kept at full level instead of being faded into nothing.
 */
export const HOLD_MARGIN_BEATS = 0.5
/**
 * Room between "the late deck is on" and the first move of its re-timed
 * transition, so the automation has reached the audio thread before that move.
 * The deck itself comes on with its bands shut (the engine's `holdDeckSilent`),
 * so nothing of it is heard in between.
 */
export const JOIN_LEAD_BEATS = 0.125
// The re-timing of a transition for a late deck is part of the plan and lives in core; re-exported for this module's users.
export { LATE_FADE_IN_BEATS, MIN_LATE_WINDOW_BEATS, delayTransition } from '@core/transition'

export interface LockInfo {
  playId: string
  transitionId: string
  /** README 10: no longer enough time to change the choice of record. */
  locked: boolean
  /**
   * The choice of record can no longer change: locked, or so close to the lock-in that another record could not be
   * loaded before it (`SessionPlanner.choiceClosed`, #16). The lock-in itself, its countdown and its marker do not move.
   */
  choiceClosed: boolean
  /** Master beat from which the upcoming record is locked in. */
  lockMasterBeat: number
  /** Master beat on which the transition starts (the upcoming Preprime Break). */
  startMasterBeat: number
  /** 0 once locked. */
  beatsUntilLock: number
  secondsUntilLock: number
  /** 0 once the transition has started. */
  beatsUntilStart: number
  secondsUntilStart: number
}

/** Lock state of the upcoming play at `nowMasterBeat`; null when nothing is planned. */
export function lockInfoOf(
  upcoming: Pick<Play, 'id'> | undefined,
  transition: Pick<Transition, 'id' | 'startMasterBeat'> | undefined,
  lockLeadBeats: number,
  nowMasterBeat: number,
  targetBpm: number,
  loadLeadBeats = 0,
): LockInfo | null {
  if (!upcoming || !transition) return null
  const secPerBeat = targetBpm > 0 ? 60 / targetBpm : 0
  const lockMasterBeat = transition.startMasterBeat - lockLeadBeats
  const beatsUntilLock = Math.max(0, lockMasterBeat - nowMasterBeat)
  const beatsUntilStart = Math.max(0, transition.startMasterBeat - nowMasterBeat)
  return {
    playId: upcoming.id,
    transitionId: transition.id,
    locked: nowMasterBeat >= lockMasterBeat,
    choiceClosed: nowMasterBeat >= lockMasterBeat - Math.max(0, loadLeadBeats),
    lockMasterBeat,
    startMasterBeat: transition.startMasterBeat,
    beatsUntilLock,
    secondsUntilLock: beatsUntilLock * secPerBeat,
    beatsUntilStart,
    secondsUntilStart: beatsUntilStart * secPerBeat,
  }
}

/**
 * Below this many seconds between a record taking the floor alone and its next record locking in, the
 * human barely has time to look at the choice, let alone change it: the panel says so.
 */
export const SHORT_CHOICE_SEC = 30

/**
 * Seconds the human has to change the next record, counted from the end of the transition into the record
 * playing now (when it plays alone) to the lock. Short records, or ones whose Prime Drop sits close to
 * the end, leave little; null when there is no earlier transition to count from.
 */
export function choiceWindowSec(lockMasterBeat: number, soloFromMasterBeat: number | undefined, targetBpm: number): number | null {
  if (soloFromMasterBeat === undefined || !(targetBpm > 0)) return null
  return Math.max(0, ((lockMasterBeat - soloFromMasterBeat) * 60) / targetBpm)
}

/** The same lock, rounded to whole beats and seconds: changes about once a beat, so it is cheap to render from. */
export function coarseLock(lock: LockInfo | null): LockInfo | null {
  if (!lock) return null
  return {
    ...lock,
    beatsUntilLock: Math.ceil(lock.beatsUntilLock),
    secondsUntilLock: Math.ceil(lock.secondsUntilLock),
    beatsUntilStart: Math.ceil(lock.beatsUntilStart),
    secondsUntilStart: Math.ceil(lock.secondsUntilStart),
  }
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

export interface PlaylistReadiness {
  total: number
  wanted: number
  acquired: number
  prepared: number
  /** Prepared by the record's own account, but the analysis the planner needs is not in memory or is out of date. */
  preparedWithoutAnalysis: number
}

export function playlistReadiness(
  playlist: Pick<Playlist, 'recordIds'>,
  records: readonly SelectorRecord[],
  getAnalysis: (recordId: RecordId) => RecordAnalysis | null | undefined,
): PlaylistReadiness {
  const byId = new Map(records.map((record) => [record.id, record]))
  const readiness: PlaylistReadiness = { total: 0, wanted: 0, acquired: 0, prepared: 0, preparedWithoutAnalysis: 0 }
  for (const id of playlist.recordIds) {
    const record = byId.get(id)
    if (!record) continue
    readiness.total += 1
    const status = recordStatus(record)
    readiness[status] += 1
    if (status === 'prepared' && !getAnalysis(id)) readiness.preparedWithoutAnalysis += 1
  }
  return readiness
}

/**
 * Why a playlist cannot be played and what to do about it (README 7: every
 * record must be prepared by hand before it may enter a mix).
 */
export function describeUnplayablePlaylist(playlist: Pick<Playlist, 'name'>, readiness: PlaylistReadiness): string {
  const name = `"${playlist.name}"`
  if (readiness.total === 0) {
    return `Playlist ${name} is empty. Add records to it (sync it, or import audio files), prepare them, then start again.`
  }
  const counts = `${readiness.wanted} wanted (no audio yet), ${readiness.acquired} acquired (audio, but not prepared), ${readiness.prepared} prepared`
  if (readiness.prepared === 0) {
    const first = readiness.acquired > 0
      ? 'Open an acquired record in Prepare: set its beat grid, label the Drops and Breaks, choose the Prime Drop and confirm.'
      : 'Get the audio for a record first (find it on Beatport or attach a file), then prepare it.'
    return `Playlist ${name} has no playable record: of ${plural(readiness.total, 'record')}, ${counts}. ${first}`
  }
  if (readiness.preparedWithoutAnalysis >= readiness.prepared) {
    return `Playlist ${name} has ${plural(readiness.prepared, 'prepared record')}, but ${readiness.prepared === 1 ? 'its analysis is' : 'their analyses are'} missing or out of date (${counts}). Open ${readiness.prepared === 1 ? 'it' : 'them'} in Prepare so the analysis is rebuilt, then start again.`
  }
  return `Playlist ${name} could not be started (${counts}).`
}
