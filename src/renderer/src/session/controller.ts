/**
 * SessionController — binds the plan to the sound (README 9, 10, 11).
 *
 * core's SessionPlanner owns the plan (which record, where the fades go); the
 * MixEngine owns the audio. This class keeps the two in step: every play in
 * the plan gets a prepared, scheduled deck, every transition gets its
 * automation, and whenever the plan changes (reroll, override, playlist
 * switch, a dragged move) exactly the affected decks and automation are redone.
 *
 * It also holds the one rule the planner cannot: the party never stalls. If a
 * record is not ready when its transition starts, the record that is playing
 * is kept at full level, and the late one joins in phase as soon as it can,
 * with what is left of its transition.
 *
 * No React, no stores, no `window`: everything it needs comes in through
 * `SessionControllerDeps`, so it runs under the unit tests with a fake engine.
 */
import { SessionPlanner } from '@core/session'
import { playabilityOf } from '@core/structure'
import { UNAVAILABLE_REASON } from '@core/audioAvailability'
import type { CommandResult, SessionLibrary } from '@core/session'
import { masterBeatOf, mixOutEndMasterBeat, playStartMasterBeat, playableEndMasterBeat, playableEndRecordBeat, recordBeatOf } from '@core/timeline'
import type {
  Band,
  BandMove,
  LogEntry,
  Play,
  PlayId,
  PlaylistId,
  RecordAnalysis,
  RecordId,
  SelectorRecord,
  SessionState,
  Settings,
  Transition,
  TransitionId,
} from '@shared/types'
import type { DeckState, DeckStatus, DeckUserState, MixEngineEvent, PrepareOptions } from '../engine/MixEngine'
import { FILTER_BYPASS, filterDescription } from '../perform/knobMath'
import {
  HOLD_MARGIN_BEATS,
  JOIN_LEAD_BEATS,
  coarseLock,
  describeUnplayablePlaylist,
  lockInfoOf,
  playlistReadiness,
  type LockInfo,
} from './plan'

/** The part of the MixEngine the controller drives. The real engine satisfies it as is; tests pass a fake. */
export interface SessionEngine {
  readonly isRunning: boolean
  /** 'simulated' when the engine found no running audio clock and (in the smoke test only) runs on a stand-in. */
  readonly clockMode?: 'audio' | 'simulated'
  start(targetBpm: number, leadSec?: number): Promise<number>
  stop(): void
  nowMasterBeat(): number
  audibleMasterBeat(): number
  setMasterGain(value: number): void
  getMasterLevel(): number
  prepareDeck(play: Play, record: SelectorRecord, analysis: RecordAnalysis | null | undefined, options?: PrepareOptions): Promise<void>
  scheduleDeck(play: Play): Promise<void>
  setPlayEnd(play: Play): void
  releaseDeck(playId: PlayId): void
  applyTransition(transition: Transition): void
  clearOutgoingTransition(playId: PlayId): void
  /** The transition into this play is withheld: if its deck comes on before one is applied again, it comes on silent. */
  holdDeckSilent(playId: PlayId): void
  setEq(playId: PlayId, band: Band, value: number): void
  setKill(playId: PlayId, band: Band, on: boolean): void
  setFilter(playId: PlayId, value: number): void
  setEcho(playId: PlayId, amount: number): void
  setEchoOut(playId: PlayId, on: boolean): void
  setFader(playId: PlayId, value: number): void
  pitchDip(playId: PlayId, rate: number | null): void
  brake(playId: PlayId, on: boolean, seconds?: number): void
  scratchStart(playId: PlayId): void
  scratchMove(playId: PlayId, deltaBeats: number): void
  scratchEnd(playId: PlayId): void
  loopRoll(playId: PlayId, beats: number | null): void
  getDeckState(playId: PlayId, options?: { meters?: boolean }): DeckState | undefined
  getDeckIds(): PlayId[]
  subscribe(listener: (event: MixEngineEvent) => void): () => void
  /** Opens the audio output and loads what a session needs, ahead of `start`, so the click on Start does not pay for it. */
  init?(): Promise<void>
  /** Lets the output go idle again when no session came of the warm-up. */
  idle?(): void
  /** Frees prepared audio no deck is waiting for (records rerolled away from, a first pick that was not used). */
  dropSparePrepared?(): void
}

export interface SessionControllerDeps {
  engine: SessionEngine
  /** Read on every decision, so edits to the library are seen at once. */
  getLibrary(): SessionLibrary
  getSettings(): Settings
  /** Synchronous: the analysis if it is in memory and current, else null. */
  getAnalysis(recordId: RecordId): RecordAnalysis | null | undefined
  /** Brings the analyses of these records into memory. Must not reject for a single unreadable record. */
  loadAnalyses(recordIds: readonly RecordId[]): Promise<void>
  rng?: () => number
  /** Period of the tick loop; 0 means the owner calls `tick()` itself (tests). */
  tickMs?: number
  engineStartTimeoutMs?: number
  /**
   * Called when a session starts; returns the function that undoes it when the
   * session ends. Used to hold back background work that would compete with
   * deck preparation for the one DSP worker.
   */
  holdBackground?: () => () => void
  onSessionStarted?: (playlistId: PlaylistId) => void
  /**
   * Prepare a deck after the current one only once the transition that brings it in is this many beats away (or the
   * lock lead plus PREPARE_AFTER_LOCK_MARGIN_BEATS, whichever is more), instead of as soon as it is planned. Default
   * PREPARE_AHEAD_BEATS; null: at once, as before #16 step 6b. See `setPrepareAhead`.
   */
  prepareAheadBeats?: number | null
}

/** A lazily prepared deck still starts at least this long before its lock-in (README 10: the lock lead is the load time). */
export const PREPARE_AFTER_LOCK_MARGIN_BEATS = 32

/**
 * How far ahead of its transition the deck after the current one is prepared (#16 step 6b, the spare-deck
 * experiment). Preparing it as soon as it is planned kept a second 73 MB deck (and every reroll's preparation) in the
 * renderer for most of each record; 15-minute runs on the reference crate measured a renderer median of 287 MB that
 * way and 202 MB preparing 64 beats ahead, with every deck ready at its lock-in and none late
 * (benchmarks/memory/2026-12-15-windows-step6b-*.md). 128 beats (a minute at 126 BPM) keeps twice that margin for a
 * slower machine, or a load the ledger holds back until a blend has finished: a preparation took at most 3 s there.
 */
export const PREPARE_AHEAD_BEATS = 128

/**
 * How long before the lock-in the choice of next record closes (`SessionPlanner.choiceClosed`): the time a new choice
 * needs to be loaded, so that the deck of whatever is chosen is ready when it locks in (README 10: "locked in" means
 * there is no longer enough time before it starts, and loading is part of that time).
 *
 * Measured (#16): every deck that was still loading at its lock-in in the memory benchmarks (Windows low tier, macOS
 * and Linux nightly runs, 6 misses in 30 lock-ins) was the result of a reroll made 1.9–4.4 s before that lock-in, and
 * its preparation took 2.0–4.8 s; no other deck missed. The longest preparation of a ten-minute record seen on any
 * machine is 4.8 s (Ogg Vorbis on the 7 GiB macOS runner, 3 cores); 8 s is that with two thirds again of margin, and
 * a deck that is needed this soon never waits for a blend, for memory or for Prepare's audition (the ledger takes the
 * slot back from the audition: memoryBudget.ts `onPreempt`). 8 s is about 17 beats at 126 BPM, so with the default
 * lock lead of 32 beats the choice closes about 23 s before the transition starts.
 */
export const CHOICE_LOAD_LEAD_SEC = 8

/**
 * - `idle`      nothing has been started yet
 * - `preparing` analyses are being loaded and the first decks stretched
 * - `playing`   the clock runs
 * - `stopped`   a session was stopped; its plan stays visible
 * - `error`     the session could not start; see `lastError`
 */
export type SessionControllerStatus = 'idle' | 'preparing' | 'playing' | 'stopped' | 'error'

export interface DeckView {
  playId: PlayId
  recordId: RecordId
  status: DeckStatus
  /** 0..1 while preparing (in steps of 1%), 1 afterwards. */
  progress: number
  error?: string
  /** The deck came on after its play had started and joined part-way through, in phase. */
  late: boolean
  /** Beats after the start of its play at which a late deck came on, else 0. */
  lateBeats: number
  /** What the human has the deck's controls at. */
  controls: DeckUserState
}

/**
 * A transition that could not be played as planned because the incoming deck
 * was not on in time.
 * - `waiting`: the outgoing record is being kept at full level until the incoming one is ready;
 * - `delayed`: the incoming record joined at `joinBeat` and the planner re-timed the moves (see `session.transitions`); they can be edited again;
 * - `skipped`: the incoming record never made it; the mix went on from the record before it.
 */
export interface HoldView {
  transitionId: TransitionId
  phase: 'waiting' | 'delayed' | 'skipped'
  sinceBeat: number
  joinBeat?: number
}

export interface SessionAlert {
  severity: 'warning' | 'error'
  code: 'deck-late' | 'running-out' | 'silence' | 'prepare-failed' | 'no-next'
  message: string
}

export interface SessionView {
  status: SessionControllerStatus
  /** What is happening while `preparing`. */
  statusDetail: string | null
  /**
   * The plan as it is being played: the planner's state (its log is the one
   * log of the session), with the real end of a play whose transition is
   * being withheld or was taken over by another record.
   */
  session: SessionState
  playlistId: PlaylistId | null
  /** Tempo of the running (or last) session. */
  targetBpm: number
  /**
   * README 9a: the tempo is set ahead of time and a session sticks to it. When
   * the setting is changed while a session runs, this is the new value: it
   * applies from the next session start. Null when the setting matches.
   */
  pendingTargetBpm: number | null
  tempoNote: string | null
  /** Whole master beat of the scheduling clock; changes once a beat. For anything finer use `getNowMasterBeat()`. */
  beat: number
  currentPlayId: PlayId | null
  upcomingPlayId: PlayId | null
  /** The play before the current one while its deck can still be heard. */
  outgoingPlayId: PlayId | null
  /** Lock state of the upcoming play, rounded to whole beats and seconds. */
  lock: LockInfo | null
  decks: Record<PlayId, DeckView>
  holds: Record<TransitionId, HoldView>
  alert: SessionAlert | null
  lastError: string | null
  /** 0..1 while `preparing`: progress of the first deck. */
  startProgress: number
  /** The records being loaded ahead of Start for the playlist shown in pre-flight; null when nothing is. */
  primed: PrimeView | null
}

/**
 * The first two records of the session that Start would begin, loaded while
 * the human is still looking at the pre-flight panel. README 9b's random
 * first pick is made here, a moment earlier than the click, and kept: Start
 * then plays exactly these (as long as the playlist and tempo are the same).
 */
export interface PrimeView {
  playlistId: PlaylistId
  /** Records being loaded: one or two. */
  total: number
  /** How many of them are ready to play. */
  ready: number
  /** 0..1 over all of them. */
  progress: number
  /** Nothing more will happen: every record is either ready or could not be loaded. */
  settled: boolean
  /** The record the session will open with, so it can be named and drawn again before Start. */
  firstRecordId: RecordId | null
}

/** A deck by play id, or by its role in the mix right now. */
export type DeckTarget = PlayId | 'current' | 'upcoming' | 'outgoing'

const OK: CommandResult = { ok: true }
const refuse = (reason: string): CommandResult => ({ ok: false, reason })
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const DEFAULT_TICK_MS = 40
const DEFAULT_ENGINE_START_TIMEOUT_MS = 10_000
/** A deck is prepared this many times before its record is given up on for the session. */
const MAX_PREPARE_ATTEMPTS = 2
const MAX_START_ATTEMPTS = 3
/** When the first transition is closer than this, the session waits for the second deck before starting the clock. */
const SHORT_RUNWAY_SEC = 20
/** A past deck the engine has not ended by itself this long after its end is released by hand. */
const RELEASE_GRACE_BEATS = 2
/** How far ahead the end of the last sounding record is reported as a problem. */
const RUNNING_OUT_BEATS = 16
/** Continuous knobs are logged once they have been still for this long. */
const CONTROL_LOG_DEBOUNCE_MS = 450

const defaultControls = (): DeckUserState => ({
  eq: { low: 1, mid: 1, high: 1 },
  kill: { low: false, mid: false, high: false },
  filter: 0,
  echo: 0,
  echoOut: false,
  fader: 1,
  pitch: null,
  brake: false,
  scratching: false,
  loopRoll: null,
})

const EMPTY_SESSION: SessionState = Object.freeze({
  status: 'idle',
  targetBpm: 0,
  plays: [],
  transitions: [],
  history: [],
  log: [],
}) as SessionState

export function idleSessionView(targetBpm: number): SessionView {
  return {
    status: 'idle',
    statusDetail: null,
    session: { ...EMPTY_SESSION, targetBpm },
    playlistId: null,
    targetBpm,
    pendingTargetBpm: null,
    tempoNote: null,
    beat: 0,
    currentPlayId: null,
    upcomingPlayId: null,
    outgoingPlayId: null,
    lock: null,
    decks: {},
    holds: {},
    alert: null,
    lastError: null,
    startProgress: 0,
    primed: null,
  }
}

interface Deferred {
  promise: Promise<boolean>
  resolve(value: boolean): void
}

function deferred(): Deferred {
  let resolve: (value: boolean) => void = () => undefined
  const promise = new Promise<boolean>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** What the controller knows about the deck of one play. */
interface DeckTrack {
  play: Play
  record: SelectorRecord
  attempts: number
  preparing: boolean
  prepared: boolean
  scheduleRequested: boolean
  scheduled: boolean
  scheduledAtBeat: number
  late: boolean
  ended: boolean
  failed?: string
  progress: number
  /** `endRecordBeat` the engine was last given for this play. */
  pushedEnd?: number
  controls: DeckUserState
  /** Resolves true when the deck is prepared, false when it failed for good or was dropped. */
  done: Deferred
}

interface Hold {
  phase: 'waiting' | 'delayed'
  sinceBeat: number
  joinBeat: number
  /**
   * The transition's start has passed without its deck, and the log says so. A
   * hold is opened a little ahead of the start (HOLD_MARGIN_BEATS) so that the
   * fades are out of the engine before they would begin; until the start has
   * really been missed nobody is told the record is late, because it may
   * still make it.
   */
  announced: boolean
  /** The planner has been asked to re-time the transition for the late join. */
  retimed?: boolean
}

/** One record loaded ahead of Start. */
interface PrimedDeck {
  /** The play as the planner will make it again, under an id of its own so it never collides with a session's. */
  play: Play
  progress: number
  state: 'loading' | 'ready' | 'failed'
}

interface Primed {
  playlistId: PlaylistId
  bpm: number
  /**
   * The playlist's playable records when the picks were drawn (see `playablePool`). When more records become
   * playable before Start (suggestions accepted one by one), the opener is drawn again: one drawn from the first
   * record accepted would otherwise open the set even when it is the one record the opener rules leave out.
   */
  pool: string
  /** The random numbers the planner drew for these picks; replayed at Start so it draws the same ones. */
  tape: number[]
  decks: PrimedDeck[]
}

/** Draws from `tape` until it is used up, then from `rng`. */
function replayRng(tape: readonly number[], rng: () => number): () => number {
  let index = 0
  return () => (index < tape.length ? tape[index++] : rng())
}

/** A record whose audio could not be prepared this session. */
interface Quarantined {
  /** Identity of the file that failed; a different one is worth another try. */
  tag: string
  /** Shown wherever the planner explains why the record is not a candidate. */
  reason: string
}

/** What the engine was last told about one planned transition. */
interface AppliedTransition {
  source: Transition
  phase: 'plan' | 'waiting' | 'delayed'
  /** The play the engine fades out with it; differs from `source.fromPlayId` when a record was skipped. */
  fromPlayId: PlayId
  /** Null while waiting: the outgoing deck has no transition. */
  effective: Transition | null
}

export class SessionController {
  private readonly deps: SessionControllerDeps
  private readonly engine: SessionEngine
  private readonly rng: () => number
  private readonly tickMs: number

  private planner: SessionPlanner | null = null
  private unsubscribePlanner: (() => void) | null = null
  /** Bumped whenever a session starts or ends, so work begun for an older one can tell it is stale. */
  private generation = 0
  /** The clock runs and the plan is being executed. */
  private active = false
  private status: SessionControllerStatus = 'idle'
  private statusDetail: string | null = null
  private lastError: string | null = null
  private settings: Settings
  private sessionBpm: number
  private playlistId: PlaylistId | null = null

  private readonly tracks = new Map<PlayId, DeckTrack>()
  private readonly holds = new Map<TransitionId, Hold>()
  private readonly applied = new Map<TransitionId, AppliedTransition>()
  /** Analyses of the records in the plan, kept so they outlive the cache they came from. */
  private pinned = new Map<RecordId, RecordAnalysis>()
  /** Records whose audio could not be prepared this session. The planner is told to leave them out. */
  private readonly quarantine = new Map<RecordId, Quarantined>()
  /**
   * Records left out because their file, left where the DJ keeps it, cannot be read right now (a drive that is
   * not connected, a file that was moved). Kept apart from the quarantine: these come back by themselves the
   * moment the file does, whatever was tried before.
   */
  private readonly unavailable = new Map<RecordId, string>()
  /** Plays whose record was found deleted or unplayable in the library, so each is dealt with (and logged) once. */
  private readonly vanished = new Set<PlayId>()

  /** The session as last built for the view; what stays on screen after the planner is let go. */
  private effectiveSession: SessionState = EMPTY_SESSION
  private sessionDirty = true
  private decksDirty = true
  private holdsDirty = true

  private timer: ReturnType<typeof setInterval> | undefined
  private reconciling = false
  private reconcileAgain = false
  private readonly controlLogTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private resumeBackground: (() => void) | null = null
  private readonly unsubscribeEngine: () => void
  private primed: Primed | null = null
  /** Bumped whenever priming starts or is abandoned, so an older one that is still loading analyses gives up. */
  private primeToken = 0
  /** The transition whose lock-in last had the spare prepared audio dropped. */
  private sparesDroppedFor: TransitionId | undefined
  private prepareAheadBeats: number | null = null

  private view: SessionView
  private readonly listeners = new Set<(view: SessionView) => void>()

  constructor(deps: SessionControllerDeps) {
    this.deps = deps
    this.engine = deps.engine
    this.rng = deps.rng ?? Math.random
    this.tickMs = deps.tickMs ?? DEFAULT_TICK_MS
    this.settings = { ...deps.getSettings() }
    this.sessionBpm = this.settings.targetBpm
    this.view = idleSessionView(this.sessionBpm)
    this.prepareAheadBeats = deps.prepareAheadBeats === undefined ? PREPARE_AHEAD_BEATS : deps.prepareAheadBeats
    this.unsubscribeEngine = this.engine.subscribe((event) => this.onEngineEvent(event))
  }

  // --- observation ----------------------------------------------------------------

  getView(): SessionView {
    return this.view
  }

  subscribe(listener: (view: SessionView) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Master beat of the scheduling clock: what `advance` and every command are measured against. 0 unless playing. */
  getClockMasterBeat(): number {
    return this.active ? this.engine.nowMasterBeat() : 0
  }

  /** Master beat leaving the loudspeakers right now; use it to draw the playhead. Not reactive: read it per frame. */
  getNowMasterBeat(): number {
    return this.active ? this.engine.audibleMasterBeat() : 0
  }

  /** Exact lock state of the upcoming play right now. Not reactive. */
  getLock(): LockInfo | null {
    const planner = this.planner
    if (!planner || !this.active) return null
    return lockInfoOf(planner.getUpcomingPlay(), planner.getUpcomingTransition(), this.settings.lockLeadBeats, this.getClockMasterBeat(), this.sessionBpm, this.loadLeadBeats())
  }

  /** `CHOICE_LOAD_LEAD_SEC` in beats of the session's tempo (which does not change during a session, README 9a). */
  private loadLeadBeats(): number {
    return this.sessionBpm > 0 ? (CHOICE_LOAD_LEAD_SEC * this.sessionBpm) / 60 : 0
  }

  /** Live state of one deck (position, effect, automation gains, and the band meters when asked). Not reactive. */
  getDeckState(target: DeckTarget, options?: { meters?: boolean }): DeckState | undefined {
    const playId = this.resolveTarget(target)
    return playId ? this.engine.getDeckState(playId, options) : undefined
  }

  getMasterLevel(): number {
    return this.engine.getMasterLevel()
  }

  /** The play id behind a role, or the id itself if that play has a deck. */
  resolveTarget(target: DeckTarget): PlayId | undefined {
    if (target === 'current') return this.view.currentPlayId ?? undefined
    if (target === 'upcoming') return this.view.upcomingPlayId ?? undefined
    if (target === 'outgoing') return this.view.outgoingPlayId ?? undefined
    return this.tracks.has(target) ? target : undefined
  }

  /** The analysis a play was planned with, even after the analysis cache has moved on. */
  getPinnedAnalysis(recordId: RecordId): RecordAnalysis | undefined {
    return this.pinned.get(recordId)
  }

  // --- before the start --------------------------------------------------------------

  /**
   * Opens the audio output ahead of time. Creating the AudioContext blocks the
   * main thread for about a quarter of a second on Windows (measured); done
   * when the Perform screen appears, the click on Start no longer waits for it.
   */
  warm(): void {
    void this.engine.init?.().catch(() => undefined)
  }

  /**
   * Picks the first two records of the session that Start would begin on this
   * playlist and loads them now (decode + stretch: 0.6–1.5 s for long files),
   * so that Start only has to start the clock. Safe to call again and again:
   * the same playlist at the same tempo is left alone, anything else replaces
   * what was primed. Does nothing while a session is starting or playing.
   */
  async prime(playlistId: PlaylistId, avoidFirst?: RecordId): Promise<void> {
    if (this.busy()) return
    const settings = { ...this.deps.getSettings() }
    const bpm = settings.targetBpm
    if (!(bpm > 0) || !Number.isFinite(bpm)) return
    const playlist = this.deps.getLibrary().playlists.find((p) => p.id === playlistId)
    if (
      avoidFirst === undefined &&
      this.primed &&
      this.primed.playlistId === playlistId &&
      this.primed.bpm === bpm &&
      playlist !== undefined &&
      this.primed.pool === this.playablePool(playlist.recordIds)
    )
      return
    this.cancelPrime()
    const token = ++this.primeToken
    if (!playlist) return
    this.warm()
    await this.deps.loadAnalyses(this.analysableIds(playlist.recordIds)).catch(() => undefined)
    if (token !== this.primeToken || this.busy()) return
    const pool = this.playablePool(playlist.recordIds)

    // A new opener was asked for: draw again (a few times at most) until the draw lands on another record.
    const OPENER_DRAWS = 12
    let tape: number[] = []
    let planner: SessionPlanner | undefined
    for (let draw = 0; draw < (avoidFirst === undefined ? 1 : OPENER_DRAWS); draw++) {
      const drawn: number[] = []
      const candidate = new SessionPlanner({
        settings,
        rng: () => {
          const value = this.rng()
          drawn.push(value)
          return value
        },
        getLibrary: () => this.deps.getLibrary(),
        getAnalysis: this.lookupAnalysis,
      })
      if (!candidate.start(playlistId).ok) return
      tape = drawn
      planner = candidate
      if (candidate.getCurrentPlay()?.recordId !== avoidFirst) break
    }
    if (!planner) return
    const library = this.deps.getLibrary()
    const primed: Primed = { playlistId, bpm, pool, tape, decks: [] }
    this.primed = primed
    const plays = [planner.getCurrentPlay(), planner.getUpcomingPlay()].filter((play): play is Play => play !== undefined)
    plays.forEach((planned, index) => {
      const record = library.records.find((r) => r.id === planned.recordId)
      if (!record) return
      const deck: PrimedDeck = { play: { ...planned, id: `prime-${token}-${index}` }, progress: 0, state: 'loading' }
      primed.decks.push(deck)
      const mine = (): boolean => this.primed === primed
      const onProgress = (fraction: number): void => {
        const rounded = Math.round(Math.min(1, Math.max(0, fraction)) * 20) / 20
        if (!mine() || deck.state !== 'loading' || rounded === deck.progress) return
        deck.progress = rounded
        this.publish()
      }
      this.engine.prepareDeck(deck.play, record, this.lookupAnalysis(record.id), { targetBpm: bpm, onProgress }).then(
        () => {
          if (!mine()) return
          deck.state = 'ready'
          deck.progress = 1
          this.publish()
        },
        () => {
          // Not reported here: Start prepares the record again and says what is wrong with it, with its retries.
          if (!mine()) return
          deck.state = 'failed'
          this.publish()
        },
      )
    })
    this.publish()
  }

  /**
   * Draws another opening record before Start (README 9b keeps the opener random; this is a reroll of that draw)
   * and loads it in place of the one primed.
   */
  async rerollOpener(playlistId: PlaylistId): Promise<void> {
    const previous = this.primed?.playlistId === playlistId ? this.primed.decks[0]?.play.recordId : undefined
    this.cancelPrime()
    await this.prime(playlistId, previous)
  }

  /** Lets go of what `prime` loaded (the human left pre-flight, or chose another playlist or tempo). */
  cancelPrime(): void {
    this.primeToken += 1
    const primed = this.primed
    if (!primed) return
    this.primed = null
    for (const deck of primed.decks) this.engine.releaseDeck(deck.play.id)
    // Released decks leave their audio in the engine's cache for a moment; nobody is about to ask for it.
    if (!this.busy()) this.engine.dropSparePrepared?.()
    this.publish()
  }

  /** A session is starting or playing. A method, because the status changes across every await. */
  private busy(): boolean {
    return this.status === 'preparing' || this.status === 'playing'
  }

  private primeView(): PrimeView | null {
    const primed = this.primed
    if (!primed || primed.decks.length === 0) return null
    const previous = this.view.primed
    const total = primed.decks.length
    const ready = primed.decks.filter((deck) => deck.state === 'ready').length
    const progress = primed.decks.reduce((sum, deck) => sum + (deck.state === 'loading' ? deck.progress : 1), 0) / total
    const settled = primed.decks.every((deck) => deck.state !== 'loading')
    const firstRecordId = primed.decks[0]?.play.recordId ?? null
    if (
      previous &&
      previous.playlistId === primed.playlistId &&
      previous.total === total &&
      previous.ready === ready &&
      previous.progress === progress &&
      previous.settled === settled &&
      previous.firstRecordId === firstRecordId
    )
      return previous
    return { playlistId: primed.playlistId, total, ready, progress, settled, firstRecordId }
  }

  // --- lifecycle ------------------------------------------------------------------

  /**
   * Starts a session on the playlist: loads the analyses the planner needs,
   * lets it pick the first record (README 9b) and the next, prepares their
   * decks, starts the clock and schedules them. A running session is stopped first.
   */
  async start(playlistId: PlaylistId): Promise<CommandResult> {
    this.teardown()
    const generation = ++this.generation
    const stale = (): boolean => this.generation !== generation
    const stopped = (): CommandResult => refuse('The session was stopped while it was starting.')

    this.settings = { ...this.deps.getSettings() }
    const settings = this.settings
    const bpm = settings.targetBpm
    // What pre-flight loaded ahead for this playlist and tempo is taken over: the planner is given the same random
    // numbers, so it makes the same picks and finds their audio ready. Anything else that was primed is let go.
    this.primeToken += 1
    let primed = this.primed
    this.primed = null
    if (primed && (primed.playlistId !== playlistId || primed.bpm !== bpm)) {
      for (const deck of primed.decks) this.engine.releaseDeck(deck.play.id)
      primed = null
    }
    const releasePrimed = (): void => {
      for (const deck of primed?.decks ?? []) this.engine.releaseDeck(deck.play.id)
      primed = null
    }
    this.sparesDroppedFor = undefined
    this.sessionBpm = bpm
    this.playlistId = playlistId
    this.effectiveSession = { ...EMPTY_SESSION, targetBpm: bpm }
    this.quarantine.clear()
    this.pinned = new Map()
    this.lastError = null
    this.status = 'preparing'
    this.statusDetail = 'Reading the playlist…'
    this.markAllDirty()
    this.publish()

    if (!(bpm > 0) || !Number.isFinite(bpm)) {
      releasePrimed()
      return this.fail(`The target tempo (${bpm} BPM) is not valid. Set it in Settings, then start again.`)
    }
    const playlist = this.deps.getLibrary().playlists.find((p) => p.id === playlistId)
    if (!playlist) {
      releasePrimed()
      return this.fail('That playlist no longer exists. Choose another one in the library.')
    }

    this.resumeBackground = this.deps.holdBackground?.() ?? null
    try {
      await this.deps.loadAnalyses(this.analysableIds(playlist.recordIds))
    } catch (error) {
      releasePrimed()
      if (stale()) return stopped()
      return this.fail(`The analyses of playlist "${playlist.name}" could not be read: ${messageOf(error)}`)
    }
    if (stale()) {
      releasePrimed()
      return stopped()
    }

    // What went wrong in an earlier attempt must still be readable in the log of the attempt that worked.
    let carried: LogEntry[] = []
    for (let attempt = 1; ; attempt++) {
      const planner = new SessionPlanner({
        settings: this.plannerSettings(),
        // Only the first attempt replays the primed picks; a retry is one because a pick could not be prepared.
        rng: primed && attempt === 1 ? replayRng(primed.tape, this.rng) : this.rng,
        getLibrary: () => this.deps.getLibrary(),
        getAnalysis: this.lookupAnalysis,
        loadLeadBeats: this.loadLeadBeats(),
      })
      for (const [recordId, entry] of this.quarantine) planner.excludeRecord(recordId, entry.reason)
      this.unavailable.clear()
      this.syncAvailability(planner)
      const result = planner.start(playlistId)
      if (!result.ok) {
        releasePrimed()
        const library = this.deps.getLibrary()
        const current = library.playlists.find((p) => p.id === playlistId) ?? playlist
        const readiness = playlistReadiness(current, library.records, this.lookupAnalysis)
        if (this.quarantine.size > 0) return this.fail(`The session could not start: ${this.lastError ?? result.reason}`)
        // The planner's reason is exact but terse; when nothing is playable, say how far each record is and what to do next.
        const playable = readiness.prepared - readiness.preparedWithoutAnalysis
        return this.fail(playable > 0 ? result.reason : describeUnplayablePlaylist(current, readiness))
      }
      for (const entry of carried) planner.note(0, entry.kind, entry.message)
      this.attachPlanner(planner)
      this.reconcile()
      // The session's own decks now hold on to the audio they share with the primed ones (or the picks came out
      // differently, the library having changed since): either way the primed decks have done their job.
      releasePrimed()
      const first = planner.getCurrentPlay()
      const track = first ? this.tracks.get(first.id) : undefined
      if (!first || !track) return this.fail('The first record disappeared from the library while the session was starting.')
      this.statusDetail = `Loading "${track.record.title}"…`
      this.publish()
      const ready = await track.done.promise
      if (stale()) return stopped()
      if (ready) break
      const reason = track.failed ?? 'it could not be prepared'
      if (attempt >= MAX_START_ATTEMPTS) return this.fail(`The session could not start: ${reason}`)
      carried = planner.getState().log.filter((entry) => entry.kind === 'warning')
      this.detachPlanner()
      this.dropAllTracks()
    }

    // A record with a short runway reaches its transition within seconds; have the next deck ready before the clock runs.
    for (let i = 0; i < 4; i++) {
      const upcoming = this.planner?.getUpcomingPlay()
      const track = upcoming ? this.tracks.get(upcoming.id) : undefined
      if (!upcoming || !track || track.prepared || track.failed) break
      if ((upcoming.anchorMasterBeat * 60) / bpm >= SHORT_RUNWAY_SEC) break
      this.statusDetail = `Loading "${track.record.title}"…`
      this.publish()
      await track.done.promise
      if (stale()) return stopped()
    }

    this.statusDetail = 'Opening the audio output…'
    this.publish()
    this.engine.setMasterGain(settings.masterGain)
    try {
      await this.startEngine(bpm)
    } catch (error) {
      if (stale()) return stopped()
      return this.fail(messageOf(error))
    }
    if (stale()) return stopped()
    // Said in the session's own log too: whoever reads it must know that this session made no sound.
    if (this.engine.clockMode === 'simulated') {
      this.note('warning', 'No audio output is running: this session follows a simulated clock and makes no sound (automated test mode).')
    }

    this.active = true
    this.status = 'playing'
    this.statusDetail = null
    if (this.tickMs > 0) this.timer = setInterval(() => this.tick(), this.tickMs)
    this.reconcile()
    this.publish()
    this.deps.onSessionStarted?.(playlistId)
    return OK
  }

  /** Stops playback. The plan and the log stay visible until the next start. */
  stop(): void {
    if (this.status === 'idle' || this.status === 'stopped' || this.status === 'error') return
    this.generation += 1
    // The planner's last snapshot carries "Session stopped.", stamped with where the clock is; keep it before letting go of the planner.
    this.planner?.stop(this.getClockMasterBeat())
    this.keepSession()
    this.teardown()
    this.status = 'stopped'
    this.statusDetail = null
    this.markAllDirty()
    this.publish()
  }

  /**
   * Writes something the session should know about but did not cause (the
   * audio output was unplugged, say) into its log. Without a running session
   * there is no log to write to and nothing happens.
   */
  logNotice(message: string): void {
    if (!this.playingPlanner()) return
    this.note('warning', message)
    this.publish()
  }

  /** Stops everything and detaches from the engine. The controller cannot be used afterwards. */
  dispose(): void {
    this.cancelPrime()
    this.stop()
    this.teardown()
    this.unsubscribeEngine()
    this.listeners.clear()
  }

  /**
   * One step of the loop: reports the playhead to the planner (which promotes
   * and plans), then brings the engine in line with the plan. Runs on a timer
   * rather than on animation frames, so it keeps going while the window is hidden.
   */
  tick(): void {
    const planner = this.planner
    if (!planner || !this.active) return
    const now = this.engine.nowMasterBeat()
    planner.advance(now)
    // Once the next record is locked in nothing can be rerolled back to: the stretched audio kept for that
    // (some 125 MB per long record) can no longer be played at once, so it is let go.
    const upcoming = planner.getUpcomingTransition()
    if (upcoming && this.sparesDroppedFor !== upcoming.id && planner.isLocked(now)) {
      this.sparesDroppedFor = upcoming.id
      this.engine.dropSparePrepared?.()
    }
    this.reconcile()
    this.publish()
  }

  // --- changes to the plan (README 10, 11) -----------------------------------------

  /**
   * How far ahead of its transition a deck after the current one is prepared (see `prepareAheadBeats`); null: as
   * soon as it is planned. Takes effect at the next tick.
   */
  setPrepareAhead(beats: number | null): void {
    this.prepareAheadBeats = beats === null || !Number.isFinite(beats) ? null : Math.max(0, beats)
  }

  /** Whether the deck of the play at `index` is to be prepared now (always, unless prepared lazily and still far off). */
  private preparesNow(index: number, currentIndex: number, transitions: readonly Transition[], now: number): boolean {
    const ahead = this.prepareAheadBeats
    if (ahead === null || !this.active || index <= currentIndex) return true
    const incoming = transitions[index - 1]
    if (!incoming) return true
    const lead = Math.max(ahead, this.settings.lockLeadBeats + PREPARE_AFTER_LOCK_MARGIN_BEATS)
    return now >= incoming.startMasterBeat - lead
  }

  /** Asks for a different next record. Refused once the upcoming play is locked in. */
  reroll(): CommandResult {
    const planner = this.playingPlanner()
    if (!planner) return refuse('Reroll refused: no session is playing.')
    return planner.reroll(this.getClockMasterBeat())
  }

  /** Makes `recordId` the next record. Its analysis is loaded first if it is not in memory. */
  async overrideNext(recordId: RecordId): Promise<CommandResult> {
    const generation = this.generation
    if (!this.playingPlanner()) return refuse('Override refused: no session is playing.')
    if (!this.lookupAnalysis(recordId)) await this.deps.loadAnalyses([recordId]).catch(() => undefined)
    const planner = this.playingPlanner()
    if (!planner || this.generation !== generation) return refuse('Override refused: the session has ended.')
    return planner.overrideNext(recordId, this.getClockMasterBeat())
  }

  /**
   * README 11: directs playback to another playlist. The analyses of the new
   * playlist are brought into memory first, because the planner selects from
   * what it can read synchronously.
   */
  async switchPlaylist(playlistId: PlaylistId): Promise<CommandResult> {
    const generation = this.generation
    if (!this.playingPlanner()) return refuse('Cannot switch playlist: no session is playing.')
    const playlist = this.deps.getLibrary().playlists.find((p) => p.id === playlistId)
    if (!playlist) return refuse('Cannot switch playlist: it no longer exists.')
    await this.deps.loadAnalyses(this.analysableIds(playlist.recordIds)).catch(() => undefined)
    const planner = this.playingPlanner()
    if (!planner || this.generation !== generation) return refuse('Cannot switch playlist: the session has ended.')
    const result = planner.switchPlaylist(playlistId, this.getClockMasterBeat())
    if (result.ok) {
      this.playlistId = playlistId
      this.publish()
    }
    return result
  }

  /** Applies a human drag to one band's move of a transition. */
  editMove(transitionId: TransitionId, band: Band, patch: Partial<BandMove>): CommandResult {
    const planner = this.playingPlanner()
    if (!planner) return refuse('No session is playing.')
    const held = this.refusalForHeld(transitionId)
    if (held) return held
    return planner.editMove(transitionId, band, patch, this.getClockMasterBeat())
  }

  /** Discards the human edits of a transition, from the playhead on. */
  resetMoves(transitionId: TransitionId): CommandResult {
    const planner = this.playingPlanner()
    if (!planner) return refuse('No session is playing.')
    const held = this.refusalForHeld(transitionId)
    if (held) return held
    return planner.resetMoves(transitionId, this.getClockMasterBeat())
  }

  // --- settings and library ---------------------------------------------------------

  /**
   * Pushes changed settings into the running session: the lock lead, the
   * exclusion ratio and the master gain apply at once. The tempo does not
   * (README 9a): a session sticks to the BPM it started with.
   */
  applySettings(settings: Settings): void {
    this.settings = { ...settings }
    // Without a session there is nothing to stick to: the view simply shows the tempo the next one will use.
    if (this.status === 'idle') this.sessionBpm = settings.targetBpm
    this.planner?.setSettings(this.plannerSettings())
    this.engine.setMasterGain(settings.masterGain)
    this.publish()
  }

  /**
   * Tells the planner which records cannot be read right now, and which can again. Selection, the opener and the
   * replacement of a late deck all leave an excluded record out and say why, so a stick pulled mid-set shrinks the
   * crate instead of stalling the set; plugged back in, its records are candidates again.
   */
  private syncAvailability(planner: SessionPlanner): void {
    const status = this.deps.getLibrary().audioStatus ?? {}
    for (const [recordId, why] of Object.entries(status)) {
      const reason = UNAVAILABLE_REASON[why]
      if (this.unavailable.get(recordId) === reason) continue
      this.unavailable.set(recordId, reason)
      // A load that failed because the file was away says nothing about the file: it gets its chance when it is back.
      this.quarantine.delete(recordId)
      planner.excludeRecord(recordId, reason)
    }
    for (const recordId of [...this.unavailable.keys()]) {
      if (status[recordId] !== undefined) continue
      this.unavailable.delete(recordId)
      const held = this.quarantine.get(recordId)
      if (held) planner.excludeRecord(recordId, held.reason)
      else planner.includeRecord(recordId)
    }
  }

  /**
   * Call when the library changed: the analyses of the session's playlist are
   * brought (back) into memory so newly prepared records become selectable,
   * and a record whose audio was replaced gets another chance.
   */
  onLibraryChanged(): void {
    if (this.quarantine.size > 0) {
      const records = new Map(this.deps.getLibrary().records.map((record) => [record.id, record]))
      for (const [recordId, entry] of [...this.quarantine]) {
        const record = records.get(recordId)
        if (record && audioTag(record) === entry.tag) continue
        this.quarantine.delete(recordId)
        this.planner?.includeRecord(recordId)
      }
    }
    if (this.planner) this.syncAvailability(this.planner)
    this.reviewPlannedRecords()
    const planner = this.planner
    if (!planner || (this.status !== 'playing' && this.status !== 'preparing')) return
    const playlistId = planner.getState().playlistId
    const playlist = this.deps.getLibrary().playlists.find((p) => p.id === playlistId)
    if (!playlist) return
    const missing = this.analysableIds(playlist.recordIds).filter((id) => !this.deps.getAnalysis(id))
    if (missing.length > 0) void this.deps.loadAnalyses(missing).catch(() => undefined)
  }

  /**
   * A record of the running plan that was deleted from the library, or that is
   * no longer playable (its confirmation withdrawn, its audio detached). The
   * planner only looks at the library when it selects, so a record it has
   * already planned would be mixed in regardless. The next record is replaced,
   * also inside the lock window: the human took it away on purpose. Once its
   * transition has started, or for the record that is playing, the audio is
   * already on a deck and plays on; the log says so.
   */
  private reviewPlannedRecords(): void {
    const planner = this.playingPlanner()
    if (!planner) return
    const library = this.deps.getLibrary()
    const problemWith = (play: Play): string | undefined => {
      const record = library.records.find((r) => r.id === play.recordId)
      if (!record) return 'was removed from the library'
      const playability = playabilityOf(record, this.lookupAnalysis(record.id))
      return playability.playable ? undefined : `is no longer playable (${playability.reason})`
    }
    const titleOf = (play: Play): string => this.titleOf(play.recordId)
    const now = this.getClockMasterBeat()

    const upcoming = planner.getUpcomingPlay()
    if (upcoming && !this.vanished.has(upcoming.id)) {
      const problem = problemWith(upcoming)
      if (problem) {
        this.vanished.add(upcoming.id)
        if (now < upcoming.anchorMasterBeat) {
          // Logs the replacement itself, or a warning when the playlist has nothing else to offer.
          planner.replaceUpcoming(now, `${titleOf(upcoming)} ${problem}.`)
        } else {
          this.note('warning', `${titleOf(upcoming)} ${problem}, but its transition has already started: it plays on from the deck it is on.`)
        }
      }
    }
    const current = planner.getCurrentPlay()
    if (current && !this.vanished.has(current.id)) {
      const problem = problemWith(current)
      if (problem) {
        this.vanished.add(current.id)
        this.note('warning', `${titleOf(current)} ${problem} while it is playing: it plays on from the deck it is on and is not selected again.`)
      }
    }
    this.publish()
  }

  // --- live controls (README 10) -----------------------------------------------------

  /** EQ knob of one band, 0..1.5, 1 = unity. */
  setEq(target: DeckTarget, band: Band, value: number): boolean {
    return this.control(target, (id) => this.engine.setEq(id, band, value), `eq:${band}`, true, (title, user) => `${capitalise(band)} EQ of ${title} set to ${percent(user.eq[band])}.`)
  }

  setKill(target: DeckTarget, band: Band, on: boolean): boolean {
    return this.control(target, (id) => this.engine.setKill(id, band, on), `kill:${band}`, false, (title) => `${capitalise(band)} kill switch of ${title} ${on ? 'engaged' : 'released'}.`)
  }

  /** -1..1: low-pass to the left, high-pass to the right, centre is off. */
  setFilter(target: DeckTarget, value: number): boolean {
    return this.control(target, (id) => this.engine.setFilter(id, value), 'filter', true, (title, user) => {
      const amount = user.filter
      if (Math.abs(amount) < FILTER_BYPASS) return `Filter of ${title} off.`
      // The same cutoff the knob shows ("HP 80 Hz"), not a share of the travel that nothing on screen reads.
      return `Filter of ${title} set to ${filterDescription(amount)}.`
    })
  }

  setEcho(target: DeckTarget, amount: number): boolean {
    return this.control(target, (id) => this.engine.setEcho(id, amount), 'echo', true, (title, user) => `Echo of ${title} set to ${percent(user.echo)}.`)
  }

  setEchoOut(target: DeckTarget, on: boolean): boolean {
    return this.control(target, (id) => this.engine.setEchoOut(id, on), 'echoOut', false, (title) => `Echo out on ${title} ${on ? 'engaged' : 'released'}.`)
  }

  setFader(target: DeckTarget, value: number): boolean {
    return this.control(target, (id) => this.engine.setFader(id, value), 'fader', true, (title, user) => `Fader of ${title} set to ${percent(user.fader)}.`)
  }

  /** Momentary pitch: below 1 dips, above 1 pushes; null lets go and the record slips back into place. */
  pitchDip(target: DeckTarget, rate: number | null): boolean {
    // Engaging and releasing are logged at once; while held the rate follows the pointer and is logged like a knob.
    const playId = this.resolveTarget(target)
    const held = playId !== undefined && this.tracks.get(playId)?.controls.pitch !== null
    return this.control(target, (id) => this.engine.pitchDip(id, rate), 'pitch', held && rate !== null, (title, user) =>
      user.pitch === null ? `Pitch released on ${title}: back in the mix, in place.` : `Pitch ${user.pitch < 1 ? 'dip' : 'push'} on ${title} to ${percent(user.pitch)} speed.`,
    )
  }

  brake(target: DeckTarget, on: boolean, seconds?: number): boolean {
    return this.control(target, (id) => this.engine.brake(id, on, seconds), 'brake', false, (title) => (on ? `Brake on ${title}.` : `Brake released on ${title}: back in the mix, in place.`))
  }

  scratchStart(target: DeckTarget): boolean {
    return this.control(target, (id) => this.engine.scratchStart(id), 'scratch', false, (title) => `Scratching ${title}.`)
  }

  /** Moves the record under the hand by `deltaBeats` (negative is backwards). Not logged: it fires on every pointer move. */
  scratchMove(target: DeckTarget, deltaBeats: number): boolean {
    const playId = this.resolveTarget(target)
    if (!playId) return false
    this.engine.scratchMove(playId, deltaBeats)
    return true
  }

  scratchEnd(target: DeckTarget): boolean {
    return this.control(target, (id) => this.engine.scratchEnd(id), 'scratch', false, (title) => `Scratch released on ${title}: back in the mix, in place.`)
  }

  /** Loops the `beats` that follow; null releases. */
  loopRoll(target: DeckTarget, beats: number | null): boolean {
    return this.control(target, (id) => this.engine.loopRoll(id, beats), 'loopRoll', false, (title, user) =>
      user.loopRoll === null ? `Loop roll released on ${title}: back in the mix, in place.` : `Loop roll of ${formatLoop(user.loopRoll)} on ${title}.`,
    )
  }

  /**
   * Runs one control change on the engine and logs it as a 'user' entry.
   * A `continuous` control (a knob being turned) is logged once it has been
   * still for a moment, with the value it came to rest on; anything else is
   * logged at once and supersedes a pending entry of the same control.
   */
  private control(
    target: DeckTarget,
    apply: (playId: PlayId) => void,
    group: string,
    continuous: boolean,
    describe: (title: string, user: DeckUserState) => string,
  ): boolean {
    const playId = this.resolveTarget(target)
    if (!playId || !this.tracks.has(playId)) return false
    apply(playId)
    const write = (): void => {
      const track = this.tracks.get(playId)
      if (!track) return
      this.note('user', describe(`"${track.record.title}"`, track.controls))
      this.publish()
    }
    const key = `${playId}|${group}`
    const pending = this.controlLogTimers.get(key)
    if (pending !== undefined) clearTimeout(pending)
    this.controlLogTimers.delete(key)
    if (!continuous) {
      write()
    } else {
      this.controlLogTimers.set(
        key,
        setTimeout(() => {
          this.controlLogTimers.delete(key)
          write()
        }, CONTROL_LOG_DEBOUNCE_MS),
      )
    }
    return true
  }

  // --- internals: session plumbing ----------------------------------------------------

  private playingPlanner(): SessionPlanner | null {
    return this.active && this.status === 'playing' ? this.planner : null
  }

  private plannerSettings(): Settings {
    return { ...this.settings, targetBpm: this.sessionBpm }
  }

  /** The planner's view of the analyses: the cache, backed by what the plan already holds. */
  private readonly lookupAnalysis = (recordId: RecordId): RecordAnalysis | null => {
    return this.deps.getAnalysis(recordId) ?? this.pinned.get(recordId) ?? null
  }

  /** The ids of these records that are playable now, as one comparable key. */
  private playablePool(recordIds: readonly RecordId[]): string {
    const records = new Map(this.deps.getLibrary().records.map((record) => [record.id, record]))
    return [...new Set(recordIds)]
      .filter((id) => {
        const record = records.get(id)
        return record !== undefined && playabilityOf(record, this.lookupAnalysis(id)).playable
      })
      .sort()
      .join(' ')
  }

  /** Records whose analysis exists on disk according to the library; the others have nothing to load. */
  private analysableIds(recordIds: readonly RecordId[]): RecordId[] {
    const records = new Map(this.deps.getLibrary().records.map((record) => [record.id, record]))
    return recordIds.filter((id) => Boolean(records.get(id)?.analysisKey))
  }

  private attachPlanner(planner: SessionPlanner): void {
    this.detachPlanner()
    this.planner = planner
    this.unsubscribePlanner = planner.subscribe(() => {
      this.sessionDirty = true
      // A planner that has stopped has nothing left to execute; whoever stopped it publishes the final state.
      if (planner.getState().status !== 'playing') return
      // A change made from inside a reconcile (a note, a re-timed transition) is picked up by that reconcile's next pass.
      if (this.reconciling) {
        this.reconcileAgain = true
        return
      }
      this.reconcile()
      this.publish()
    })
    this.sessionDirty = true
  }

  private detachPlanner(): void {
    this.unsubscribePlanner?.()
    this.unsubscribePlanner = null
    this.planner = null
  }

  private async startEngine(bpm: number): Promise<void> {
    const timeoutMs = this.deps.engineStartTimeoutMs ?? DEFAULT_ENGINE_START_TIMEOUT_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('The audio output did not start. Check that an output device is connected and not in exclusive use by another program, then start again.')),
        timeoutMs,
      )
    })
    try {
      await Promise.race([this.engine.start(bpm), timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** Ends whatever is running without touching `status`: timer, planner subscription, engine, decks. */
  private teardown(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    for (const timer of this.controlLogTimers.values()) clearTimeout(timer)
    this.controlLogTimers.clear()
    const hadSession = this.planner !== null || this.active || this.tracks.size > 0
    this.detachPlanner()
    this.active = false
    for (const track of this.tracks.values()) track.done.resolve(false)
    this.tracks.clear()
    this.holds.clear()
    this.applied.clear()
    this.vanished.clear()
    // Stopping releases every deck, including ones that were only being prepared.
    if (hadSession) this.engine.stop()
    this.resumeBackground?.()
    this.resumeBackground = null
  }

  private fail(message: string): CommandResult {
    this.generation += 1
    this.planner?.stop(this.getClockMasterBeat())
    this.keepSession()
    this.teardown()
    this.status = 'error'
    this.statusDetail = null
    this.lastError = message
    this.markAllDirty()
    this.publish()
    return refuse(message)
  }

  /** Writes to the session's one log, which the planner owns. Without a planner there is no session to log about. */
  private note(kind: LogEntry['kind'], message: string): void {
    this.planner?.note(this.getClockMasterBeat(), kind, message)
  }

  private titleOf(recordId: RecordId): string {
    let title = this.deps.getLibrary().records.find((r) => r.id === recordId)?.title
    if (!title) {
      // Deleted from the library while in the plan: the deck still knows what it is playing.
      for (const track of this.tracks.values()) if (track.record.id === recordId) title = track.record.title
    }
    return title ? `"${title}"` : `record ${recordId}`
  }

  private markAllDirty(): void {
    this.sessionDirty = true
    this.decksDirty = true
    this.holdsDirty = true
  }

  // --- internals: decks ----------------------------------------------------------------

  private createTrack(play: Play, record: SelectorRecord): DeckTrack {
    const track: DeckTrack = {
      play,
      record,
      attempts: 0,
      preparing: false,
      prepared: false,
      scheduleRequested: false,
      scheduled: false,
      scheduledAtBeat: Number.NaN,
      late: false,
      ended: false,
      progress: 0,
      controls: defaultControls(),
      done: deferred(),
    }
    this.tracks.set(play.id, track)
    this.decksDirty = true
    return track
  }

  private owns(track: DeckTrack, generation: number): boolean {
    return this.generation === generation && this.tracks.get(track.play.id) === track
  }

  /** Forgets a play that left the plan and takes its deck out of the engine (a stretch nobody else needs is cancelled). */
  private dropTrack(track: DeckTrack): void {
    this.tracks.delete(track.play.id)
    track.done.resolve(false)
    this.engine.releaseDeck(track.play.id)
    this.decksDirty = true
  }

  private dropAllTracks(): void {
    for (const track of [...this.tracks.values()]) this.dropTrack(track)
    this.holds.clear()
    this.applied.clear()
  }

  private prepare(track: DeckTrack, play: Play): void {
    const generation = this.generation
    track.preparing = true
    track.attempts += 1
    track.pushedEnd = play.endRecordBeat
    this.decksDirty = true
    const onProgress = (fraction: number): void => {
      if (!this.owns(track, generation) || !track.preparing) return
      const rounded = Math.round(Math.min(1, Math.max(0, fraction)) * 100) / 100
      if (rounded === track.progress) return
      track.progress = rounded
      this.decksDirty = true
      this.publish()
    }
    this.engine.prepareDeck(play, track.record, this.lookupAnalysis(play.recordId) ?? this.pinned.get(play.recordId), { targetBpm: this.sessionBpm, onProgress }).then(
      () => {
        if (!this.owns(track, generation)) return
        track.preparing = false
        track.prepared = true
        track.progress = 1
        this.decksDirty = true
        track.done.resolve(true)
        this.reconcile()
        this.publish()
      },
      (error: unknown) => {
        if (!this.owns(track, generation)) return
        track.preparing = false
        // Taken out on purpose (its slot in the mix has passed): nothing to retry.
        if (track.ended) return
        // The schedule request rode on the failed preparation; a retry needs a new one.
        track.scheduleRequested = false
        this.decksDirty = true
        this.onPrepareFailed(track, messageOf(error))
      },
    )
  }

  private onPrepareFailed(track: DeckTrack, reason: string): void {
    const title = `"${track.record.title}"`
    if (track.attempts < MAX_PREPARE_ATTEMPTS) {
      this.note('warning', `Preparing ${title} failed (${reason}); trying once more.`)
      // The next reconcile sees a track that is neither preparing nor prepared and starts it again.
      this.reconcile()
      this.publish()
      return
    }
    track.failed = reason
    // A file left where the DJ keeps it that cannot be read right now (the stick was pulled): it is left out for
    // as long as that lasts and no longer, so it is not quarantined for the session.
    const away = this.deps.getLibrary().audioStatus?.[track.record.id]
    const why = away ? UNAVAILABLE_REASON[away] : `its audio could not be prepared for playback (${reason})`
    if (away) this.unavailable.set(track.record.id, why)
    else this.quarantine.set(track.record.id, { tag: audioTag(track.record), reason: why })
    this.lastError = `${title} could not be prepared for playback: ${away ? why : reason}`
    const planner = this.planner
    planner?.excludeRecord(track.record.id, why)
    this.note('warning', away ? `${title} could not be loaded: ${why}. It is left out until its file is back.` : `${title} could not be prepared for playback (${reason}). It is left out of the selection for the rest of this session.`)
    track.done.resolve(false)

    // The upcoming record cannot be played, so the planner chooses another, even inside the lock window. The
    // replacement may itself be late; the hold logic covers that. Once the transition has started the planner declines.
    if (planner && planner.getUpcomingPlay()?.id === track.play.id) planner.replaceUpcoming(this.getClockMasterBeat(), `${title} cannot be played.`)
    this.reconcile()
    this.publish()
  }

  private schedule(track: DeckTrack, play: Play): void {
    const generation = this.generation
    track.scheduleRequested = true
    this.engine.scheduleDeck(play).then(
      () => {
        if (!this.owns(track, generation)) return
        track.scheduled = true
        // Normally set by the engine's 'deck-scheduled' event at the instant the start command went out.
        // This callback can run much later (a render of the whole screen may sit in between), so its own
        // clock reading would call an on-time deck late.
        if (Number.isNaN(track.scheduledAtBeat)) {
          const now = this.engine.nowMasterBeat()
          track.scheduledAtBeat = now
          track.late = track.late || now > playStartMasterBeat(track.play)
        }
        this.decksDirty = true
        this.reconcile()
        this.publish()
      },
      (error: unknown) => {
        if (!this.owns(track, generation)) return
        // A failed preparation rejects both promises; that path decides about retries.
        if (!track.prepared || track.ended) return
        track.scheduleRequested = false
        track.failed = messageOf(error)
        this.lastError = `"${track.record.title}" could not be put on a deck: ${track.failed}`
        this.note('warning', this.lastError)
        this.decksDirty = true
        this.reconcile()
        this.publish()
      },
    )
  }

  private onEngineEvent(event: MixEngineEvent): void {
    switch (event.type) {
      case 'control': {
        const track = this.tracks.get(event.playId)
        const state = track ? this.engine.getDeckState(event.playId) : undefined
        if (!track || !state) return
        track.controls = state.user
        this.decksDirty = true
        this.publish()
        return
      }
      case 'deck-scheduled': {
        const track = this.tracks.get(event.playId)
        if (!track) return
        if (Number.isNaN(track.scheduledAtBeat)) track.scheduledAtBeat = this.engine.nowMasterBeat()
        if (event.late && !track.late) {
          track.late = true
          this.decksDirty = true
        }
        return
      }
      case 'deck-ended':
      case 'deck-released': {
        // Tracks are forgotten before the controller releases their deck, so an event for a known track is the engine's own doing.
        const track = this.tracks.get(event.playId)
        if (!track || track.ended || !track.scheduled) return
        track.ended = true
        this.decksDirty = true
        this.publish()
        return
      }
      case 'notice': {
        this.note('engine', event.message)
        this.publish()
        return
      }
      case 'error': {
        // Deck errors also arrive as rejected promises, which carry the retry logic; this keeps the ones that have no deck.
        if (event.playId === undefined) {
          this.lastError = event.message
          this.note('warning', event.message)
          this.publish()
        }
        return
      }
      default:
        return
    }
  }

  // --- internals: reconcile --------------------------------------------------------------

  /** Brings the engine in line with the plan. Safe to call at any time and from inside its own consequences. */
  private reconcile(): void {
    if (this.reconciling) {
      this.reconcileAgain = true
      return
    }
    this.reconciling = true
    try {
      do {
        this.reconcileAgain = false
        this.reconcileOnce()
      } while (this.reconcileAgain)
    } finally {
      this.reconciling = false
    }
  }

  private reconcileOnce(): void {
    const planner = this.planner
    if (!planner) return
    const state = planner.getState()
    const { plays } = state
    const now = this.getClockMasterBeat()
    const currentIndex = Math.max(0, plays.findIndex((play) => play.id === state.currentPlayId))
    const indexOf = new Map(plays.map((play, index) => [play.id, index] as const))

    // Plays that left the plan (a reroll, an override, a playlist switch, or simply age).
    for (const track of [...this.tracks.values()]) {
      if (!indexOf.has(track.play.id)) this.dropTrack(track)
    }

    // Every play from the current one on has a track; the analyses of the plan are held on to.
    const library = this.deps.getLibrary()
    const pinned = new Map<RecordId, RecordAnalysis>()
    for (let index = 0; index < plays.length; index++) {
      const play = plays[index]
      const analysis = this.deps.getAnalysis(play.recordId) ?? this.pinned.get(play.recordId)
      if (analysis) pinned.set(play.recordId, analysis)
      let track = this.tracks.get(play.id)
      if (!track && index >= currentIndex) {
        const record = library.records.find((r) => r.id === play.recordId)
        if (record) track = this.createTrack(play, record)
      }
      if (track) track.play = play
    }
    this.pinned = pinned

    if (this.active) this.reconcileTransitions(state, currentIndex, now, indexOf)

    const outgoing = this.outgoingByPlay()
    const endOf = (play: Play): number => effectiveEnd(play, outgoing.get(play.id))

    for (const track of this.tracks.values()) {
      const index = indexOf.get(track.play.id) ?? -1
      const end = endOf(track.play)
      const play: Play = end === track.play.endRecordBeat ? track.play : { ...track.play, endRecordBeat: end }

      if (index < currentIndex) {
        // A past play that never got on (it was skipped) or that the engine did not end by itself: take it out.
        if (track.ended) continue
        const overdue = track.scheduled && this.active && now > masterBeatOf(play, end) + RELEASE_GRACE_BEATS
        if (!track.scheduled || overdue) {
          track.ended = true
          this.decksDirty = true
          this.engine.releaseDeck(track.play.id)
          continue
        }
      } else if (!track.ended && !track.failed) {
        if (!track.preparing && !track.prepared && this.preparesNow(index, currentIndex, state.transitions, now)) this.prepare(track, play)
        if (this.active && !track.scheduleRequested && (track.preparing || track.prepared)) this.schedule(track, play)
      }

      if (track.pushedEnd !== end && (track.preparing || track.prepared) && !track.ended) {
        track.pushedEnd = end
        this.engine.setPlayEnd(play)
        this.sessionDirty = true
      }
    }

    // Nothing may stay on a deck that the plan does not know about.
    if (this.active) {
      for (const playId of this.engine.getDeckIds()) {
        if (!this.tracks.has(playId)) this.engine.releaseDeck(playId)
      }
    }
  }

  /**
   * Gives the engine every transition from the one still sounding on, in the
   * form it can actually be played: as planned, withheld while its incoming
   * deck is missing, or compressed once that deck joined late.
   */
  private reconcileTransitions(state: SessionState, currentIndex: number, now: number, indexOf: Map<PlayId, number>): void {
    const { plays, transitions } = state
    const live = new Set<TransitionId>()
    let first = Math.max(0, currentIndex - 1)
    // An older transition still matters while the record it was withheld from is playing on in its place.
    while (first > 0 && this.holds.get(transitions[first - 1].id)?.phase === 'waiting' && this.isSounding(plays[first - 1].id)) first -= 1
    for (let index = first; index < transitions.length; index++) {
      const transition = transitions[index]
      const to = plays[index + 1]
      if (!plays[index] || !to) continue
      live.add(transition.id)
      const toTrack = this.tracks.get(to.id)
      const title = this.titleOf(to.recordId)

      let hold = this.holds.get(transition.id)
      if (!hold) {
        if (toTrack?.scheduled && toTrack.scheduledAtBeat > transition.startMasterBeat) {
          // The deck came on between two ticks, just after its transition had started.
          hold = { phase: 'delayed', sinceBeat: transition.startMasterBeat, joinBeat: toTrack.scheduledAtBeat + JOIN_LEAD_BEATS, announced: true }
        } else if (!toTrack?.scheduled && now >= transition.startMasterBeat - HOLD_MARGIN_BEATS) {
          hold = { phase: 'waiting', sinceBeat: now, joinBeat: Number.NaN, announced: false }
          // Should the deck come on while its transition is withheld, it must not be heard before its fade-in is in place.
          this.engine.holdDeckSilent(to.id)
        }
        if (hold) {
          this.holds.set(transition.id, hold)
          this.holdsDirty = true
        }
      } else if (hold.phase === 'waiting' && toTrack?.scheduled) {
        if (toTrack.scheduledAtBeat > transition.startMasterBeat) {
          hold.phase = 'delayed'
          hold.joinBeat = Math.max(now, toTrack.scheduledAtBeat) + JOIN_LEAD_BEATS
        } else {
          // The deck came on inside the margin, before the first beat of its transition: it is on time. The hold is
          // dropped and the planned transition, which was taken out of the engine for it, is applied again below.
          this.holds.delete(transition.id)
          if (hold.announced) this.note('engine', `${title} came on just in time after all: its transition plays as planned.`)
          hold = undefined
        }
        this.holdsDirty = true
      }
      if (hold?.phase === 'waiting' && !hold.announced && !toTrack?.scheduled && now >= transition.startMasterBeat) {
        hold.announced = true
        this.holdsDirty = true
        this.note(
          'warning',
          `${title} is not ready for its transition${toTrack?.failed ? ` (${toTrack.failed})` : ''}. ${this.titleOf(plays[index].recordId)} keeps playing past its Postprime Break; the next record joins in phase as soon as it is ready.`,
        )
      }

      const phase = hold?.phase ?? 'plan'
      const fromIndex = this.soundingSourceIndex(state, index, now)
      const from = plays[fromIndex]
      if (hold?.phase === 'delayed' && !hold.retimed) {
        // The late join becomes part of the plan: the planner compresses the moves into what is left, logs it, and
        // the transition can be edited again. A record that never got on a deck has nothing to blend out of.
        hold.retimed = true
        const blendUntil = this.tracks.get(from.id)?.scheduled ? mixOutEndMasterBeat(from) : Number.NEGATIVE_INFINITY
        const retimed = this.planner?.delayTransition(transition.id, hold.joinBeat, blendUntil, now)
        if (retimed?.ok) {
          // The planner's new state carries the re-timed transition; it is applied on the next pass.
          this.reconcileAgain = true
          continue
        }
        this.note('warning', `The transition into ${title} could not be re-timed for its late start${retimed ? `: ${retimed.reason}` : '.'}`)
      }
      const previous = this.applied.get(transition.id)
      if (previous && previous.source === transition && previous.phase === phase && previous.fromPlayId === from.id) continue

      // While waiting the outgoing deck has no transition at all; otherwise it plays what the plan says (re-timed or not).
      let effective: Transition | null = hold?.phase === 'waiting' ? null : transition
      if (from.id !== transition.fromPlayId && previous?.fromPlayId !== from.id) {
        // The planned outgoing record never sounded and its slot has passed: the mix goes on from the one that still plays.
        this.note('warning', `${this.titleOf(plays[index].recordId)} never made it onto a deck and is skipped: ${this.titleOf(from.recordId)} is mixed straight into ${title}.`)
        this.holdsDirty = true
        for (let skipped = fromIndex + 1; skipped <= index; skipped++) {
          const track = this.tracks.get(plays[skipped].id)
          if (!track || track.ended) continue
          track.ended = true
          track.done.resolve(false)
          this.decksDirty = true
          this.engine.releaseDeck(plays[skipped].id)
        }
      }
      if (effective && from.id !== transition.fromPlayId) effective = { ...effective, fromPlayId: from.id }
      if (effective) this.engine.applyTransition(effective)
      else this.engine.clearOutgoingTransition(from.id)
      this.applied.set(transition.id, { source: transition, phase, fromPlayId: from.id, effective })
      this.sessionDirty = true
    }

    for (const [transitionId, entry] of [...this.applied]) {
      if (live.has(transitionId)) continue
      this.applied.delete(transitionId)
      this.sessionDirty = true
      // Withdrawn from the plan with nothing in its place: the outgoing record goes back to full level.
      const stillPlanned = transitions.some((transition) => transition.id === transitionId)
      const replaced = [...this.applied.values()].some((other) => other.fromPlayId === entry.fromPlayId)
      if (!stillPlanned && !replaced && indexOf.has(entry.fromPlayId)) this.engine.clearOutgoingTransition(entry.fromPlayId)
    }
    // A hold is history as long as its transition is on the timeline: it says which records never sounded.
    for (const transitionId of [...this.holds.keys()]) {
      if (transitions.some((transition) => transition.id === transitionId)) continue
      this.holds.delete(transitionId)
      this.holdsDirty = true
    }
  }

  private isSounding(playId: PlayId): boolean {
    const track = this.tracks.get(playId)
    return track !== undefined && track.scheduled && !track.ended
  }

  /**
   * Index of the play that the mix really comes from when `transitions[index]`
   * takes place. Normally `index` itself. But a play that never got on a deck
   * while the one before it was kept playing for it, and that can no longer
   * make it (it failed, or its own mix-out is about to start), is passed over.
   */
  private soundingSourceIndex(state: SessionState, index: number, now: number): number {
    let source = index
    while (source > 0) {
      const track = this.tracks.get(state.plays[source].id)
      if (track?.scheduled) break
      if (this.holds.get(state.transitions[source - 1].id)?.phase !== 'waiting') break
      const deadline = state.transitions[source].startMasterBeat - HOLD_MARGIN_BEATS
      const gaveUp = !track || track.failed !== undefined || track.ended || now >= deadline
      if (!gaveUp) break
      source -= 1
    }
    return source
  }

  /** Which transition takes each play out, as the engine has it. A withheld one gives way to one that is being played. */
  private outgoingByPlay(): Map<PlayId, AppliedTransition> {
    const outgoing = new Map<PlayId, AppliedTransition>()
    for (const entry of this.applied.values()) {
      const existing = outgoing.get(entry.fromPlayId)
      if (!existing || existing.effective === null) outgoing.set(entry.fromPlayId, entry)
    }
    return outgoing
  }

  private refusalForHeld(transitionId: TransitionId): CommandResult | undefined {
    const hold = this.holds.get(transitionId)
    // Once the record has joined, the re-timed transition is an ordinary part of the plan again.
    if (hold?.phase !== 'waiting') return undefined
    return refuse('This transition is on hold because its record is not ready yet; its moves will be fitted into the time left when it joins.')
  }

  // --- internals: the view ------------------------------------------------------------------

  /** Fixes the session as it stands into `effectiveSession`, for the view to keep showing once the planner is gone. */
  private keepSession(): void {
    this.sessionDirty = true
    this.buildSession()
  }

  private buildSession(): SessionState {
    const planner = this.planner
    if (!planner || !this.sessionDirty) return this.effectiveSession
    this.sessionDirty = false
    const state = planner.getState()
    let plays = state.plays
    // The planner ends a play where its own transition ends. While that transition is withheld, or when the record
    // is taken out by a later transition because its successor never sounded, the deck really plays to somewhere else.
    for (const [playId, entry] of this.outgoingByPlay()) {
      const index = plays.findIndex((play) => play.id === playId)
      if (index < 0) continue
      const end = effectiveEnd(plays[index], entry)
      if (end === plays[index].endRecordBeat) continue
      if (plays === state.plays) plays = [...plays]
      plays[index] = { ...plays[index], endRecordBeat: end }
    }
    this.effectiveSession = plays === state.plays ? state : { ...state, plays }
    return this.effectiveSession
  }

  private buildDecks(): Record<PlayId, DeckView> {
    if (!this.decksDirty) return this.view.decks
    this.decksDirty = false
    const decks: Record<PlayId, DeckView> = {}
    for (const [playId, track] of this.tracks) {
      const status: DeckStatus = track.failed ? 'failed' : track.ended ? 'ended' : track.scheduled ? 'scheduled' : track.prepared ? 'ready' : 'preparing'
      const lateBeats = track.late && track.scheduled ? Math.max(0, track.scheduledAtBeat - playStartMasterBeat(track.play)) : 0
      decks[playId] = {
        playId,
        recordId: track.record.id,
        status,
        progress: status === 'preparing' ? track.progress : 1,
        ...(track.failed ? { error: track.failed } : {}),
        late: track.late && lateBeats > 0,
        lateBeats,
        controls: track.controls,
      }
    }
    return decks
  }

  private buildHolds(): Record<TransitionId, HoldView> {
    if (!this.holdsDirty) return this.view.holds
    this.holdsDirty = false
    const state = this.planner?.getState()
    const currentIndex = state ? state.plays.findIndex((play) => play.id === state.currentPlayId) : -1
    const holds: Record<TransitionId, HoldView> = {}
    for (const [transitionId, hold] of this.holds) {
      // Inside the margin ahead of the transition's start the record may still make it; nothing is reported yet.
      if (!hold.announced) continue
      // Still waiting for a record that was taken out, or whose turn is over: it was skipped.
      const index = state ? state.transitions.findIndex((transition) => transition.id === transitionId) : -1
      const to = index >= 0 ? state?.plays[index + 1] : undefined
      const track = to ? this.tracks.get(to.id) : undefined
      const skipped = hold.phase === 'waiting' && (!track || track.ended || index + 1 < currentIndex)
      holds[transitionId] = {
        transitionId,
        phase: skipped ? 'skipped' : hold.phase,
        sinceBeat: hold.sinceBeat,
        ...(hold.phase === 'delayed' ? { joinBeat: hold.joinBeat } : {}),
      }
    }
    return holds
  }

  private buildAlert(state: SessionState, now: number): SessionAlert | null {
    const planner = this.planner
    if (!planner || !this.active) return null
    const current = planner.getCurrentPlay()
    const upcoming = planner.getUpcomingPlay()
    const upcomingTrack = upcoming ? this.tracks.get(upcoming.id) : undefined

    // The deck everything is waiting for, if a transition is being withheld for one that can still make it.
    let waitingFor: DeckTrack | undefined
    const currentIndex = state.plays.findIndex((play) => play.id === state.currentPlayId)
    for (const [transitionId, hold] of this.holds) {
      if (hold.phase !== 'waiting' || !hold.announced) continue
      const index = state.transitions.findIndex((transition) => transition.id === transitionId)
      const to = index >= 0 && index + 1 >= currentIndex ? state.plays[index + 1] : undefined
      const track = to ? this.tracks.get(to.id) : undefined
      if (track && !track.ended) waitingFor = track
    }
    // Of the records that have started, the one that falls silent last.
    let lastEnd = Number.NEGATIVE_INFINITY
    let lastTitle = ''
    for (const track of this.tracks.values()) {
      if (!track.scheduled || track.ended || playStartMasterBeat(track.play) > now) continue
      const end = masterBeatOf(track.play, track.pushedEnd ?? track.play.endRecordBeat)
      if (end > lastEnd) {
        lastEnd = end
        lastTitle = `"${track.record.title}"`
      }
    }
    const beatsLeft = lastEnd - now

    if (waitingFor && !waitingFor.scheduled) {
      const title = `"${waitingFor.record.title}"`
      const why = waitingFor.failed ? `could not be prepared (${waitingFor.failed})` : `is still being prepared (${Math.round(waitingFor.progress * 100)}%)`
      if (!(beatsLeft > 0)) {
        return { severity: 'error', code: 'silence', message: `Nothing is playing: ${title} ${why}.${waitingFor.failed ? ' The mix resumes with the record after it.' : ' It joins in phase as soon as it is ready.'}` }
      }
      if (beatsLeft <= RUNNING_OUT_BEATS) {
        return { severity: 'error', code: 'running-out', message: `${lastTitle} runs out of audio in ${Math.ceil(beatsLeft)} beats and ${title} ${why}.` }
      }
      return { severity: 'warning', code: 'deck-late', message: `${title} was not ready for its transition and ${why}. ${lastTitle} keeps playing until it is.` }
    }
    if (upcomingTrack?.failed && upcoming) {
      return { severity: 'error', code: 'prepare-failed', message: `"${upcomingTrack.record.title}" could not be prepared (${upcomingTrack.failed}) and no other record could take its place.` }
    }
    if (!upcoming && current) {
      // The deck holds the record only up to its late runway past the mix-out (#16), so that is where it runs out.
      const left = playableEndMasterBeat(current) - now
      if (left <= RUNNING_OUT_BEATS * 2) {
        return {
          severity: 'error',
          code: 'no-next',
          message: left > 0 ? `No next record could be selected and ${this.titleOf(current.recordId)} runs out of audio in ${Math.ceil(left)} beats.` : 'Nothing is playing: no next record could be selected. Prepare more records or switch playlist.',
        }
      }
    }
    if (!(beatsLeft > 0) && now > 0) {
      return { severity: 'error', code: 'silence', message: 'Nothing is playing right now: no record that is on a deck has audio at this point.' }
    }
    return null
  }

  /** Rebuilds the view from what changed and tells the listeners, if anything did. */
  private publish(): void {
    const previous = this.view
    const session = this.buildSession()
    const now = this.getClockMasterBeat()
    const live = this.active ? this.planner : null
    const running = live !== null

    const current = live?.getCurrentPlay()
    const upcoming = live?.getUpcomingPlay()
    let outgoingPlayId: PlayId | null = null
    if (current) {
      const index = session.plays.findIndex((play) => play.id === current.id)
      const before = index > 0 ? session.plays[index - 1] : undefined
      const track = before ? this.tracks.get(before.id) : undefined
      if (before && track?.scheduled && !track.ended && now < masterBeatOf(before, before.endRecordBeat)) outgoingPlayId = before.id
    }

    const lock = live ? coarseLock(lockInfoOf(upcoming, live.getUpcomingTransition(), this.settings.lockLeadBeats, now, this.sessionBpm, this.loadLeadBeats())) : null
    const alert = running ? this.buildAlert(session, now) : null
    const pendingTargetBpm = (this.status === 'playing' || this.status === 'preparing') && this.settings.targetBpm !== this.sessionBpm ? this.settings.targetBpm : null

    const next: SessionView = {
      status: this.status,
      statusDetail: this.statusDetail,
      session,
      playlistId: live?.getState().playlistId ?? this.playlistId,
      targetBpm: this.sessionBpm,
      pendingTargetBpm,
      tempoNote:
        pendingTargetBpm === null
          ? null
          : `This session stays at ${this.sessionBpm} BPM. The new target tempo of ${pendingTargetBpm} BPM applies from the next session start.`,
      beat: running ? Math.floor(now) : previous.beat,
      currentPlayId: current?.id ?? null,
      upcomingPlayId: upcoming?.id ?? null,
      outgoingPlayId,
      lock: sameShallow(previous.lock, lock) ? previous.lock : lock,
      decks: this.buildDecks(),
      holds: this.buildHolds(),
      alert: sameShallow(previous.alert, alert) ? previous.alert : alert,
      lastError: this.lastError,
      startProgress: this.startProgress(),
      primed: this.primeView(),
    }
    if (this.status === 'preparing' || this.status === 'idle') next.beat = 0
    if (sameShallow(previous, next)) return
    this.view = next
    for (const listener of [...this.listeners]) listener(next)
  }

  private startProgress(): number {
    if (this.status === 'playing') return 1
    if (this.status !== 'preparing') return 0
    const first = this.planner?.getCurrentPlay()
    const track = first ? this.tracks.get(first.id) : undefined
    if (!track) return 0
    return track.prepared ? 1 : track.progress
  }
}

/**
 * Record beat on which a play falls silent, given the transition the engine takes it out with (if any). A withheld
 * transition leaves the record playing to the end of what its deck holds: the late runway past its mix-out (#16).
 */
function effectiveEnd(play: Play, outgoing: AppliedTransition | undefined): number {
  if (!outgoing) return play.endRecordBeat
  if (outgoing.effective === null) return playableEndRecordBeat(play)
  return Math.min(playableEndRecordBeat(play), recordBeatOf(play, outgoing.effective.endMasterBeat))
}

/** Identity of the audio a preparation failure was seen on; a new file or a new analysis is worth another try. */
function audioTag(record: SelectorRecord): string {
  return `${record.audio?.importedAt ?? ''}|${record.analysisKey ?? ''}`
}

function sameShallow<T extends object>(a: T | null, b: T | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a) as (keyof T)[]
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => a[key] === b[key])
}

const capitalise = (text: string): string => (text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text)
const percent = (value: number): string => `${Math.round(value * 100)}%`

function formatLoop(beats: number): string {
  if (beats >= 1) return `${beats} beat${beats === 1 ? '' : 's'}`
  return `1/${Math.round(1 / beats)} beat`
}
