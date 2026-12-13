/**
 * What the tutorial knows about the user, read from the app's real state:
 * the library, the analysis queue, the session and the Prepare screen. Pure
 * (the stores are read by the caller), so every rule here is unit-tested.
 *
 * "Own" records are everything but the synthesized demo crate: the tutorial
 * is about the user's music, and the demo is a detour that never counts.
 */
import { DEMO_ARTIST, type LibrarySnapshot, type PlaylistId, type RecordId, type SelectorRecord, type Transition } from '@shared/types'
import type { PrepareStepId } from '../prepare/prepareSteps'
import type { SessionControllerStatus, SessionView } from '../session/controller'
import type { Screen } from '../state/nav'
import { statusOf } from '../state/recordView'

export const isOwnRecord = (record: Pick<SelectorRecord, 'artists'>): boolean => !record.artists.includes(DEMO_ARTIST)

/** Where the live Perform coaching is: before the next record locks in, after, during the mix. */
export type LivePhase = 'pre-lock' | 'locked' | 'mixing'

export interface TutorialFacts {
  screen: Screen
  libraryEmpty: boolean
  /** Own records with audio, analysed, prepared (anywhere in the library). */
  ownWithAudio: number
  ownAnalysed: number
  ownPrepared: number
  /**
   * The playlist a first session would play: most own prepared records, then most own records with audio.
   * A session plays one playlist, so "three prepared" means three in one playlist.
   */
  bestPlaylist: { id: PlaylistId; name: string; prepared: number; withAudio: number } | null
  /** The own record to prepare next: has audio, not prepared, readable; analysed ones and the best playlist's first. */
  firstUnpreparedOwnId: RecordId | null
  /** The background analysis batch, while it is running. */
  analysing: { done: number; total: number } | null
  importing: boolean
  demo: {
    /** Demo records that can be played. */
    prepared: number
    playlistId: PlaylistId | null
    /** The demo crate is being made. */
    creating: boolean
  }
  session: {
    status: SessionControllerStatus
    /** Whether the record playing now is one of the user's own; null when nothing is playing. */
    own: boolean | null
    phase: LivePhase | null
    /** Title of the record the phase is about: the next one before the mix, the incoming one during it. */
    nextTitle: string | null
    beatsUntilStart: number
    targetBpm: number
    /** A transition into the record playing now has run to its end: its Prime Drop has been reached. */
    heardJoin: boolean
    /** The transition of the phase was re-timed for a late deck: "lands exactly on" would not be true of it. */
    unsettled: boolean
  }
  prepare: {
    /** The record open in Prepare. */
    recordId: RecordId | null
    own: boolean
    /** Where its step strip is; 'done' for a prepared record. */
    step: PrepareStepId | 'done' | null
  }
}

export interface FactsInput {
  library: LibrarySnapshot
  screen: Screen
  queue: { active: boolean; done: number; total: number }
  session: Pick<SessionView, 'status' | 'session' | 'beat' | 'currentPlayId' | 'lock' | 'holds' | 'targetBpm'>
  prepare: { recordId: RecordId | null; step: PrepareStepId | 'done' | null }
  importing: boolean
  demoCreating: boolean
}

const failedForGood = (record: SelectorRecord): boolean => record.analysisError !== undefined && record.analysisError.audioImportedAt === record.audio?.importedAt

type LibrarySummary = Pick<TutorialFacts, 'libraryEmpty' | 'ownWithAudio' | 'ownAnalysed' | 'ownPrepared' | 'bestPlaylist' | 'firstUnpreparedOwnId'> & {
  demoPrepared: number
  demoPlaylistId: PlaylistId | null
  byId: ReadonlyMap<RecordId, SelectorRecord>
}

/** The library half of the facts, once per snapshot: the session half changes every beat, the library rarely. */
const summaries = new WeakMap<LibrarySnapshot, LibrarySummary>()

function summarise(library: LibrarySnapshot): LibrarySummary {
  const cached = summaries.get(library)
  if (cached) return cached
  const byId = new Map(library.records.map((r) => [r.id, r]))
  const prepared = new Map(library.records.map((r) => [r.id, r.audio !== undefined && statusOf(r) === 'prepared']))
  let ownWithAudio = 0
  let ownAnalysed = 0
  let ownPrepared = 0
  let demoPrepared = 0
  for (const record of library.records) {
    if (!record.audio) continue
    if (!isOwnRecord(record)) {
      if (prepared.get(record.id)) demoPrepared++
      continue
    }
    ownWithAudio++
    if (record.analysisKey !== undefined) ownAnalysed++
    if (prepared.get(record.id)) ownPrepared++
  }

  let bestPlaylist: TutorialFacts['bestPlaylist'] = null
  let demoPlaylistId: PlaylistId | null = null
  for (const playlist of library.playlists) {
    let preparedHere = 0
    let withAudio = 0
    let demo = 0
    for (const id of playlist.recordIds) {
      const record = byId.get(id)
      if (!record?.audio) continue
      if (!isOwnRecord(record)) {
        if (prepared.get(id)) demo++
        continue
      }
      withAudio++
      if (prepared.get(id)) preparedHere++
    }
    if (demo > 0 && demoPlaylistId === null) demoPlaylistId = playlist.id
    if (withAudio === 0) continue
    if (!bestPlaylist || preparedHere > bestPlaylist.prepared || (preparedHere === bestPlaylist.prepared && withAudio > bestPlaylist.withAudio)) {
      bestPlaylist = { id: playlist.id, name: playlist.name, prepared: preparedHere, withAudio }
    }
  }

  // The best playlist's records first, so the three that get prepared end up where a session can play them together.
  const bestIds = bestPlaylist ? (library.playlists.find((p) => p.id === bestPlaylist?.id)?.recordIds ?? []) : []
  const candidates = [...bestIds.map((id) => byId.get(id)).filter((r): r is SelectorRecord => r !== undefined), ...library.records].filter(
    (record) => record.audio !== undefined && isOwnRecord(record) && !prepared.get(record.id) && !failedForGood(record),
  )
  const firstUnprepared = candidates.find((record) => record.analysisKey !== undefined) ?? candidates[0]

  const summary: LibrarySummary = {
    libraryEmpty: library.records.length === 0,
    ownWithAudio,
    ownAnalysed,
    ownPrepared,
    bestPlaylist,
    firstUnpreparedOwnId: firstUnprepared?.id ?? null,
    demoPrepared,
    demoPlaylistId,
    byId,
  }
  summaries.set(library, summary)
  return summary
}

export function buildFacts(input: FactsInput): TutorialFacts {
  const { byId, demoPrepared, demoPlaylistId, ...counts } = summarise(input.library)
  const { queue } = input
  const analysing = queue.active && queue.total > 0 && queue.done < queue.total ? { done: queue.done, total: queue.total } : null
  const prepareRecord = input.prepare.recordId ? byId.get(input.prepare.recordId) : undefined
  return {
    screen: input.screen,
    ...counts,
    analysing,
    importing: input.importing,
    demo: { prepared: demoPrepared, playlistId: demoPlaylistId, creating: input.demoCreating },
    session: sessionFacts(input.session, byId),
    prepare: { recordId: input.prepare.recordId, own: prepareRecord ? isOwnRecord(prepareRecord) : false, step: input.prepare.recordId ? input.prepare.step : null },
  }
}

function sessionFacts(view: FactsInput['session'], records: ReadonlyMap<RecordId, SelectorRecord>): TutorialFacts['session'] {
  const { session, beat, currentPlayId, lock, status } = view
  const titleOf = (playId: string | null | undefined): string | null => {
    const play = session.plays.find((p) => p.id === playId)
    return play ? (records.get(play.recordId)?.title ?? null) : null
  }
  const current = session.plays.find((p) => p.id === currentPlayId)
  const currentRecord = current ? records.get(current.recordId) : undefined
  const playing = status === 'playing'
  // The planner makes the incoming record "current" on its Preprime Break, when the transition starts; the mix
  // has been heard through once the playhead reaches the transition's end, the incoming Prime Drop.
  const into = session.transitions.find((t) => t.toPlayId === currentPlayId)
  const heardJoin = playing && into !== undefined && beat >= into.endMasterBeat

  let phase: LivePhase | null = null
  let transition: Transition | undefined
  let nextTitle: string | null = null
  if (playing) {
    if (into && beat >= into.startMasterBeat && beat < into.endMasterBeat) {
      phase = 'mixing'
      transition = into
      nextTitle = titleOf(into.toPlayId)
    } else if (lock) {
      phase = lock.locked ? 'locked' : 'pre-lock'
      transition = session.transitions.find((t) => t.id === lock.transitionId)
      nextTitle = titleOf(lock.playId)
    }
  }
  return {
    status,
    own: playing && currentRecord ? isOwnRecord(currentRecord) : null,
    phase,
    nextTitle,
    beatsUntilStart: lock?.beatsUntilStart ?? 0,
    targetBpm: view.targetBpm,
    heardJoin,
    unsettled: transition !== undefined && (transition.delayed !== undefined || view.holds[transition.id] !== undefined),
  }
}
