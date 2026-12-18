/**
 * SessionPlanner — the single owner of the session plan (README 9, 10, 11).
 *
 * It decides what plays next and how the mix gets there, and nothing else: the
 * audio engine reads the plan and reports the playhead back through `advance`.
 * Every decision is written to the log (README 10: "all decisionmaking logic laid bare").
 */
import { BANDS } from '@shared/types'
import type {
  AudioUnavailable,
  Band,
  BandMove,
  LogEntry,
  Play,
  PlayId,
  Playlist,
  PlaylistId,
  PrimeStructure,
  RecordAnalysis,
  RecordId,
  SelectionDecision,
  SelectionMode,
  SelectorRecord,
  SessionState,
  Settings,
  Transition,
  TransitionId,
} from '@shared/types'
import { formatBars } from './format'
import { selectNext } from './selection'
import { isUsableMeter, playabilityOf } from './structure'
import { nextAnchorMasterBeat, playableEndRecordBeat, primeDropMasterBeat, recordBeatOf } from './timeline'
import { applyMoveEdit, delayTransition, planTransition } from './transition'

export {
  audioEndMasterBeat,
  audioEndRecordBeat,
  masterBeatOf,
  nextAnchorMasterBeat,
  playableEndMasterBeat,
  playableEndRecordBeat,
  playEndMasterBeat,
  playStartMasterBeat,
  postprimeBreakMasterBeat,
  primeDropMasterBeat,
  recordBeatOf,
} from './timeline'

/** Plays kept in the state: enough past for the timeline to scroll off-screen, never unbounded. */
export const MAX_PLAYS = 8
export const MAX_LOG_ENTRIES = 500
/**
 * Floor on retained history. The 50% rule needs at most half the collection,
 * so the limit also grows with the library (see `historyLimit`).
 */
export const MIN_HISTORY = 1024
/**
 * How much of its Preprime Break the very first record of a session plays
 * before its Prime Drop. Every later record is heard from the top of its
 * Preprime Break, because that is where it is mixed in (README 9f); the first
 * one is mixed into nothing, and a long breakdown as the first sound of a
 * session undersells everything that follows. A break no longer than this is
 * played whole.
 */
export const OPENING_RUN_UP_BARS = 8

/**
 * Record beat on which the opening record of a session starts: a whole number
 * of bars before its Prime Drop (so the drop still lands on the phrase the ear
 * expects), at most `OPENING_RUN_UP_BARS`, never before the Preprime Break.
 */
export function openingStartBeat(prime: Pick<PrimeStructure, 'preprimeBreakBeat' | 'primeDropBeat'>, beatsPerBar: number): number {
  const perBar = beatsPerBar > 0 && Number.isFinite(beatsPerBar) ? beatsPerBar : 4
  const runUp = OPENING_RUN_UP_BARS * perBar
  if (!(prime.primeDropBeat - prime.preprimeBreakBeat > runUp)) return prime.preprimeBreakBeat
  return prime.primeDropBeat - runUp
}

/** Guard for `advance` when the playhead jumps far ahead: plays promoted per call. */
const MAX_PROMOTIONS_PER_ADVANCE = 64

export interface SessionLibrary {
  records: readonly SelectorRecord[]
  playlists: readonly Playlist[]
  /** Records whose file was left in place and cannot be read right now (LibrarySnapshot.audioStatus). */
  audioStatus?: Readonly<Record<RecordId, AudioUnavailable>>
}

export interface SessionPlannerDeps {
  settings: Settings
  rng: () => number
  /** Called on every decision, so edits to the library are seen immediately. */
  getLibrary(): SessionLibrary
  getAnalysis(recordId: RecordId): RecordAnalysis | null | undefined
  /**
   * Beats before the lock-in by which a new choice of next record must be made, so that its deck can be loaded before
   * it locks in (see `choiceClosed`). Default 0: a choice is taken up to the lock-in itself.
   */
  loadLeadBeats?: number
}

export type CommandResult = { ok: true } | { ok: false; reason: string }

export type SessionListener = (state: SessionState) => void

const OK: CommandResult = { ok: true }
const refuse = (reason: string): CommandResult => ({ ok: false, reason })

const MOVE_KEYS = ['outStart', 'outEnd', 'inStart', 'inEnd'] as const

export class SessionPlanner {
  private settings: Settings
  private loadLeadBeats: number
  private readonly rng: () => number
  private readonly getLibrary: () => SessionLibrary
  private readonly getAnalysis: (recordId: RecordId) => RecordAnalysis | null | undefined

  private status: SessionState['status'] = 'idle'
  private playlistId: PlaylistId | undefined
  private plays: Play[] = []
  private transitions: Transition[] = []
  private history: RecordId[] = []
  private log: LogEntry[] = []

  /** Index in `plays` of the record on the deck; the upcoming play, if planned, is the one after it. */
  private currentIndex = -1
  /** Picks already offered for the upcoming slot, so repeated rerolls walk down the ranking. */
  private rerollAvoid: RecordId[] = []
  private lockLoggedFor: TransitionId | undefined
  /** Last planning failure, so the same warning is not logged on every advance while retrying. */
  private lastPlanFailure: string | undefined
  private lastRetryBeat = Number.NEGATIVE_INFINITY
  private sequence = 0
  /** Records barred from selection by `excludeRecord`, with the reason shown in every decision. */
  private readonly excluded = new Map<RecordId, string>()
  /** The log entry of the fade drag in progress, so the drag stays one entry however many steps it takes. */
  /** The drag being logged: its entry, and the move as it was before the drag began (for "was …"). */
  private lastMoveEdit: { transitionId: TransitionId; band: Band; entry: LogEntry; from: BandMove } | undefined
  /** Titles of the records that were planned, so the log can still name one after it was deleted from the library. */
  private readonly plannedTitles = new Map<RecordId, string>()

  private snapshot: SessionState
  private dirty = false
  private readonly listeners = new Set<SessionListener>()

  constructor(deps: SessionPlannerDeps) {
    this.settings = { ...deps.settings }
    this.loadLeadBeats = Math.max(0, deps.loadLeadBeats ?? 0)
    this.rng = deps.rng
    this.getLibrary = deps.getLibrary
    this.getAnalysis = deps.getAnalysis
    this.snapshot = this.buildSnapshot()
  }

  // --- observation ---------------------------------------------------------------

  /** The current state. Snapshots are frozen and replaced, never mutated. */
  getState(): SessionState {
    return this.snapshot
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Applies changed settings to future decisions; the plan already made is left alone. */
  setSettings(settings: Settings): void {
    const bpmChanged = settings.targetBpm !== this.settings.targetBpm
    this.settings = { ...settings }
    if (bpmChanged) {
      this.dirty = true
      this.commit()
    }
  }

  /**
   * Adds an entry to the session log on behalf of whoever executes the plan
   * (the controller, the engine), so there is one log and one order of events.
   */
  note(masterBeat: number, kind: LogEntry['kind'], message: string): void {
    this.write(Number.isFinite(masterBeat) ? masterBeat : this.lastLoggedBeat(), kind, message)
    this.commit()
  }

  /**
   * Bars a record from every selection of this planner, manual overrides
   * included, for a reason the library cannot show (its audio would not
   * prepare, say). The reason appears in `SelectionDecision.excludedOther`.
   * The plan already made is not touched: follow with `replaceUpcoming` if the
   * record is the upcoming one. May be called before `start`.
   */
  excludeRecord(recordId: RecordId, reason: string): void {
    this.excluded.set(recordId, reason)
  }

  /** Lifts `excludeRecord` (the file was replaced, for instance). */
  includeRecord(recordId: RecordId): void {
    this.excluded.delete(recordId)
  }

  getCurrentPlay(): Play | undefined {
    return this.plays[this.currentIndex]
  }

  getUpcomingPlay(): Play | undefined {
    return this.currentIndex >= 0 ? this.plays[this.currentIndex + 1] : undefined
  }

  /** The transition into the upcoming play. */
  getUpcomingTransition(): Transition | undefined {
    return this.getUpcomingPlay() ? this.transitions[this.currentIndex] : undefined
  }

  /**
   * README 10: the upcoming record is "locked in" once there is no longer
   * enough time before its transition starts to change the choice.
   */
  isLocked(nowMasterBeat: number): boolean {
    const transition = this.getUpcomingTransition()
    return transition !== undefined && nowMasterBeat >= transition.startMasterBeat - this.settings.lockLeadBeats
  }

  /**
   * README 10 again: "locked in" means there is no longer enough time before the record starts, and part of that time
   * is loading it. A new choice made a moment before the lock-in would still be loading when it locks in (#16: every
   * deck that was not ready at a lock-in in the memory benchmarks was a reroll made 1.9–4.4 s before it, whose
   * preparation took 2.0–4.8 s). So the choice closes `loadLeadBeats` before the lock-in: from then on a reroll, an
   * override or a playlist switch is treated as if the record were locked in, and the record already chosen, which has
   * been loading since it was chosen, keeps its place.
   */
  choiceClosed(nowMasterBeat: number): boolean {
    const transition = this.getUpcomingTransition()
    return transition !== undefined && nowMasterBeat >= transition.startMasterBeat - this.settings.lockLeadBeats - this.loadLeadBeats
  }

  /** See `SessionPlannerDeps.loadLeadBeats`. Takes effect at once. */
  setLoadLeadBeats(beats: number): void {
    this.loadLeadBeats = Number.isFinite(beats) ? Math.max(0, beats) : 0
  }

  // --- lifecycle -----------------------------------------------------------------

  /** Starts a session on the playlist: README 9b picks the first record, then the next one is planned at once. */
  start(playlistId: PlaylistId): CommandResult {
    const library = this.getLibrary()
    const playlist = library.playlists.find((p) => p.id === playlistId)
    if (!playlist) return refuse(`Playlist ${playlistId} does not exist.`)

    let decision: SelectionDecision
    try {
      decision = selectNext({
        playlist,
        records: library.records,
        analyses: this.getAnalysis,
        history: [],
        mode: 'first-random',
        recentExclusionRatio: this.settings.recentExclusionRatio,
        ...this.tempoLimit(),
        rng: this.rng,
        excluded: this.excluded,
      })
    } catch (error) {
      return refuse(messageOf(error))
    }
    const first = this.buildPlay(decision, library, 0, true)
    if (!first) return refuse('The chosen record stopped being playable while the session was starting.')

    this.status = 'playing'
    this.playlistId = playlistId
    this.plays = [first]
    this.transitions = []
    this.history = []
    this.log = []
    this.currentIndex = 0
    this.rerollAvoid = []
    this.lockLoggedFor = undefined
    this.lastPlanFailure = undefined
    this.lastRetryBeat = Number.NEGATIVE_INFINITY
    this.lastMoveEdit = undefined
    this.write(0, 'engine', `Session started on playlist "${playlist.name}" at ${this.settings.targetBpm} BPM.`)
    this.write(0, 'selection', decision.rationale.join(' '))
    const skipped = first.startRecordBeat - first.prime.preprimeBreakBeat
    if (skipped > 0) {
      const perBar = this.beatsPerBarOf(first.recordId, library)
      this.write(
        0,
        'engine',
        `Opening: ${this.titleOf(first.recordId)} starts ${formatBars((first.prime.primeDropBeat - first.startRecordBeat) / perBar)} before its Prime Drop, skipping the first ${formatBars(skipped / perBar)} of its Preprime Break. Nothing is being mixed out of, so the session opens on the run-up instead of a long breakdown; every later record plays its whole Preprime Break.`,
      )
    }
    this.planUpcoming(0, 'auto')
    this.commit()
    return OK
  }

  /**
   * Reports the playhead. When it reaches the upcoming play's anchor that play
   * becomes current and the one after it is planned. Cheap when nothing changes,
   * so it can be called on every engine tick.
   */
  advance(nowMasterBeat: number): void {
    if (this.status !== 'playing') return
    for (let i = 0; i < MAX_PROMOTIONS_PER_ADVANCE; i++) {
      const upcoming = this.getUpcomingPlay()
      if (!upcoming) {
        // The collection could not provide a next record earlier; the library may have changed since.
        // Retried at most once a beat: advance is called on every engine tick and a selection is not free.
        if (Math.abs(nowMasterBeat - this.lastRetryBeat) >= 1) {
          this.lastRetryBeat = nowMasterBeat
          this.planUpcoming(nowMasterBeat, 'auto')
        }
        break
      }
      if (nowMasterBeat < upcoming.anchorMasterBeat) break
      this.promote(nowMasterBeat)
    }
    const transition = this.getUpcomingTransition()
    if (transition && this.lockLoggedFor !== transition.id && this.isLocked(nowMasterBeat)) {
      this.lockLoggedFor = transition.id
      const upcoming = this.getUpcomingPlay() as Play
      this.write(
        nowMasterBeat,
        'lock',
        `${this.titleOf(upcoming.recordId)} is locked in: its transition starts in ${Math.max(0, transition.startMasterBeat - nowMasterBeat).toFixed(0)} beats (lock lead ${this.settings.lockLeadBeats}). Fades and EQ moves can still be edited.`,
      )
    }
    this.commit()
  }

  /**
   * Ends the session. "Session stopped." is stamped with `nowMasterBeat`, the
   * playhead at the moment of stopping. Only a caller with no clock at all may
   * leave it out; the entry then carries the beat of the entry before it.
   */
  stop(nowMasterBeat?: number): void {
    if (this.status === 'idle' || this.status === 'stopped') return
    this.status = 'stopped'
    this.write(nowMasterBeat !== undefined && Number.isFinite(nowMasterBeat) ? nowMasterBeat : this.lastLoggedBeat(), 'engine', 'Session stopped.')
    this.commit()
  }

  // --- changes by whoever executes the plan ------------------------------------------

  /**
   * Replaces the upcoming record because it cannot be played after all: the
   * machine's doing, not a human's, so it is logged as 'engine' with `reason`
   * and is allowed inside the lock window. The lock protects a human's
   * expectation of what comes next, and a record that cannot sound is nobody's
   * expectation. Refused once the upcoming record's transition has started, or
   * when the selection has nothing else to offer.
   */
  replaceUpcoming(nowMasterBeat: number, reason: string): CommandResult {
    if (this.status !== 'playing') return refuse('No session is playing.')
    const previous = this.getUpcomingPlay()
    if (previous && nowMasterBeat >= previous.anchorMasterBeat) return refuse(`The transition into ${this.titleOf(previous.recordId)} has already started.`)
    const locked = this.isLocked(nowMasterBeat)
    const decision = this.trySelect('auto')
    const failure =
      typeof decision === 'string'
        ? decision
        : previous && decision.chosen === previous.recordId
          ? 'the selection has no other record to offer.'
          : undefined
    if (typeof decision === 'string' || failure !== undefined) {
      const message = `No replacement for ${previous ? this.titleOf(previous.recordId) : 'the next record'} could be selected (${reason}): ${failure}`
      this.write(nowMasterBeat, 'warning', message)
      this.commit()
      return refuse(message)
    }
    this.write(
      nowMasterBeat,
      'engine',
      `${previous ? `Another next record is selected automatically in place of ${this.titleOf(previous.recordId)}` : 'A next record is selected automatically'}${locked ? ' (inside the lock window)' : ''}: ${reason}`,
    )
    if (!this.installUpcoming(decision, nowMasterBeat)) return this.failInstall(nowMasterBeat)
    this.rerollAvoid = []
    this.commit()
    return OK
  }

  /**
   * Re-times a transition whose incoming deck only came on at `joinMasterBeat`,
   * after the transition had started: the moves are compressed into what is
   * left (see core's `delayTransition`) and the outgoing play ends where they
   * now end. The result is part of the plan like any other transition, so its
   * moves stay editable from the join on. `blendUntilMasterBeat` is where the
   * audio really being mixed out of runs out (-Infinity if nothing sounds).
   *
   * The blend is never taken past the incoming Prime Drop, however little of
   * the window is left: the Prime Drop plays solo (README 9e). A deck that only
   * joins at or after its Prime Drop has the outgoing record cut on the join.
   */
  delayTransition(transitionId: TransitionId, joinMasterBeat: number, blendUntilMasterBeat: number, nowMasterBeat: number): CommandResult {
    const index = this.transitions.findIndex((t) => t.id === transitionId)
    if (index < 0) return refuse(`Transition ${transitionId} is no longer in the plan.`)
    const transition = this.transitions[index]
    const outgoing = this.plays[index]
    const incoming = this.plays[index + 1]
    if (!outgoing || !incoming) return refuse('The plays joined by that transition are no longer in the plan.')
    if (!Number.isFinite(joinMasterBeat) || !(joinMasterBeat > transition.startMasterBeat)) return refuse('The incoming record was on in time; there is nothing to re-time.')
    // The limit is kept in `delayed.blendUntilMasterBeat`, so a later reset re-times against the same one.
    const delayed = delayTransition(transition, joinMasterBeat, Math.min(blendUntilMasterBeat, primeDropMasterBeat(incoming)))
    this.transitions = replaceAt(this.transitions, index, delayed)
    this.plays = replaceAt(this.plays, index, { ...outgoing, endRecordBeat: Math.min(playableEndRecordBeat(outgoing), recordBeatOf(outgoing, delayed.endMasterBeat)) })
    this.write(
      nowMasterBeat,
      'engine',
      `${this.titleOf(incoming.recordId)} came on ${(joinMasterBeat - transition.startMasterBeat).toFixed(1)} beats late, in phase; its transition was compressed into the time left and can still be edited.`,
    )
    this.commit()
    return OK
  }

  // --- human changes to the plan (README 10, 11) ----------------------------------

  /** Asks for a different next record. Refused once the upcoming play is locked in. */
  reroll(nowMasterBeat: number): CommandResult {
    const blocked = this.refusalToReselect(nowMasterBeat, 'Reroll')
    if (blocked) return blocked
    const previous = this.getUpcomingPlay()
    const avoid = previous ? [...this.rerollAvoid.filter((id) => id !== previous.recordId), previous.recordId] : []
    const decision = this.decide(nowMasterBeat, 'reroll', { avoid })
    if (!decision) {
      this.commit()
      return refuse(this.lastPlanFailure ?? 'No record can be selected.')
    }
    if (previous && decision.chosen === previous.recordId) {
      const reason = 'Reroll changed nothing: there is no other candidate to offer.'
      this.write(nowMasterBeat, 'user', reason)
      this.commit()
      return refuse(reason)
    }
    this.write(nowMasterBeat, 'user', 'Reroll requested.')
    if (!this.installUpcoming(decision, nowMasterBeat)) return this.failInstall(nowMasterBeat)
    this.rerollAvoid = avoid
    this.commit()
    return OK
  }

  /** Makes `recordId` the next record. Refused once the upcoming play is locked in, or if the record is unplayable. */
  overrideNext(recordId: RecordId, nowMasterBeat: number): CommandResult {
    const blocked = this.refusalToReselect(nowMasterBeat, 'Override')
    if (blocked) return blocked
    const decision = this.trySelect('manual', { forced: recordId })
    if (typeof decision === 'string') {
      this.write(nowMasterBeat, 'user', `Override refused: ${decision}`)
      this.commit()
      return refuse(decision)
    }
    this.write(nowMasterBeat, 'user', `Manual override: ${this.titleOf(recordId)} requested as the next record.`)
    if (!this.installUpcoming(decision, nowMasterBeat)) return this.failInstall(nowMasterBeat)
    this.rerollAvoid = []
    this.commit()
    return OK
  }

  /**
   * README 11: directs playback to another playlist. If the upcoming record is
   * not locked in it is re-selected from the new playlist, so the mix goes
   * straight from the old playlist into the new one; otherwise the switch takes
   * effect with the selection after it.
   */
  switchPlaylist(playlistId: PlaylistId, nowMasterBeat: number): CommandResult {
    const library = this.getLibrary()
    const playlist = library.playlists.find((p) => p.id === playlistId)
    if (!playlist) return refuse(`Playlist ${playlistId} does not exist.`)
    if (this.status !== 'playing') {
      this.playlistId = playlistId
      this.dirty = true
      this.commit()
      return OK
    }
    if (playlistId === this.playlistId) return OK

    if (this.choiceClosed(nowMasterBeat)) {
      const hasPlayable = playlist.recordIds.some((id) => {
        const record = library.records.find((r) => r.id === id)
        return record !== undefined && playabilityOf(record, this.getAnalysis(id)).playable
      })
      if (!hasPlayable) return this.refuseSwitch(nowMasterBeat, playlist, 'it has no playable records')
      this.playlistId = playlistId
      this.write(
        nowMasterBeat,
        'user',
        this.isLocked(nowMasterBeat)
          ? `Playlist switched to "${playlist.name}". The next record is already locked in, so the switch applies from the selection after it.`
          : `Playlist switched to "${playlist.name}". The next record locks in too soon to load another in its place, so the switch applies from the selection after it.`,
      )
      this.commit()
      return OK
    }

    const previousPlaylistId = this.playlistId
    this.playlistId = playlistId
    const decision = this.trySelect('playlist-switch')
    if (typeof decision === 'string') {
      this.playlistId = previousPlaylistId
      return this.refuseSwitch(nowMasterBeat, playlist, decision)
    }
    this.write(nowMasterBeat, 'user', `Playlist switched to "${playlist.name}": the next record now comes from it.`)
    if (!this.installUpcoming(decision, nowMasterBeat)) {
      this.playlistId = previousPlaylistId
      return this.failInstall(nowMasterBeat)
    }
    this.rerollAvoid = []
    this.commit()
    return OK
  }

  /**
   * Applies a human drag to one band's move. Allowed even when the record is
   * locked in; only the points of the move that are already in the past are frozen.
   */
  editMove(transitionId: TransitionId, band: Band, patch: Partial<BandMove>, nowMasterBeat: number): CommandResult {
    const index = this.transitions.findIndex((t) => t.id === transitionId)
    if (index < 0) return refuse(`Transition ${transitionId} is no longer in the plan.`)
    const transition = this.transitions[index]
    if (nowMasterBeat >= transition.endMasterBeat) return refuse('That transition has already finished.')
    const current = transition.moves[band]
    // A late record cannot be heard before it joined, so nothing may be dragged ahead of that either.
    const floor = Math.max(nowMasterBeat, transition.delayed?.joinMasterBeat ?? Number.NEGATIVE_INFINITY)
    const allowed: Partial<BandMove> = {}
    let any = false
    for (const key of MOVE_KEYS) {
      const value = patch[key]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      // A point the playhead has passed has already been heard; it cannot be moved, and nothing can be moved behind the playhead.
      if (current[key] < nowMasterBeat) continue
      allowed[key] = Math.max(value, floor)
      any = true
    }
    if (!any) return refuse('That part of the move is already in the past.')
    const edited = applyMoveEdit(transition, band, allowed)
    const next = edited.moves[band]
    if (MOVE_KEYS.some((key) => current[key] < nowMasterBeat && next[key] !== current[key])) {
      return refuse('That edit would change a part of the move that has already played.')
    }
    this.transitions = replaceAt(this.transitions, index, {
      ...edited,
      rationale: [...transition.rationale.filter((line) => !line.startsWith(editNote(band))), `${editNote(band)} by hand.`],
    })
    // A drag arrives as one edit per snapped step. As long as nothing else has been logged since the last step of the
    // same band of the same transition, it is still that drag: its one entry is brought up to date instead of repeated.
    const drag = this.lastMoveEdit
    const continuing = drag !== undefined && drag.transitionId === transitionId && drag.band === band && this.log[this.log.length - 1] === drag.entry
    const from = continuing && drag ? drag.from : current
    const message = moveEditMessage(band, from, next)
    if (continuing && drag) {
      const entry: LogEntry = { masterBeat: Math.max(nowMasterBeat, drag.entry.masterBeat), kind: 'user', message }
      this.log[this.log.length - 1] = entry
      this.lastMoveEdit = { transitionId, band, entry, from }
      this.dirty = true
    } else {
      this.write(nowMasterBeat, 'user', message)
      this.lastMoveEdit = { transitionId, band, entry: this.log[this.log.length - 1], from }
    }
    this.commit()
    return OK
  }

  /**
   * Discards the human edits of a transition and restores the automatic
   * choreography from the playhead on. What has already been heard cannot be
   * taken back: move points behind `nowMasterBeat` stay where they are, and no
   * point is put behind the playhead, so the gains never jump.
   */
  resetMoves(transitionId: TransitionId, nowMasterBeat: number): CommandResult {
    const index = this.transitions.findIndex((t) => t.id === transitionId)
    if (index < 0) return refuse(`Transition ${transitionId} is no longer in the plan.`)
    const transition = this.transitions[index]
    const outgoing = this.plays[index]
    const incoming = this.plays[index + 1]
    if (!outgoing || !incoming) return refuse('The plays joined by that transition are no longer in the plan.')
    if (nowMasterBeat >= transition.endMasterBeat) return refuse('That transition has already finished.')
    const planned = this.planTransitionFor(transitionId, outgoing, incoming, this.getLibrary())
    // The automatic plan of a transition that was re-timed for a late deck is the re-timed one.
    const fresh = transition.delayed ? delayTransition(planned, transition.delayed.joinMasterBeat, transition.delayed.blendUntilMasterBeat) : planned

    const moves = { ...fresh.moves }
    const keptBands: Band[] = []
    for (const band of BANDS) {
      const current = transition.moves[band]
      const auto = fresh.moves[band]
      const move: BandMove = { ...auto }
      let kept = false
      for (const key of MOVE_KEYS) {
        if (current[key] < nowMasterBeat) {
          move[key] = current[key]
          kept ||= current[key] !== auto[key]
        } else {
          move[key] = Math.max(auto[key], nowMasterBeat)
          kept ||= move[key] !== auto[key]
        }
      }
      // Still not the automatic move, so a later re-plan must keep treating it as placed.
      if (kept) {
        move.edited = true
        keptBands.push(band)
      }
      moves[band] = move
    }
    this.transitions = replaceAt(this.transitions, index, {
      ...fresh,
      moves,
      lowSwapMasterBeat: moves.low.edited ? moves.low.outEnd : fresh.lowSwapMasterBeat,
      rationale:
        keptBands.length > 0
          ? [...fresh.rationale, `Reset by hand part-way through: the ${keptBands.join(', ')} move keeps the part that had already played.`]
          : fresh.rationale,
    })
    this.write(
      nowMasterBeat,
      'user',
      `Moves of the transition into ${this.titleOf(incoming.recordId)} reset to the automatic plan${keptBands.length > 0 ? ', except what had already played' : ''}.`,
    )
    this.commit()
    return OK
  }

  // --- internals -----------------------------------------------------------------

  private refusalToReselect(nowMasterBeat: number, what: string): CommandResult | undefined {
    if (this.status !== 'playing') return refuse(`${what} refused: no session is playing.`)
    if (this.isLocked(nowMasterBeat)) {
      const reason = `${what} refused: the next record is locked in (its transition starts within ${this.settings.lockLeadBeats} beats).`
      this.write(nowMasterBeat, 'lock', reason)
      this.commit()
      return refuse(reason)
    }
    if (this.choiceClosed(nowMasterBeat)) {
      const transition = this.getUpcomingTransition()
      const beats = transition ? Math.max(0, Math.ceil(transition.startMasterBeat - this.settings.lockLeadBeats - nowMasterBeat)) : 0
      const reason = `${what} refused: the next record locks in within ${beats} ${beats === 1 ? 'beat' : 'beats'}, too soon to load another record before it.`
      this.write(nowMasterBeat, 'lock', reason)
      this.commit()
      return refuse(reason)
    }
    return undefined
  }

  private refuseSwitch(nowMasterBeat: number, playlist: Playlist, why: string): CommandResult {
    const reason = `Cannot switch to playlist "${playlist.name}": ${why.replace(/\.$/, '')}.`
    this.write(nowMasterBeat, 'warning', reason)
    this.commit()
    return refuse(reason)
  }

  private failInstall(nowMasterBeat: number): CommandResult {
    const reason = 'The chosen record stopped being playable before it could be planned.'
    this.write(nowMasterBeat, 'warning', reason)
    this.commit()
    return refuse(reason)
  }

  /** The upcoming play becomes current; the record it replaces goes into the history. */
  private promote(nowMasterBeat: number): void {
    const outgoing = this.plays[this.currentIndex]
    const incoming = this.plays[this.currentIndex + 1]
    const transition = this.transitions[this.currentIndex]
    // The transition can no longer change its window, so where the outgoing audio stops is now final.
    this.plays = replaceAt(this.plays, this.currentIndex, {
      ...outgoing,
      endRecordBeat: recordBeatOf(outgoing, transition.endMasterBeat),
    })
    this.history.push(outgoing.recordId)
    this.currentIndex += 1
    this.rerollAvoid = []
    this.write(
      nowMasterBeat,
      'engine',
      `${this.titleOf(incoming.recordId)} is now the current record (Preprime Break on master beat ${incoming.anchorMasterBeat}); ${this.titleOf(outgoing.recordId)} goes into the history.`,
    )
    this.trim()
    this.planUpcoming(nowMasterBeat, 'auto')
  }

  private trim(): void {
    while (this.plays.length > MAX_PLAYS - 1 && this.currentIndex > 0) {
      // One slot is kept free for the upcoming play that is about to be planned.
      this.plays = this.plays.slice(1)
      this.transitions = this.transitions.slice(1)
      this.currentIndex -= 1
    }
    const limit = Math.max(MIN_HISTORY, this.getLibrary().records.length)
    if (this.history.length > limit) this.history = this.history.slice(this.history.length - limit)
  }

  /** Runs a selection against the current play; a string result is the reason it could not be made. */
  private trySelect(mode: SelectionMode, extra: { avoid?: RecordId[]; forced?: RecordId } = {}): SelectionDecision | string {
    const library = this.getLibrary()
    const playlist = library.playlists.find((p) => p.id === this.playlistId)
    if (!playlist) return `Playlist ${this.playlistId ?? '(none)'} no longer exists.`
    try {
      return selectNext({
        playlist,
        records: library.records,
        analyses: this.getAnalysis,
        history: this.history,
        outgoing: this.plays[this.currentIndex],
        mode,
        recentExclusionRatio: this.settings.recentExclusionRatio,
        ...this.tempoLimit(),
        rng: this.rng,
        excluded: this.excluded,
        ...extra,
      })
    } catch (error) {
      return messageOf(error)
    }
  }

  /** Like `trySelect`, but a failure is logged as a warning (once per distinct reason) and reported as undefined. */
  private decide(
    nowMasterBeat: number,
    mode: SelectionMode,
    extra: { avoid?: RecordId[]; forced?: RecordId } = {},
  ): SelectionDecision | undefined {
    const decision = this.trySelect(mode, extra)
    if (typeof decision !== 'string') return decision
    if (this.lastPlanFailure !== decision) {
      this.lastPlanFailure = decision
      this.write(nowMasterBeat, 'warning', `No next record could be planned: ${decision} Will retry.`)
    }
    return undefined
  }

  /** Selects and installs the upcoming play; on failure the session keeps playing and retries on later advances. */
  private planUpcoming(nowMasterBeat: number, mode: SelectionMode): void {
    const decision = this.decide(nowMasterBeat, mode)
    if (!decision) return
    if (!this.installUpcoming(decision, nowMasterBeat)) this.failInstall(nowMasterBeat)
  }

  /** Replaces (or creates) the upcoming play and its transition from a selection decision. */
  private installUpcoming(decision: SelectionDecision, nowMasterBeat: number): boolean {
    const library = this.getLibrary()
    const current = this.plays[this.currentIndex]
    const incoming = this.buildPlay(decision, library, nextAnchorMasterBeat(current))
    if (!incoming) return false
    // A replaced plan may have trimmed the outgoing audio; start again from everything its deck holds.
    const outgoingFull: Play = { ...current, endRecordBeat: playableEndRecordBeat(current) }
    const transition = this.planTransitionFor(`tr-${++this.sequence}`, outgoingFull, incoming, library)
    const outgoing: Play = { ...outgoingFull, endRecordBeat: recordBeatOf(outgoingFull, transition.endMasterBeat) }

    this.plays = [...this.plays.slice(0, this.currentIndex), outgoing, incoming]
    this.transitions = [...this.transitions.slice(0, this.currentIndex), transition]
    this.lastPlanFailure = undefined
    this.lockLoggedFor = undefined
    this.write(nowMasterBeat, 'selection', decision.rationale.join(' '))
    this.write(nowMasterBeat, 'transition', transition.rationale.join(' '))
    if (incoming.anchorMasterBeat < nowMasterBeat) {
      this.write(
        nowMasterBeat,
        'warning',
        `${this.titleOf(incoming.recordId)} was planned late: its Preprime Break (master beat ${incoming.anchorMasterBeat}) is already ${formatBars((nowMasterBeat - incoming.anchorMasterBeat) / 4)} behind the playhead, so it joins part-way through its runway.`,
      )
    }
    return true
  }

  /**
   * `opening`: the play is the first of the session. Its audio starts on
   * master beat `anchorMasterBeat` rather than its Preprime Break, a short
   * run-up before the Prime Drop (see `OPENING_RUN_UP_BARS`); the anchor moves
   * back by what is skipped, so every beat of the record keeps its place
   * relative to the Preprime Break and the rest of the plan needs no special case.
   */
  private buildPlay(decision: SelectionDecision, library: SessionLibrary, anchorMasterBeat: number, opening = false): Play | undefined {
    const record = library.records.find((r) => r.id === decision.chosen)
    if (!record) return undefined
    const playability = playabilityOf(record, this.getAnalysis(record.id))
    if (!playability.playable) return undefined
    const prime = { ...playability.structure.prime }
    if (record.title) this.plannedTitles.set(record.id, record.title)
    const id: PlayId = `play-${++this.sequence}`
    // Audio starts on the Preprime Break: everything before it is never heard in a mix (README 9f).
    const startRecordBeat = opening ? openingStartBeat(prime, this.beatsPerBarOf(record.id, library)) : prime.preprimeBreakBeat
    return {
      id,
      recordId: record.id,
      playlistId: decision.playlistId,
      anchorMasterBeat: anchorMasterBeat - (startRecordBeat - prime.preprimeBreakBeat),
      prime,
      startRecordBeat,
      // Until a transition takes it out, the play runs to the end of what its deck holds (the late runway, #16).
      endRecordBeat: playableEndRecordBeat({ prime }),
      selection: decision,
    }
  }

  /** README 9a: what the selection needs to keep to records that stretch to the session tempo without sounding stretched. */
  private tempoLimit(): { targetBpm: number; maxStretch?: number } {
    const percent = this.settings.maxStretchPercent
    return { targetBpm: this.settings.targetBpm, ...(Number.isFinite(percent) && percent > 0 ? { maxStretch: percent / 100 } : {}) }
  }

  private beatsPerBarOf(recordId: RecordId, library: SessionLibrary): number {
    const meter = library.records.find((r) => r.id === recordId)?.prep.meter
    return isUsableMeter(meter) ? meter.beatsPerBar : 4
  }

  private planTransitionFor(id: TransitionId, outgoing: Play, incoming: Play, library: SessionLibrary): Transition {
    const meter = library.records.find((r) => r.id === incoming.recordId)?.prep.meter
    return planTransition({
      id,
      outgoing,
      incoming,
      outgoingAnalysis: this.getAnalysis(outgoing.recordId),
      incomingAnalysis: this.getAnalysis(incoming.recordId),
      beatsPerBar: isUsableMeter(meter) ? meter.beatsPerBar : 4,
    })
  }

  private titleOf(recordId: RecordId): string {
    const title = this.getLibrary().records.find((r) => r.id === recordId)?.title || this.plannedTitles.get(recordId)
    return title ? `"${title}"` : `record ${recordId}`
  }

  private lastLoggedBeat(): number {
    return this.log.length > 0 ? this.log[this.log.length - 1].masterBeat : 0
  }

  private write(masterBeat: number, kind: LogEntry['kind'], message: string): void {
    // The log reads in order: an entry is never stamped before the one it follows (the clock is negative during
    // the start lead, while the entries of the start itself are on beat 0).
    this.log.push({ masterBeat: Math.max(masterBeat, this.lastLoggedBeat()), kind, message })
    if (this.log.length > MAX_LOG_ENTRIES) this.log = this.log.slice(this.log.length - MAX_LOG_ENTRIES)
    this.dirty = true
  }

  private buildSnapshot(): SessionState {
    const state: SessionState = {
      status: this.status,
      targetBpm: this.settings.targetBpm,
      plays: Object.freeze([...this.plays]) as Play[],
      transitions: Object.freeze([...this.transitions]) as Transition[],
      history: Object.freeze([...this.history]) as RecordId[],
      log: Object.freeze([...this.log]) as LogEntry[],
    }
    if (this.playlistId !== undefined) state.playlistId = this.playlistId
    // Only while playing: a stopped session has nothing on the deck, even though its plays stay visible.
    const current = this.status === 'playing' ? this.plays[this.currentIndex] : undefined
    if (current) state.currentPlayId = current.id
    return Object.freeze(state)
  }

  /** Publishes a new snapshot if anything changed since the last one. */
  private commit(): void {
    if (!this.dirty) return
    this.dirty = false
    this.snapshot = this.buildSnapshot()
    for (const listener of [...this.listeners]) listener(this.snapshot)
  }
}

function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
  const copy = [...items]
  copy[index] = item
  return copy
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function capitalise(text: string): string {
  return text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text
}

function editNote(band: Band): string {
  return `${capitalise(band)} move placed`
}

/**
 * A master beat as the session's bar.beat (bars of four, counted from 1, as
 * the log and the timeline ruler show them), with the part of a beat when a
 * drag ended between beats.
 */
export function sessionBarBeat(masterBeat: number): string {
  const whole = Math.floor(masterBeat + 1e-6)
  const rest = masterBeat - whole
  const label = `${Math.floor(whole / 4) + 1}.${(((whole % 4) + 4) % 4) + 1}`
  return rest > 0.01 ? `${label}+${rest.toFixed(2).replace(/^0/, '')}` : label
}

/**
 * What a hand edit of a fade changed, in the session's bars: only the side
 * that moved, with where it was before. "892.00→892.00" told a DJ nothing.
 */
export function moveEditMessage(band: Band, before: BandMove, after: BandMove): string {
  const span = (start: number, end: number): string => `${sessionBarBeat(start)}–${sessionBarBeat(end)}`
  const parts: string[] = []
  if (before.inStart !== after.inStart || before.inEnd !== after.inEnd) {
    parts.push(`incoming fades in over ${span(after.inStart, after.inEnd)} (was ${span(before.inStart, before.inEnd)})`)
  }
  if (before.outStart !== after.outStart || before.outEnd !== after.outEnd) {
    parts.push(`outgoing fades out over ${span(after.outStart, after.outEnd)} (was ${span(before.outStart, before.outEnd)})`)
  }
  const label = band.charAt(0).toUpperCase() + band.slice(1)
  return `${label} move edited: ${parts.length > 0 ? parts.join('; ') : 'back where it was'}.`
}
