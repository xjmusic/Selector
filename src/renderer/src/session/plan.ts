/**
 * Pure helpers of the session controller: what the engine should be told when
 * a record was not ready for its transition, how far away the lock is, and
 * how to explain a playlist that cannot be played. No engine, no stores.
 */
import { recordStatus } from '@core/structure'
import { BANDS } from '@shared/types'
import type { BandMove, Play, Playlist, RecordAnalysis, RecordId, SelectorRecord, Transition } from '@shared/types'

/**
 * How close to its transition an unscheduled deck may get before the
 * controller stops trusting it to make it: from here on the outgoing record is
 * kept at full level instead of being faded into nothing.
 */
export const HOLD_MARGIN_BEATS = 0.5
/** Room between "the late deck is on" and the first move of its transition, so the automation is in place before it is heard. */
export const JOIN_LEAD_BEATS = 0.125
/** A late record still gets at least this long a blend when the outgoing audio allows it. */
export const MIN_LATE_WINDOW_BEATS = 4
/** Fade-in of a late record that has nothing left to blend with. */
export const LATE_FADE_IN_BEATS = 1

/**
 * The transition as it can still be played when the incoming deck only came on
 * at `joinBeat`, after the planned start. The planned choreography is kept and
 * compressed into what is left of the window (order of the moves, and with it
 * "never two basses at once", survives a monotone remap). If almost nothing is
 * left the window is extended into the outgoing record's remaining audio; if
 * the outgoing record is already over, the incoming one simply fades in.
 *
 * `startMasterBeat` stays the planned one (it is the incoming anchor, README
 * 9f, and bars are counted from it); `endMasterBeat` is where the moves now end.
 */
export function delayTransition(transition: Transition, joinBeat: number, outgoingAudioEndMasterBeat: number): Transition {
  const { startMasterBeat: start, endMasterBeat: end } = transition
  if (!(joinBeat > start)) return transition

  if (joinBeat >= outgoingAudioEndMasterBeat) {
    const fadeEnd = joinBeat + LATE_FADE_IN_BEATS
    const moves = mapMoves(transition, () => ({ outStart: joinBeat, outEnd: joinBeat, inStart: joinBeat, inEnd: fadeEnd }))
    return {
      ...transition,
      moves,
      endMasterBeat: fadeEnd,
      lowSwapMasterBeat: joinBeat,
      rationale: [
        ...transition.rationale,
        `Delayed: the incoming record was only ready on master beat ${joinBeat.toFixed(1)}, after the outgoing audio had ended, so it fades in on its own over ${LATE_FADE_IN_BEATS} beat.`,
      ],
    }
  }

  const newEnd = Math.min(outgoingAudioEndMasterBeat, Math.max(end, joinBeat + MIN_LATE_WINDOW_BEATS))
  const span = end - start
  const scale = span > 0 ? (newEnd - joinBeat) / span : 0
  const map = (beat: number): number => joinBeat + (Math.min(end, Math.max(start, beat)) - start) * scale
  const moves = mapMoves(transition, (move) => ({
    outStart: map(move.outStart),
    outEnd: map(move.outEnd),
    inStart: map(move.inStart),
    inEnd: map(move.inEnd),
  }))
  return {
    ...transition,
    moves,
    endMasterBeat: newEnd,
    lowSwapMasterBeat: map(transition.lowSwapMasterBeat),
    rationale: [
      ...transition.rationale,
      `Delayed: the incoming record was only ready on master beat ${joinBeat.toFixed(1)} (${(joinBeat - start).toFixed(1)} beats late), so the planned moves were compressed into the ${(newEnd - joinBeat).toFixed(1)} beats up to master beat ${newEnd.toFixed(1)}.`,
    ],
  }
}

function mapMoves(transition: Transition, remap: (move: BandMove) => BandMove): Transition['moves'] {
  const moves = { ...transition.moves }
  for (const band of BANDS) {
    const source = transition.moves[band]
    moves[band] = { ...remap(source), ...(source.edited ? { edited: true } : {}) }
  }
  return moves
}

export interface LockInfo {
  playId: string
  transitionId: string
  /** README 10: no longer enough time to change the choice of record. */
  locked: boolean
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
    lockMasterBeat,
    startMasterBeat: transition.startMasterBeat,
    beatsUntilLock,
    secondsUntilLock: beatsUntilLock * secPerBeat,
    beatsUntilStart,
    secondsUntilStart: beatsUntilStart * secPerBeat,
  }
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
