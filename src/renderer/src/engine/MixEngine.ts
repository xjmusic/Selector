/**
 * MixEngine — the sound of a session. It executes the plan made by core's
 * SessionPlanner: decks are prepared (stretched to the session tempo), pinned
 * to one master clock, and their band gains follow the planned transitions.
 * Everything a human does on top (EQ, kills, filter, echo, fader, pitch,
 * brake, scratch, loop roll) leaves that schedule untouched, so the automatic
 * mix is still exactly in place when they let go (README 10).
 *
 * Decks are addressed by play id. The usual life of a play:
 *
 *   prepareDeck → scheduleDeck → applyTransition (in) → … → applyTransition (out)
 *   → setPlayEnd → (ends by itself) or releaseDeck
 */
import { cloneDeckSource, deckSourceArrays } from '@dsp/deckSource'
import { discardBuffers } from '../audio/discard'
import { sparesToDrop, sparesToEvict } from './preparedCache'
import { masterBeatOf, recordBeatOf } from '@core/timeline'
import { BANDS } from '@shared/types'
import type { Band, Play, PlayId, RecordAnalysis, SelectorRecord, Transition } from '@shared/types'
import { decodesOnPlatform, loadRecordAudio, loadRecordWindow, noteStreamRefusal, recordDecodeKey, setDecodeSampleRate, type DecodeWindow, type LoadedAudio, type SecondsWindow } from '../audio/decode'
import { decoderFactsOf, getDecoderClient, isDecoderUnavailable, type DecoderClient } from '../audio/decoderClient'
import { getDeckDspClient, isDspCancelled, type DspClient } from '../audio/dspClient'
import { contextOptionsFor, factsOf, moveContextTo, sinkIdOf, type OutputFacts } from '../audio/outputDevices'
import { clockAdvances, createClock, simulatedTime, type ClockFallback, type MixClock, type TimeSource } from './clock'
import { DeckChannel, loadDeckWorklet } from './deckChannel'
import { DECK_FADE_SEC, LOOP_ROLL_BEATS, MAX_PITCH_RATE, MIN_PITCH_RATE, type DeckEffect } from './deckCore'
import type { DeckReport } from './deckProtocol'
import {
  EQ_MAX,
  buildMasterBus,
  echoTailSec,
  filterFrequencies,
  glide,
  measureLimiterMakeup,
  readMeter,
  userGainFor,
  type MasterBus,
} from './graph'
import { engineMemoryTotals, type EngineMemorySnapshot, type PreparationMemory } from './memorySnapshot'
import {
  AudioMemoryLedger,
  deckSourceEstimateBytes,
  planningBytes,
  estimatePreparationBytes,
  megabytesText,
  secondsText,
  waitedForText,
  type Admission,
  type LedgerKind,
  type PreparationEstimate,
} from './memoryBudget'
import { atDeckRate, cutForStretch, decodeWindowFor, finishPreparedDeck, playSpanSeconds, prepareKey, windowForConversion, type CutForStretch, type PreparedDeck } from './prepare'

export type { EngineMemorySnapshot, PreparationMemory } from './memorySnapshot'

/** Shortest time between `start()` and master beat 0: room to get the first deck's start message to the audio thread. */
export const MIN_START_LEAD_SEC = 0.15
/** Automation changes take effect this far ahead of "now", so the audio thread has not rendered past them yet. */
const AUTOMATION_LEAD_SEC = 0.012
const STOP_FADE_SEC = 0.06
/**
 * A preparation whose play starts within this many beats of now does not wait for a blend to end or for memory
 * (it still waits its turn for the one heavy-audio slot). 64 beats is 30 s at 126 BPM: twice the lock-in lead
 * (`Settings.lockLeadBeats`, 32), and some ten times the longest preparation step 1 measured (3.9 s).
 */
export const URGENT_LEAD_BEATS = 64
/**
 * A platform decode does not start this close before a transition either: 8 beats is 3.8 s at 126 BPM, the longest
 * preparation step 1 measured (3.9 s) give or take, so a decode begun just before a blend does not run into it.
 */
export const BLEND_LEAD_BEATS = 8
/**
 * A released deck's audio stays in the ledger until the worklet hands it back. A context that is suspended (no
 * output, SELECTOR_SMOKE_NO_AUDIO=1) or closed never answers; after this long the entry is let go so the ledger
 * does not wait for audio that will never be returned to it.
 */
const RETURN_TIMEOUT_MS = 3000
/** How often the running clock is checked for an output that has stopped pulling audio. */
const WATCHDOG_INTERVAL_MS = 250
/** A clock that has stood still this long while a session plays has lost its output device. */
const WATCHDOG_STALL_MS = 600
/** Level of the repeats during an echo out, whatever the echo knob says. */
const ECHO_OUT_LEVEL = 0.9

export type DeckControl = 'eq' | 'kill' | 'filter' | 'echo' | 'echoOut' | 'fader' | 'pitch' | 'brake' | 'scratch' | 'loopRoll'

export type MixEngineEvent =
  /** A human moved a control. `value` is the new setting (null = released). */
  | { type: 'control'; playId: PlayId; control: DeckControl; band?: Band; value: number | boolean | null; masterBeat: number }
  | { type: 'prepare-progress'; playId: PlayId; fraction: number }
  | { type: 'deck-ready'; playId: PlayId }
  /** `late`: the play's start was already behind the playhead, so it joined part-way through, in phase. */
  | { type: 'deck-scheduled'; playId: PlayId; late: boolean }
  /** The deck reached the end of its play and fell silent. */
  | { type: 'deck-ended'; playId: PlayId }
  | { type: 'deck-released'; playId: PlayId }
  | { type: 'started'; targetBpm: number }
  | { type: 'stopped' }
  | { type: 'error'; playId?: PlayId; message: string }
  /** Something the session log should carry that is nobody's fault and needs no action (the output device changed, say). */
  | { type: 'notice'; message: string }

export type DeckStatus = 'preparing' | 'ready' | 'scheduled' | 'ended' | 'failed'

export interface DeckUserState {
  /** EQ knob per band, 0..EQ_MAX, 1 = unity. */
  eq: Record<Band, number>
  kill: Record<Band, boolean>
  /** -1..1: low-pass sweep to the left, high-pass sweep to the right, 0 = bypass. */
  filter: number
  /** Echo level, 0..1. */
  echo: number
  echoOut: boolean
  /** 0..1 */
  fader: number
  /** Momentary rate while held, else null. */
  pitch: number | null
  brake: boolean
  scratching: boolean
  /** Loop length in beats while held, else null. */
  loopRoll: number | null
}

export interface DeckState {
  playId: PlayId
  recordId: string
  status: DeckStatus
  /** 0..1 while preparing. */
  prepareProgress: number
  error?: string
  /** Record beat the untouched record is at right now (from the clock; exact). */
  nominalRecordBeat: number
  /** Record beat the read head is at; differs from nominal while an effect is held. */
  positionRecordBeat: number
  /** Whether the deck is inside its scheduled start..end window. */
  audible: boolean
  effect: DeckEffect
  /** Read-head speed relative to normal; negative while scratching backwards. */
  rate: number
  user: DeckUserState
  /** What the transition plan has each band at right now, 0..1. */
  autoGain: Record<Band, number>
  /** RMS level per band after both gains, linear; zeros unless requested with `meters`. */
  meters: Record<Band, number>
}

export interface PrepareOptions {
  onProgress?: (fraction: number) => void
  /** Tempo to prepare for. Defaults to the running session's; required when preparing before `start`. */
  targetBpm?: number
}

export interface MixEngineOptions {
  /** Where decoded audio comes from; defaults to the library (custom protocol). */
  /** `window`: the part of the record the deck can play; a loader may decode only that (the streaming decoder does). */
  loadAudio?: (record: SelectorRecord, window?: DecodeWindow, signal?: AbortSignal) => Promise<LoadedAudio>
  /**
   * The decode helper (issue #16, step 4b) that prepares decks in a process of its own: decode, cut and stretch, with
   * only the stretched deck coming back. Defaults to the app's when `loadAudio` is the default too; null (or a custom
   * `loadAudio` without one) prepares here. When no helper can be started the deck is prepared here, logged.
   */
  decoder?: DecoderClient | null
  /**
   * Where a window of a WAV or AIFF record comes from (issue #16, step 4): only the seconds a play can be heard in,
   * decoded on their own. Defaults to the library (ranged reads in the deck worker) when `loadAudio` is the default
   * too; null, or a custom `loadAudio` without one, decodes whole records only. A failure falls back to `loadAudio`.
   * Used when a deck is prepared here; the decode helper reads the same window itself (src/renderer/decoder/job.ts).
   */
  loadWindow?: ((record: SelectorRecord, window: SecondsWindow, signal: AbortSignal) => Promise<LoadedAudio>) | null
  dsp?: DspClient
  /** Initial master gain, linear. */
  masterGain?: number
  contextOptions?: AudioContextOptions
  /** The output device to open the context on ('' = system default); read when the context is created. */
  outputSinkId?: () => string
  /**
   * What to do when the context's clock does not advance (no output device);
   * read at every `start`. Defaults to 'none': only the automated smoke test
   * runs on a simulated clock.
   */
  clockFallback?: () => ClockFallback
  /**
   * The audio-memory ledger this engine reserves in and is admitted by. The app's engine shares the renderer's one
   * (`sharedAudioMemory`) with Prepare's audition and the analysis; by default an engine has a ledger of its own.
   */
  memory?: AudioMemoryLedger
  /**
   * Smoke runs only: the ledger must never go over its limit. The first time it does, `budgetViolation` says what
   * it held, and the smoke run fails on it (src/renderer/src/engine/smokeChecks.ts, 'memory-budget').
   */
  assertBudget?: () => boolean
  /** Tests only: how close to its start a play must be to skip waiting for a blend or memory (`URGENT_LEAD_BEATS`). */
  urgentLeadBeats?: number
}

/** A context without a device may never answer `resume()`; the smoke test does not wait for it longer than this. */
const RESUME_TIMEOUT_MS = 1500
/** How often the simulated clock looks for decks that have run out: the rate at which a worklet reports its state. */
const SIMULATED_TICK_MS = 33

/** Share of a deck's preparation spent reading and decoding its file (measured: decode ≈ 0.5–1 s, stretch ≈ 0.3–0.7 s for seven minutes). */
const LOAD_SHARE = 0.5

/** One stretch in flight, possibly awaited by several plays. */
interface PrepareJob {
  promise: Promise<PreparedDeck>
  abort: AbortController
  users: number
  progress: Set<(fraction: number) => void>
  /** What the job holds, for `memorySnapshot`; a few assignments per preparation, read only when asked. */
  memory: PreparationMemory
}

let ledgerPrefixes = 0

interface DeckSlot {
  play: Play
  record: SelectorRecord
  analysis: RecordAnalysis | null
  key: string
  status: DeckStatus
  progress: number
  error?: string
  abort: AbortController
  ready: Promise<void>
  prepared?: PreparedDeck
  channel?: DeckChannel
  user: DeckUserState
  listeners: Set<(fraction: number) => void>
  releaseTimer?: ReturnType<typeof setTimeout>
  usedEcho: boolean
}

const defaultUser = (): DeckUserState => ({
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

/** Longest wait for a frame before going on without one: a hidden window paints nothing and gets no frames. */
const PAINT_WAIT_MS = 60

/**
 * Resolves once the browser has had the chance to paint what is pending: two
 * animation frames (the first runs before the paint, the second after it), or
 * `PAINT_WAIT_MS` where frames do not come.
 */
function afterNextPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, PAINT_WAIT_MS)
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(finish))
  })
}

const clamp = (value: number, lo: number, hi: number): number => (value < lo ? lo : value > hi ? hi : value)
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const ZERO_BANDS: Record<Band, number> = { low: 0, mid: 0, high: 0 }

export class MixEngine {
  private context: AudioContext | null = null
  private master: MasterBus | null = null
  private initPromise: Promise<void> | null = null
  private clock: MixClock | null = null
  private masterGain: number
  private readonly loadAudio: (record: SelectorRecord, window?: DecodeWindow, signal?: AbortSignal) => Promise<LoadedAudio>
  private readonly decoder: DecoderClient | null
  private readonly loadWindow: ((record: SelectorRecord, window: SecondsWindow, signal: AbortSignal) => Promise<LoadedAudio>) | null
  private readonly dsp: DspClient
  private readonly contextOptions: AudioContextOptions

  private readonly slots = new Map<PlayId, DeckSlot>()
  /** Prepared audio not yet handed to a deck, most recently used last. */
  private readonly prepared = new Map<string, PreparedDeck>()
  private readonly preparing = new Map<string, PrepareJob>()
  /** Settles when the preparation that is running (if any) is over; see `obtainPrepared`. */
  private preparingTurn: Promise<void> = Promise.resolve()
  private readonly incomingByPlay = new Map<PlayId, Transition>()
  private readonly outgoingByPlay = new Map<PlayId, Transition>()
  /** Plays whose deck must come on silent because their transition is being withheld (see `holdDeckSilent`). */
  private readonly silentUntilTransition = new Set<PlayId>()
  private readonly listeners = new Set<(event: MixEngineEvent) => void>()
  private stopTimer: ReturnType<typeof setTimeout> | undefined
  private readonly clockFallback: () => ClockFallback
  /** A screen wants the output open although nothing plays (see `wake`). */
  private keepAwake = false
  /** Set while the session runs on the stand-in clock because the context's own does not advance. */
  private simulated: TimeSource | null = null
  private simulatedTimer: ReturnType<typeof setInterval> | undefined
  private readonly outputSinkId: () => string
  private watchdogTimer: ReturnType<typeof setInterval> | undefined
  /** Chained so two device switches in quick succession are applied in the order they were asked for. */
  private sinkChange: Promise<void> = Promise.resolve()
  /** Released decks whose worklet has not handed their audio back yet (it holds it until then); see `memorySnapshot`. */
  private readonly draining = new Set<DeckChannel>()
  /** The audio-memory ledger: every deck, prepared record and preparation of this engine is an entry in it. */
  readonly memory: AudioMemoryLedger
  /** Prefix of this engine's ledger entries (the shared ledger also holds Prepare's and the analysis'). */
  private readonly ledgerPrefix = `engine${++ledgerPrefixes}:`
  private ledgerSeq = 0
  /** Ledger id of each deck's audio, from `scheduleDeck` until the worklet hands it back. */
  private readonly deckEntries = new Map<DeckChannel, string>()
  /** Titles of the prepared records, for the log line that says one was let go. */
  private readonly preparedTitles = new Map<string, string>()
  /** See `budgetViolation`. */
  private violation: string | null = null
  private readonly urgentLeadBeats: number

  constructor(options: MixEngineOptions = {}) {
    this.clockFallback = options.clockFallback ?? (() => 'none')
    this.loadAudio =
      options.loadAudio ??
      ((record, window, signal) =>
        loadRecordAudio(record.id, record.audio?.importedAt, record.title, { priority: 'deck', ...decoderFactsOf(record.audio), ...(window ? { window } : {}), ...(signal ? { signal } : {}) }))
    // A custom source of audio (the tests, the smoke checks' synthesized records) is used as given, here.
    this.decoder = options.decoder !== undefined ? options.decoder : options.loadAudio ? null : getDecoderClient()
    // A custom source of whole records (the tests, the smoke checks' synthesized audio) is not second-guessed by
    // windows read from the library.
    this.loadWindow =
      options.loadWindow !== undefined
        ? options.loadWindow
        : options.loadAudio
          ? null
          : (record, window, signal) => loadRecordWindow(record.id, window, record.audio?.importedAt, { signal })
    // A worker of their own: a deck that waits behind a two-second background analysis is a late deck.
    this.dsp = options.dsp ?? getDeckDspClient()
    this.outputSinkId = options.outputSinkId ?? (() => '')
    this.masterGain = clamp(options.masterGain ?? 0.9, 0, 1)
    this.contextOptions = options.contextOptions ?? { latencyHint: 'interactive' }
    this.memory = options.memory ?? new AudioMemoryLedger()
    this.urgentLeadBeats = options.urgentLeadBeats ?? URGENT_LEAD_BEATS
    // Spares are only kept while there is room: they are the first thing let go for a preparation.
    this.memory.addRoomMaker((shortfall) => this.evictSpares(shortfall))
    // A platform decode waits for the blend to end (see memoryBudget.ts); the engine is who knows there is one.
    this.memory.addBlendSource(() => this.blending())
    // Every wait, eviction and over-budget admission goes to the session log, in the engine's voice.
    this.memory.onLog((message) => this.emit({ type: 'notice', message }))
    const assertBudget = options.assertBudget
    if (assertBudget) {
      this.memory.onOverBudget((snapshot, cause) => {
        // Allowed over by policy (an analysis with no set playing; memoryBudget.ts OverBudgetCause): not a violation.
        if (cause.allowed || !assertBudget() || this.violation !== null) return
        const held = snapshot.entries.map((entry) => `${entry.kind} ${entry.title ? `"${entry.title}" ` : ''}${megabytesText(entry.bytes)}`).join(', ')
        this.violation = `the audio-memory ledger went over its limit: ${megabytesText(snapshot.usedBytes)} of ${megabytesText(snapshot.limitBytes)} (${snapshot.tier} tier), holding ${held}`
        console.error(`[engine] BUDGET ASSERTION: ${this.violation}`)
      })
    }
  }

  /** Smoke runs only (`assertBudget`): why the ledger went over its limit, the first time it did; null while it has not. */
  get budgetViolation(): string | null {
    return this.violation
  }

  // --- lifecycle ----------------------------------------------------------------

  /**
   * Creates the AudioContext, loads the deck worklet and builds the master
   * bus. Called by `prepareDeck` and `start`; safe to call any number of times.
   */
  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        // Opening the audio device blocks this thread for a moment (measured: about 240 ms on Windows). The call
        // that got us here usually comes straight from a click, so let the screen show that the click was taken
        // before the block: nothing audible is running yet, and a frozen button is what reads as a hitch.
        await afterNextPaint()
        const sinkId = this.outputSinkId()
        let context: AudioContext
        try {
          context = new AudioContext(contextOptionsFor(sinkId, this.contextOptions))
        } catch (error) {
          // The chosen device went away between being listed and being opened; the default always exists.
          if (!sinkId) throw error
          context = new AudioContext(this.contextOptions)
          this.emit({ type: 'error', message: 'The chosen audio output could not be opened; using the system default.' })
        }
        this.context = context
        // Decode at the device rate so decks play the stretched audio sample for sample.
        setDecodeSampleRate(context.sampleRate)
        const [makeup] = await Promise.all([measureLimiterMakeup(context.sampleRate), loadDeckWorklet(context)])
        this.master = buildMasterBus(context, { gain: this.masterGain, limiterMakeup: makeup, meter: true })
      })().catch((error: unknown) => {
        this.initPromise = null
        const context = this.context
        this.context = null
        void context?.close().catch(() => undefined)
        throw new Error(`The audio engine could not start: ${messageOf(error)}`)
      })
    }
    return this.initPromise
  }

  get isRunning(): boolean {
    return this.clock !== null
  }

  get targetBpm(): number | null {
    return this.clock?.targetBpm ?? null
  }

  /** Sample rate of the output, once the context exists. */
  get sampleRate(): number | null {
    return this.context?.sampleRate ?? null
  }

  /** True once the audio output is open and the deck worklet loaded: a `start` no longer pays for either. */
  get isWarm(): boolean {
    return this.master !== null
  }

  /** What the open output reports (sample rate, latency) and which sink it is on; null before `init`. */
  getOutputFacts(): (OutputFacts & { sinkId: string }) | null {
    const context = this.context
    return context ? { ...factsOf(context), sinkId: sinkIdOf(context) } : null
  }

  /**
   * Routes the output to another device ('' = system default), also while a
   * session plays: the switch takes some tens of milliseconds and is heard as
   * a short interruption, nothing more. The context keeps its sample rate
   * whatever the device runs at (Chromium converts at the output), so prepared
   * decks, the clock and the limiter make-up all stay valid. A device that
   * cannot be opened leaves the output on the system default and is reported
   * as an 'error' event. Before `init` there is nothing to move: the context
   * opens on whatever `outputSinkId` says at that moment.
   */
  setOutputDevice(sinkId: string, label = ''): Promise<void> {
    const change = this.sinkChange.then(async () => {
      const context = this.context
      if (!context || sinkIdOf(context) === sinkId) return
      const ok = await moveContextTo(context, sinkId)
      if (this.context !== context) return
      if (!ok) {
        this.emit({ type: 'error', message: `The audio output ${label ? `"${label}" ` : ''}could not be opened (unplugged, or in exclusive use by another program); using the system default.` })
        return
      }
      // A switch blips the context through 'suspended'; a session that is playing must come out of it running.
      if (this.clock && !this.simulated && context.state !== 'running') await context.resume().catch(() => undefined)
      this.emit({ type: 'notice', message: `Audio output: ${label || 'system default'}.` })
    })
    this.sinkChange = change.catch(() => undefined)
    return change
  }

  /**
   * Lets the output device go idle when nothing is playing and nothing is
   * about to (the human left the Perform screen without starting). A later
   * `start` resumes it; the context, worklet and limiter stay loaded.
   */
  idle(): void {
    this.keepAwake = false
    const context = this.context
    if (!context || this.clock || this.stopTimer !== undefined) return
    if (context.state === 'running') void context.suspend().catch(() => undefined)
  }

  /**
   * Opens the output if it is not open yet and keeps it running although
   * nothing plays: a screen that is about to play (pre-flight) or that shows
   * what the device reports (Settings → Audio) is up. A context that was let
   * go idle reports no latency and costs a resume on Start. Undone by `idle`.
   */
  async wake(): Promise<void> {
    this.keepAwake = true
    await this.init()
    const context = this.context
    // Under SELECTOR_SMOKE_NO_AUDIO=1 the output must stay closed, as on a machine without one.
    if (!context || !this.keepAwake || this.clock || this.clockFallback() === 'force') return
    if (context.state === 'suspended') await context.resume().catch(() => undefined)
  }

  /**
   * Starts the master clock: master beat 0 falls `leadSec` (at least
   * MIN_START_LEAD_SEC) from now. Decks prepared beforehand must be scheduled
   * after this call. Resolves to the context time of master beat 0.
   */
  async start(targetBpm: number, leadSec: number = MIN_START_LEAD_SEC): Promise<number> {
    if (!(targetBpm > 0) || !Number.isFinite(targetBpm)) throw new Error(`Invalid target tempo: ${targetBpm} BPM.`)
    await this.init()
    const context = this.context as AudioContext
    const master = this.master as MasterBus
    if (this.stopTimer !== undefined) {
      clearTimeout(this.stopTimer)
      this.stopTimer = undefined
    }
    // A restart without a stop in between: what is on the decks belongs to the old session.
    for (const [playId, slot] of [...this.slots]) if (slot.channel) this.releaseDeck(playId)
    this.incomingByPlay.clear()
    this.outgoingByPlay.clear()
    this.endSimulation()
    const fallback = this.clockFallback()
    if (fallback === 'force') {
      // The context is left exactly as a machine without an output device has it: not running, its clock standing still.
      if (context.state === 'running') await context.suspend().catch(() => undefined)
      this.simulate(context, 'forced by SELECTOR_SMOKE_NO_AUDIO=1')
    } else if (fallback === 'simulate') {
      if (context.state !== 'running') {
        await Promise.race([context.resume().catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS))])
      }
      if (!(await clockAdvances(() => context.currentTime))) this.simulate(context, `the AudioContext clock does not advance (state "${context.state}"): no audio output device?`)
    } else if (context.state !== 'running') {
      await context.resume()
    }
    const now = this.now()
    master.gain.gain.cancelScheduledValues(now)
    master.gain.gain.setValueAtTime(this.masterGain, now)
    this.clock = createClock(targetBpm, now + Math.max(MIN_START_LEAD_SEC, leadSec))
    this.watchOutput()
    this.emit({ type: 'started', targetBpm })
    return this.clock.startTime
  }

  /** Fades the master out, releases every deck and stops the clock. Prepared audio is dropped. */
  stop(): void {
    const context = this.context
    const master = this.master
    if (!context || !master || !this.clock) {
      this.releaseAll()
      return
    }
    const now = this.now()
    this.endSimulation()
    this.unwatchOutput()
    master.gain.gain.cancelScheduledValues(now)
    master.gain.gain.setValueAtTime(master.gain.gain.value, now)
    master.gain.gain.linearRampToValueAtTime(0, now + STOP_FADE_SEC)
    // Decks fade themselves out in 5 ms, inside the master fade; nothing of this session survives into the next.
    this.releaseAll()
    this.clock = null
    this.incomingByPlay.clear()
    this.outgoingByPlay.clear()
    this.stopTimer = setTimeout(
      () => {
        this.stopTimer = undefined
        // Nothing is playing: let the device go idle until the next start, unless a screen that is about to play is up.
        if (!this.keepAwake) void context.suspend().catch(() => undefined)
      },
      (STOP_FADE_SEC + 0.03) * 1000,
    )
    this.emit({ type: 'stopped' })
  }

  /** Stops, closes the AudioContext and frees everything. The engine can be started again afterwards. */
  async dispose(): Promise<void> {
    if (this.stopTimer !== undefined) clearTimeout(this.stopTimer)
    this.stopTimer = undefined
    this.endSimulation()
    this.unwatchOutput()
    this.clock = null
    this.releaseAll()
    for (const key of [...this.prepared.keys()]) this.memory.release(this.preparedEntryId(key))
    this.prepared.clear()
    this.incomingByPlay.clear()
    this.outgoingByPlay.clear()
    this.master?.dispose()
    this.master = null
    const context = this.context
    this.context = null
    this.initPromise = null
    await context?.close().catch(() => undefined)
    // A closed context's worklet answers nothing more; whatever it held went with it.
    this.draining.clear()
    this.deckEntries.clear()
    this.memory.releaseAll(this.ledgerPrefix)
  }

  // --- clock --------------------------------------------------------------------

  /** 'simulated' while a session runs on the stand-in clock: nothing sounds, positions and planned gains still follow the plan. */
  get clockMode(): 'audio' | 'simulated' {
    return this.simulated ? 'simulated' : 'audio'
  }

  /** "Now" in the context's timebase: the context's own clock, or its stand-in when that one stands still. */
  private now(): number {
    return this.simulated ? this.simulated.now() : (this.context?.currentTime ?? 0)
  }

  /**
   * Switches this session to the stand-in clock. Said loudly, once per start:
   * a run that makes no sound must never be mistaken for one that does.
   */
  private simulate(context: AudioContext, reason: string): void {
    this.simulated = simulatedTime(context.currentTime)
    console.info(`[engine] SIMULATED CLOCK: ${reason}. Nothing is rendered and nothing will sound; the master clock follows the wall clock.`)
    // No worklet runs, so nobody reports a deck that has played to its end; the clock knows when that is.
    this.simulatedTimer = setInterval(() => this.endSimulatedDecks(), SIMULATED_TICK_MS)
  }

  private endSimulation(): void {
    if (this.simulatedTimer !== undefined) clearInterval(this.simulatedTimer)
    this.simulatedTimer = undefined
    this.simulated = null
  }

  private endSimulatedDecks(): void {
    const { clock } = this
    if (!clock || !this.simulated) return
    const beat = clock.masterBeatAt(this.now())
    for (const [playId, slot] of [...this.slots]) {
      if (slot.channel && slot.status === 'scheduled' && beat >= masterBeatOf(slot.play, slot.play.endRecordBeat)) this.onDeckReport(playId, slot, { type: 'ended', frame: 0 })
    }
  }

  /**
   * Watches the clock of a playing session. A device that is unplugged can
   * leave the context "running" with a clock that no longer moves: the mix
   * would stand still in silence with nothing on screen to say why. The first
   * time that is seen the output is moved to the system default and resumed;
   * if the clock still does not move, the session is told so.
   */
  private watchOutput(): void {
    this.unwatchOutput()
    const context = this.context
    if (!context || this.simulated) return
    let lastTime = context.currentTime
    let lastMoved = performance.now()
    let recovering = false
    let reported = false
    this.watchdogTimer = setInterval(() => {
      if (this.context !== context || !this.clock || this.simulated) return
      const time = context.currentTime
      const wall = performance.now()
      if (time !== lastTime) {
        lastTime = time
        lastMoved = wall
        reported = false
        return
      }
      if (wall - lastMoved < WATCHDOG_STALL_MS || recovering) return
      if (reported) return
      recovering = true
      const wasOn = sinkIdOf(context)
      void (async () => {
        if (wasOn !== '') await moveContextTo(context, '')
        await context.resume().catch(() => undefined)
        await new Promise((resolve) => setTimeout(resolve, WATCHDOG_STALL_MS))
        recovering = false
        if (this.context !== context || !this.clock) return
        if (context.currentTime !== time) {
          lastTime = context.currentTime
          lastMoved = performance.now()
          this.emit({ type: 'error', message: `The audio output stopped responding${wasOn !== '' ? '; the session moved to the system default' : ' and was restarted'}. Check the device and choose it again from the output menu.` })
        } else {
          reported = true
          this.emit({ type: 'error', message: 'The audio output has stopped and could not be restarted: nothing is sounding. Check that an output device is connected, then choose it from the output menu.' })
        }
      })()
    }, WATCHDOG_INTERVAL_MS)
  }

  private unwatchOutput(): void {
    if (this.watchdogTimer !== undefined) clearInterval(this.watchdogTimer)
    this.watchdogTimer = undefined
  }

  /** Master beat of the context's current time (what is being scheduled now); negative during the start lead, 0 when stopped. */
  nowMasterBeat(): number {
    if (!this.clock || !this.context) return 0
    return this.clock.masterBeatAt(this.now())
  }

  /**
   * Master beat leaving the loudspeakers right now: the scheduling clock
   * minus the output latency, interpolated between audio callbacks. Use this
   * one to draw the playhead.
   */
  audibleMasterBeat(): number {
    const { clock, context } = this
    if (!clock || !context) return 0
    // Nothing leaves any loudspeaker on the stand-in clock; the playhead is simply the clock.
    if (this.simulated) return clock.masterBeatAt(this.now())
    const stamp = context.getOutputTimestamp()
    if (!stamp.performanceTime || stamp.contextTime === undefined) return clock.masterBeatAt(context.currentTime)
    return clock.masterBeatAt(stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000)
  }

  /** Context time (seconds) of a master beat. Throws when the clock is not running. */
  contextTimeOf(masterBeat: number): number {
    if (!this.clock) throw new Error('The mix clock is not running.')
    return this.clock.contextTimeOf(masterBeat)
  }

  setMasterGain(value: number): void {
    this.masterGain = clamp(Number.isFinite(value) ? value : this.masterGain, 0, 1)
    if (this.master && this.context && this.clock) glide(this.master.gain.gain, this.masterGain, this.now())
  }

  /** RMS level of the master output after the limiter, linear. */
  getMasterLevel(): number {
    return this.master?.meter && this.clock ? readMeter(this.master.meter) : 0
  }

  // --- events -------------------------------------------------------------------

  /** Subscribes to engine events (every human control change among them). Returns the unsubscribe function. */
  subscribe(listener: (event: MixEngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: MixEngineEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch (error) {
        console.error('MixEngine listener failed', error)
      }
    }
  }

  // --- preparing ----------------------------------------------------------------

  /**
   * Decodes the record and stretches the part of it this play can be heard in
   * to the session tempo. Resolves when the deck is ready to be scheduled;
   * rejects if preparation fails or the deck is released meanwhile. Calling it
   * again for the same play returns the same work.
   */
  prepareDeck(play: Play, record: SelectorRecord, analysis: RecordAnalysis | null | undefined, options: PrepareOptions = {}): Promise<void> {
    const targetBpm = options.targetBpm ?? this.clock?.targetBpm
    if (targetBpm === undefined || !(targetBpm > 0)) {
      return Promise.reject(new Error('prepareDeck needs a target tempo: pass targetBpm or start the engine first.'))
    }
    const key = prepareKey(record, play, targetBpm)
    const existing = this.slots.get(play.id)
    if (existing && existing.key === key && existing.status !== 'failed') {
      existing.play = play
      if (options.onProgress) {
        if (existing.status === 'preparing') existing.listeners.add(options.onProgress)
        else options.onProgress(1)
      }
      return existing.ready
    }
    if (existing) this.releaseDeck(play.id)

    const slot: DeckSlot = {
      play,
      record,
      analysis: analysis ?? null,
      key,
      status: 'preparing',
      progress: 0,
      abort: new AbortController(),
      ready: Promise.resolve(),
      user: defaultUser(),
      listeners: new Set(options.onProgress ? [options.onProgress] : []),
      usedEcho: false,
    }
    this.slots.set(play.id, slot)
    const report = (fraction: number): void => {
      if (this.slots.get(play.id) !== slot) return
      slot.progress = fraction
      for (const listener of slot.listeners) listener(fraction)
      this.emit({ type: 'prepare-progress', playId: play.id, fraction })
    }

    slot.ready = this.obtainPrepared(key, record, play, targetBpm, slot.abort.signal, report).then(
      (prepared) => {
        if (this.slots.get(play.id) !== slot) throw new Error('The deck was released while it was being prepared.')
        slot.prepared = prepared
        slot.status = 'ready'
        report(1)
        slot.listeners.clear()
        this.emit({ type: 'deck-ready', playId: play.id })
      },
      (error: unknown) => {
        if (this.slots.get(play.id) === slot) {
          slot.status = 'failed'
          slot.error = messageOf(error)
          slot.listeners.clear()
          if (!isDspCancelled(error)) this.emit({ type: 'error', playId: play.id, message: `Could not prepare "${record.title}": ${slot.error}` })
        }
        throw error
      },
    )
    // Callers may fire and forget; the failure is also reported as an event and in getDeckState.
    slot.ready.catch(() => undefined)
    return slot.ready
  }

  /** Shares one stretch between plays that need the same audio, and remembers finished ones. */
  private obtainPrepared(
    key: string,
    record: SelectorRecord,
    play: Play,
    targetBpm: number,
    signal: AbortSignal,
    report: (fraction: number) => void,
  ): Promise<PreparedDeck> {
    const cached = this.prepared.get(key)
    if (cached) {
      // Re-insert so the map's order stays "least recently used first".
      this.prepared.delete(key)
      this.prepared.set(key, cached)
      return Promise.resolve(cached)
    }
    let job = this.preparing.get(key)
    if (!job) {
      const abort = new AbortController()
      const progress = new Set<(fraction: number) => void>()
      const memory: PreparationMemory = {
        recordId: record.id,
        title: record.title,
        format: record.audio?.format ?? 'unknown',
        stage: 'queued',
        fileBytes: 0,
        decodedBytes: 0,
      }
      // What this preparation holds, in the ledger from its admission to its end: first the estimate, then the
      // actual sizes as they become known. The stretched record that comes out of it is an entry of its own.
      const entryId = `${this.ledgerPrefix}preparing:${++this.ledgerSeq}`
      const build = async (): Promise<PreparedDeck> => {
        // In the decode helper when there is one: only the stretched deck ever reaches this renderer.
        const remote = await this.prepareInHelper(record, play, targetBpm, memory, abort.signal, (fraction) => {
          for (const listener of progress) listener(fraction)
        })
        if (remote) {
          if (abort.signal.aborted) {
            discardBuffers(deckSourceArrays(remote.source))
            throw new DOMException('Preparation was cancelled.', 'AbortError')
          }
          this.memory.release(entryId)
          this.remember(remote, record.title)
          return remote
        }
        // Prepared here after all (no helper could start): the reservation, made for a stretched deck alone, grows to
        // what this path holds at its peak (the decode and the stretch's input as well) before anything is decoded.
        if (memory.inHelper === false) this.memory.resize(entryId, this.estimatePreparation(record, play, targetBpm).peakBytes)
        // The decoded record (about 160 MB for seven minutes) is only needed as the stretcher's input. It is handed
        // to the worker itself, never copied here, and goes when that worker is replaced after the job.
        memory.stage = 'decoding'
        const decoded = await this.decodeForPreparation(record, play, memory, abort.signal)
        // At the deck's rate (the context's), converted once at Chromium's quality: see `atDeckRate`.
        const audio = atDeckRate(decoded, this.context?.sampleRate ?? decoded.sampleRate)
        if (audio !== decoded && decoded.owned) discardBuffers(decoded.channels)
        // The file's bytes are gone once decoded (they are handed to the decoder, which consumes them).
        memory.fileBytes = 0
        memory.decodedBytes = audio.channels.reduce((total, channel) => total + channel.byteLength, 0)
        let cut: CutForStretch
        try {
          // Audio decoded for this deck alone goes to the stretcher as it is; anything else is copied first.
          cut = cutForStretch(record, play, targetBpm, audio, { take: audio.owned === true })
        } catch (error) {
          if (audio.owned) discardBuffers(audio.channels)
          throw error
        }
        // Channels beyond the two a deck plays are not handed on; freed now rather than at the next collection.
        if (audio.owned) discardBuffers(audio.channels.slice(2))
        if (abort.signal.aborted) {
          discardBuffers(cut.channels)
          throw new DOMException('Preparation was cancelled.', 'AbortError')
        }
        // From the estimate to what the plan will really hold: the decoded record (or window), the planner's mono
        // mix and decimated copy (about half the span), then the Int16 source next to the span.
        const spanFrames = cut.frames
        // (Audio that is not owned stays with whoever loaded it; this preparation holds only its own copy.)
        const kept = cut.channels.reduce((total, channel) => total + channel.byteLength, 0)
        this.memory.resize(entryId, kept + Math.max(planningBytes(spanFrames), deckSourceEstimateBytes(spanFrames, cut.channels.length, cut.span.ratio)))
        for (const listener of progress) listener(LOAD_SHARE)
        memory.stage = 'stretching'
        const source = await this.dsp.deckSource(
          { channels: cut.channels, sampleRate: cut.sampleRate, ratio: cut.span.ratio, skipFrames: cut.skipFrames, frames: cut.frames, format: 'int16' },
          {
            signal: abort.signal,
            onProgress: (fraction) => {
              for (const listener of progress) listener(LOAD_SHARE + (1 - LOAD_SHARE) * fraction)
            },
          },
        )
        const prepared = finishPreparedDeck(record, play, targetBpm, cut, source)
        // Finished for nobody (every play that wanted it was rerolled away while the last message was in flight).
        if (abort.signal.aborted) {
          discardBuffers(deckSourceArrays(prepared.source))
          throw new DOMException('Preparation was cancelled.', 'AbortError')
        }
        // The reservation becomes the stretched record: one entry goes as the other comes, never both at once.
        this.memory.release(entryId)
        this.remember(prepared, record.title)
        return prepared
      }
      const promise = (async (): Promise<PreparedDeck> => {
        await this.init()
        // One record at a time, from reading its file to the end of its stretch. Each step holds two to three
        // times the size of the record for a moment; two records side by side (the first two of a session, or a
        // reroll on top of the record after it) doubled the peak for nothing, since the stretches queue anyway.
        const before = this.preparingTurn
        let finished: () => void = () => undefined
        this.preparingTurn = new Promise<void>((resolve) => {
          finished = resolve
        })
        await before
        let admission: Admission | null = null
        try {
          if (abort.signal.aborted) throw new DOMException('Preparation was cancelled.', 'AbortError')
          // Then the renderer's one heavy-audio slot (Prepare's audition and the analysis queue for it too), and
          // room in the budget: see memoryBudget.ts.
          admission = await this.admitPreparation(entryId, record, play, targetBpm, abort.signal)
          return await build()
        } finally {
          admission?.done()
          this.memory.release(entryId)
          finished()
        }
      })()
      const started: PrepareJob = { promise, abort, users: 0, progress, memory }
      job = started
      void promise
        .catch(() => undefined)
        .finally(() => {
          if (this.preparing.get(key) === started) this.preparing.delete(key)
        })
      this.preparing.set(key, job)
    }
    const shared = job
    shared.users += 1
    shared.progress.add(report)
    signal.addEventListener(
      'abort',
      () => {
        shared.progress.delete(report)
        shared.users -= 1
        // Only stop the stretch when nobody else is waiting for it. It is forgotten at once,
        // so the same record asked for again (a reroll back) starts afresh instead of joining a doomed job.
        if (shared.users <= 0) {
          shared.abort.abort()
          if (this.preparing.get(key) === shared) this.preparing.delete(key)
        }
      },
      { once: true },
    )
    return shared.promise
  }

  /** Decks are prepared in the decode helper (issue #16, step 4b) unless there is none to ask. */
  private preparesInHelper(): boolean {
    return this.decoder?.available === true
  }

  /**
   * Decodes, cuts and stretches the play's span in the decode helper (issue #16, step 4b): the same functions as
   * below, in a process of its own, so neither Chromium's decoder working memory nor the decoded record nor the
   * stretcher's scratch arrays ever land in this renderer; only the stretched deck comes back, transferred.
   * Null when no helper can be started (the caller then prepares here, and the session log says so).
   */
  private async prepareInHelper(
    record: SelectorRecord,
    play: Play,
    targetBpm: number,
    memory: PreparationMemory,
    signal: AbortSignal,
    report: (fraction: number) => void,
  ): Promise<PreparedDeck | null> {
    const decoder = this.decoder
    const context = this.context
    if (!decoder?.available || !context) return null
    // Whether the admission already took this record for Chromium's decoder (and counted it as such).
    const admittedAsPlatform = decodesOnPlatform(record.audio?.format, recordDecodeKey(record.id, record.audio?.importedAt))
    memory.stage = 'decoding'
    memory.inHelper = true
    memory.fileBytes = 0
    memory.decodedBytes = 0
    try {
      const result = await decoder.run(
        {
          kind: 'prepare',
          recordId: record.id,
          ...(record.audio?.importedAt ? { cacheBust: record.audio.importedAt } : {}),
          title: record.title,
          // The deck plays at the context's rate: the job says which, whatever the device does meanwhile.
          contextRate: context.sampleRate,
          priority: 'deck',
          ...decoderFactsOf(record.audio),
          record,
          play: { startRecordBeat: play.startRecordBeat, prime: play.prime },
          targetBpm,
        },
        {
          signal,
          onProgress: (stage, fraction) => {
            memory.stage = stage
            report(stage === 'decoding' ? LOAD_SHARE * fraction : LOAD_SHARE + (1 - LOAD_SHARE) * fraction)
          },
        },
      )
      if (result.fallback) {
        // The helper's streaming decoder refused the file (#16, step 5): it went to Chromium's decoder there, and
        // this record's next preparation is admitted as such.
        noteStreamRefusal(recordDecodeKey(record.id, record.audio?.importedAt))
        if (!admittedAsPlatform) this.memory.countPlatformDecode()
        this.memory.log(`Loading "${record.title}" the slow way (unusual file: ${result.fallback}); the next record may lock in later.`)
      }
      return finishPreparedDeck(record, play, targetBpm, { span: result.span, sampleRate: result.sampleRate }, result.source)
    } catch (error) {
      if (!isDecoderUnavailable(error)) throw error
      memory.inHelper = false
      this.memory.log(`Loading "${record.title}" in the app window: no decode helper could be started (${error.message}).`)
      return null
    }
  }

  /**
   * The seconds of a record a play needs decoded, when they can be decoded on their own (WAV and AIFF, step 4);
   * null when the whole record is decoded.
   */
  private windowToDecode(record: SelectorRecord, play: Play): SecondsWindow | null {
    const format = record.audio?.format
    if (!this.loadWindow || (format !== 'wav' && format !== 'aiff')) return null
    const span = playSpanSeconds(record, play)
    // A little wider than the span: the rate converter needs a few frames past each end (`windowForConversion`).
    return span ? windowForConversion(span) : null
  }

  /**
   * The audio a preparation stretches: only its window for WAV and AIFF, read by range (step 4); for a format the
   * streaming decoder takes (MP3, step 5), only its window too, decoded from the whole file; else the whole record. A
   * WAV/AIFF window that cannot be read by range (a compressed WAV, a file the header scan refuses) falls back to the
   * whole-file decode, and a file the streaming decoder refuses to Chromium's decoder; the session log says so.
   */
  private async decodeForPreparation(record: SelectorRecord, play: Play, memory: PreparationMemory, signal: AbortSignal): Promise<LoadedAudio> {
    const window = this.windowToDecode(record, play)
    if (window && this.loadWindow) {
      // The file is streamed a piece at a time: no file bytes are held.
      memory.fileBytes = 0
      try {
        return await this.loadWindow(record, window, signal)
      } catch (error) {
        if (signal.aborted || isDspCancelled(error)) throw error
        this.memory.log(`Loading "${record.title}" reads the whole file: ${error instanceof Error ? error.message : String(error)}.`)
      }
    }
    memory.fileBytes = record.audio?.sizeBytes ?? 0
    const admittedAsPlatform = decodesOnPlatform(record.audio?.format, recordDecodeKey(record.id, record.audio?.importedAt))
    // Only the part the deck can play: the streaming decoder (MP3 so far) decodes nothing else (#16, step 5).
    const audio = await this.loadAudio(record, decodeWindowFor(record, play) ?? undefined, signal)
    if (audio.fallback) {
      if (!admittedAsPlatform) this.memory.countPlatformDecode()
      this.memory.log(`Loading "${record.title}" the slow way (unusual file: ${audio.fallback}); the next record may lock in later.`)
    }
    return audio
  }

  /**
   * Waits for the preparation's turn at the heavy-audio slot and for room in the budget, then reserves what it is
   * estimated to hold. Says in the session log what it waited for, and when it went over the budget.
   */
  private async admitPreparation(entryId: string, record: SelectorRecord, play: Play, targetBpm: number, signal: AbortSignal): Promise<Admission> {
    const estimate = this.estimatePreparation(record, play, targetBpm)
    // WAV and AIFF are read by the app's own decoders, MP3 by the streaming decoder (decode.ts); everything else by
    // Chromium's, whose working memory the ledger cannot see.
    const platformDecode = decodesOnPlatform(record.audio?.format, recordDecodeKey(record.id, record.audio?.importedAt))
    const startBeat = masterBeatOf(play, play.startRecordBeat)
    const admission = await this.memory.admit({
      // In the decode helper this renderer only ever receives the stretched deck; here it holds the decode and the
      // stretch's input as well (see `estimatePreparationBytes`).
      entry: { id: entryId, kind: 'preparing', bytes: this.preparesInHelper() ? estimate.outputBytes : estimate.peakBytes, recordId: record.id, title: record.title },
      priority: 'deck',
      platformDecode,
      signal,
      // Before the session starts nothing plays that could end, and the first records are needed at once.
      urgent: () => !this.clock || startBeat - this.nowMasterBeat() < this.urgentLeadBeats,
      canFreeBytes: (shortfall) => this.releasableDeckBytes(startBeat) >= shortfall,
    })
    const name = `"${record.title}"`
    if (admission.reasons.length > 0) this.memory.log(`Loading ${name} waited ${secondsText(admission.waitedMs)} for ${waitedForText(admission.reasons)}.`)
    if (admission.overBudget) {
      this.memory.log(
        `Loading ${name} went over the audio-memory budget (${megabytesText(this.memory.usedBytes)} of ${megabytesText(this.memory.limitBytes)}): what is held is still needed by the set.`,
      )
    }
    return admission
  }

  /** What preparing this play will hold at once, the bytes its preparation reserves (see `estimatePreparationBytes`). */
  estimatePreparation(record: SelectorRecord, play: Play, targetBpm: number): PreparationEstimate {
    const audio = record.audio
    const grid = record.prep.grid
    const contextRate = this.context?.sampleRate ?? 48000
    const fileRate = audio?.sampleRate ?? contextRate
    const platform = decodesOnPlatform(audio?.format, recordDecodeKey(record.id, audio?.importedAt))
    // Only the span is decoded: WAV and AIFF read by range (step 4), or a format the streaming decoder takes (step 5),
    // which holds the whole file while it decodes.
    const streamed = !platform && audio?.format !== 'wav' && audio?.format !== 'aiff'
    const windowed = this.windowToDecode(record, play) !== null || streamed
    // The platform decoder works at the context rate, the app's own and the streaming decoder at the file's (a
    // windowed decode certainly so); otherwise the larger is the safe guess.
    const decodedRate = windowed && audio?.sampleRate ? audio.sampleRate : Math.max(contextRate, fileRate)
    const span = playSpanSeconds(record, play)
    return estimatePreparationBytes({
      fileBytes: audio?.sizeBytes ?? 0,
      ...(audio?.durationSec ? { durationSec: audio.durationSec } : {}),
      decodedRate,
      channels: audio?.channels ?? 2,
      spanStartSec: span ? span.fromSec : 0,
      ...(span && Number.isFinite(span.toSec) ? { spanEndSec: span.toSec } : {}),
      ratio: grid && targetBpm > 0 ? grid.bpm / targetBpm : 1,
      windowed,
      ...(streamed ? { holdsFile: true } : {}),
      // Decks play at the context's rate: audio decoded at another is converted first (`atDeckRate`).
      deckRate: contextRate,
    })
  }

  /**
   * Deck audio that will go by itself before a play starting on master beat `startBeat` is needed: decks being
   * handed back, decks that have ended, and decks whose play ends by then (the outgoing deck of a blend).
   */
  private releasableDeckBytes(startBeat: number): number {
    let bytes = 0
    for (const channel of this.draining) bytes += this.memory.bytesOf(this.deckEntries.get(channel) ?? '')
    for (const slot of this.slots.values()) {
      const channel = slot.channel
      if (!channel) continue
      if (slot.status === 'ended' || masterBeatOf(slot.play, slot.play.endRecordBeat) <= startBeat) bytes += this.memory.bytesOf(this.deckEntries.get(channel) ?? '')
    }
    return bytes
  }

  /**
   * A blend is playing, or is about to: two decks sound, or a transition between two decks on the worklet runs
   * from now or starts within BLEND_LEAD_BEATS. The second half matters: the record after next is added to the plan
   * as the blend begins, a moment before the incoming deck reports that it plays, and its preparation would
   * otherwise start its decode on top of the blend (seen in the first measurement of this step).
   */
  private blending(): boolean {
    const clock = this.clock
    if (!clock) return false
    const now = this.nowMasterBeat()
    for (const transition of this.incomingByPlay.values()) {
      if (!this.slots.get(transition.fromPlayId)?.channel || !this.slots.get(transition.toPlayId)?.channel) continue
      if (transition.startMasterBeat - BLEND_LEAD_BEATS <= now && now < transition.endMasterBeat) return true
    }
    let audible = 0
    for (const [playId, slot] of this.slots) if (slot.channel && this.getDeckState(playId)?.audible) audible++
    return audible >= 2
  }

  /**
   * Drops every prepared record no play is waiting for: the ones kept for a
   * reroll back. Called when they can no longer be played at once (the next
   * record is locked in) or when nobody is about to start a session.
   */
  dropSparePrepared(): void {
    this.trimSpares(0)
  }

  /** Keys of the prepared records a play is waiting for; these are never dropped. */
  private preparedInUse(): Set<string> {
    const inUse = new Set<string>()
    for (const slot of this.slots.values()) if (slot.status === 'ready' || slot.status === 'preparing') inUse.add(slot.key)
    return inUse
  }

  private preparedEntryId(key: string): string {
    return `${this.ledgerPrefix}prepared:${key}`
  }

  /**
   * Drops a prepared record no play is waiting for and frees its audio at
   * once. (A deck that is playing took the arrays with it when it was
   * scheduled; what is left of those here is already empty.)
   */
  private forget(key: string): void {
    const entry = this.prepared.get(key)
    if (!entry) return
    this.prepared.delete(key)
    this.preparedTitles.delete(key)
    const held = [...this.slots.values()].some((slot) => slot.prepared === entry && slot.status !== 'scheduled')
    if (!held) {
      discardBuffers(deckSourceArrays(entry.source))
      this.memory.release(this.preparedEntryId(key))
    }
  }

  /** Keeps at most `keep` prepared records that no play is waiting for, the most recently used ones. */
  private trimSpares(keep: number): void {
    for (const key of sparesToDrop([...this.prepared.keys()], this.preparedInUse(), keep)) this.forget(key)
  }

  /** Bytes of stretched audio held ready on the main thread (decks that are playing own theirs in the audio thread). */
  get preparedBytes(): number {
    let bytes = 0
    for (const entry of this.prepared.values()) bytes += entry.bytes
    return bytes
  }

  private remember(prepared: PreparedDeck, title: string): void {
    this.prepared.delete(prepared.key)
    this.prepared.set(prepared.key, prepared)
    this.preparedTitles.set(prepared.key, title)
    this.memory.add({ id: this.preparedEntryId(prepared.key), kind: 'ready', bytes: prepared.bytes, recordId: prepared.recordId, title })
    this.settleSpares()
  }

  /**
   * Brings the ledger's view of the prepared records up to date (a record no play waits for any more is a spare)
   * and keeps spares only while there is room for them: never on the low tier, and on the standard tier only
   * within the limit. Called whenever a play stops waiting for a record or a new one is prepared.
   */
  private settleSpares(): void {
    const inUse = this.preparedInUse()
    for (const key of this.prepared.keys()) this.memory.setKind(this.preparedEntryId(key), inUse.has(key) ? 'ready' : ('spare' satisfies LedgerKind))
    if (this.memory.budget.tier === 'low') this.evictSpares(Number.POSITIVE_INFINITY)
    else this.evictSpares(this.memory.usedBytes - this.memory.limitBytes)
  }

  /** Lets go of spares, least recently used first, until `bytes` are freed. Each one is logged. Returns what was freed. */
  private evictSpares(bytes: number): number {
    if (!(bytes > 0)) return 0
    const entries = [...this.prepared.values()].map((entry) => ({ key: entry.key, bytes: entry.bytes }))
    let freed = 0
    for (const key of sparesToEvict(entries, this.preparedInUse(), bytes)) {
      const entry = this.prepared.get(key)
      if (!entry) continue
      const title = this.preparedTitles.get(key)
      this.forget(key)
      freed += entry.bytes
      this.memory.noteEviction()
      this.memory.log(`Not keeping ${title ? `"${title}"` : 'a record'} for a reroll back: memory is tight on this computer.`)
    }
    return freed
  }

  // --- scheduling ---------------------------------------------------------------

  /**
   * Puts a prepared play on a deck so that record beat b sounds on master beat
   * masterBeatOf(play, b), to the sample. Waits for `prepareDeck` if it is
   * still running. If the play's start is already behind the playhead the deck
   * joins immediately at the position it would have reached, in phase.
   */
  async scheduleDeck(play: Play): Promise<void> {
    const slot = this.slots.get(play.id)
    if (!slot) throw new Error(`Play ${play.id} has not been prepared.`)
    slot.play = play
    await slot.ready
    if (this.slots.get(play.id) !== slot) throw new Error(`Play ${play.id} was released before it could be scheduled.`)
    if (slot.channel) {
      slot.channel.play = slot.play
      return
    }
    const { clock, context, master } = this
    if (!clock || !context || !master) throw new Error('Start the engine before scheduling a deck.')
    const prepared = slot.prepared
    if (!prepared) throw new Error(`Play ${play.id} has no prepared audio.`)
    if (prepared.targetBpm !== clock.targetBpm) {
      throw new Error(`"${slot.record.title}" was prepared for ${prepared.targetBpm} BPM but the session runs at ${clock.targetBpm} BPM.`)
    }

    // Two plays of the same record (a one-record playlist is mixed into itself) are prepared from one stretch and
    // hold the very same arrays. Handing them to this deck's worklet detaches them, so while another play is still
    // waiting for this audio the deck takes a copy and the original stays where the other play will find it.
    const shared = [...this.slots.values()].some((other) => other !== slot && other.key === slot.key && (other.status === 'ready' || other.status === 'preparing'))
    const channel = new DeckChannel(context, {
      play: slot.play,
      prepared,
      analysis: slot.analysis,
      clock,
      meters: true,
      onReport: (report) => this.onDeckReport(play.id, slot, report),
    })
    try {
      void channel.load(shared ? cloneDeckSource(prepared.source) : prepared.source)
    } catch (error) {
      // No audio reached the worklet: this deck must not be reported as scheduled.
      channel.dispose()
      delete slot.prepared
      slot.status = 'failed'
      slot.error = messageOf(error)
      this.emit({ type: 'error', playId: play.id, message: `Could not put "${slot.record.title}" on a deck: ${slot.error}` })
      throw new Error(`Could not put "${slot.record.title}" on a deck: ${slot.error}`)
    }
    slot.channel = channel
    slot.status = 'scheduled'
    // The audio now belongs to the worklet; the main thread keeps no second copy, unless another play still needs it.
    if (!shared) {
      this.prepared.delete(prepared.key)
      this.preparedTitles.delete(prepared.key)
      this.memory.release(this.preparedEntryId(prepared.key))
    }
    // The deck's audio is in the ledger until the worklet hands it back (or a copy, for a second play of one record).
    const deckEntry = `${this.ledgerPrefix}deck:${++this.ledgerSeq}`
    this.deckEntries.set(channel, deckEntry)
    this.memory.add({ id: deckEntry, kind: 'deck', bytes: channel.audioBytes, recordId: slot.record.id, title: slot.record.title })
    delete slot.prepared
    channel.graph.output.connect(master.input)
    channel.incoming = this.incomingByPlay.get(play.id)
    channel.outgoing = this.outgoingByPlay.get(play.id)
    // Asked to wait for its transition, and none has been applied since: the deck comes on with its bands shut.
    channel.silentUntilIncoming = this.silentUntilTransition.has(play.id) && !channel.incoming
    this.silentUntilTransition.delete(play.id)
    channel.applyAutomation(this.now())
    this.applyUserState(slot, this.now())
    channel.schedule()
    const startBeat = masterBeatOf(slot.play, slot.play.startRecordBeat)
    this.emit({ type: 'deck-scheduled', playId: play.id, late: startBeat < clock.masterBeatAt(this.now()) })
  }

  /** Tells the deck where its play now ends (the planner fixes this when the outgoing transition is known). */
  setPlayEnd(play: Play): void {
    const slot = this.slots.get(play.id)
    if (!slot) return
    slot.play = play
    slot.channel?.setEnd(play)
  }

  /**
   * Takes a deck out: a prepared-only deck is simply forgotten (its stretch is
   * cancelled if nobody else needs it), a sounding one fades out over 5 ms and
   * is freed once any echo tail has rung out.
   */
  releaseDeck(playId: PlayId): void {
    this.silentUntilTransition.delete(playId)
    const slot = this.slots.get(playId)
    if (!slot) return
    this.slots.delete(playId)
    slot.abort.abort()
    slot.listeners.clear()
    if (slot.releaseTimer !== undefined) clearTimeout(slot.releaseTimer)
    const channel = slot.channel
    if (channel) {
      channel.stopNow()
      const tail = slot.usedEcho && this.clock ? echoTailSec(60 / this.clock.targetBpm) : 0
      this.draining.add(channel)
      setTimeout(() => {
        const returned = (): void => {
          clearTimeout(giveUp)
          this.draining.delete(channel)
          this.releaseDeckEntry(channel)
        }
        // A worklet that never answers (its context suspended or closed) must not hold the ledger forever.
        const giveUp = setTimeout(() => this.releaseDeckEntry(channel), RETURN_TIMEOUT_MS)
        channel.dispose(returned)
      }, (DECK_FADE_SEC * 4 + tail) * 1000)
    }
    this.incomingByPlay.delete(playId)
    this.outgoingByPlay.delete(playId)
    // A record prepared for this play and not on a deck yet is now a spare, kept only if there is room for it.
    if (this.prepared.size > 0) this.settleSpares()
    this.emit({ type: 'deck-released', playId })
  }

  private releaseDeckEntry(channel: DeckChannel): void {
    const id = this.deckEntries.get(channel)
    if (id === undefined) return
    this.deckEntries.delete(channel)
    this.memory.release(id)
  }

  private releaseAll(): void {
    for (const playId of [...this.slots.keys()]) this.releaseDeck(playId)
    for (const key of [...this.prepared.keys()]) this.forget(key)
    this.silentUntilTransition.clear()
  }

  private onDeckReport(playId: PlayId, slot: DeckSlot, report: DeckReport): void {
    if (report.type !== 'ended' || this.slots.get(playId) !== slot || slot.status === 'ended') return
    slot.status = 'ended'
    this.emit({ type: 'deck-ended', playId })
    // The record is over; keep the graph only as long as an echo tail may still be ringing.
    const tail = slot.usedEcho && this.clock ? echoTailSec(60 / this.clock.targetBpm) : 0
    slot.releaseTimer = setTimeout(() => {
      if (this.slots.get(playId) === slot) this.releaseDeck(playId)
    }, (0.05 + tail) * 1000)
  }

  // --- transitions --------------------------------------------------------------

  /**
   * Sets (or replaces, after a reroll or a human edit) the transition between
   * two plays. Both decks' band gains are re-scheduled from now on, without a
   * jump: whatever is sounding at this instant is where the new plan picks up.
   * A play with no incoming transition (the first record) has all bands at 1.
   */
  applyTransition(transition: Transition): void {
    // A reroll replaces the upcoming play: the play that used to be brought in by this slot's transition no longer is.
    const replaced = this.outgoingByPlay.get(transition.fromPlayId)
    if (replaced && replaced.toPlayId !== transition.toPlayId && this.incomingByPlay.get(replaced.toPlayId)?.id === replaced.id) {
      this.incomingByPlay.delete(replaced.toPlayId)
    }
    this.outgoingByPlay.set(transition.fromPlayId, transition)
    this.incomingByPlay.set(transition.toPlayId, transition)
    this.silentUntilTransition.delete(transition.toPlayId)
    this.refreshAutomation(transition.fromPlayId)
    this.refreshAutomation(transition.toPlayId)
  }

  /** Forgets the transition out of a play (its next record was withdrawn and nothing replaces it yet): the play stays at full level. */
  clearOutgoingTransition(playId: PlayId): void {
    const transition = this.outgoingByPlay.get(playId)
    if (!transition) return
    this.outgoingByPlay.delete(playId)
    if (this.incomingByPlay.get(transition.toPlayId)?.id === transition.id) this.incomingByPlay.delete(transition.toPlayId)
    this.refreshAutomation(playId)
  }

  /**
   * Says that the transition bringing this play in is being withheld because
   * its deck is not on yet (see `clearOutgoingTransition`). If the deck comes
   * on before a transition is applied to it again, its band gains start shut
   * rather than open, and stay so until `applyTransition` gives it the fade-in
   * it can still play. A deck that is already on is not touched.
   */
  holdDeckSilent(playId: PlayId): void {
    if (this.slots.get(playId)?.channel) return
    this.silentUntilTransition.add(playId)
  }

  private refreshAutomation(playId: PlayId): void {
    const channel = this.slots.get(playId)?.channel
    if (!channel || !this.context) return
    channel.incoming = this.incomingByPlay.get(playId)
    channel.outgoing = this.outgoingByPlay.get(playId)
    channel.applyAutomation(this.now() + AUTOMATION_LEAD_SEC)
  }

  // --- live controls ------------------------------------------------------------

  private control(playId: PlayId, control: DeckControl, value: number | boolean | null, apply: (slot: DeckSlot, time: number) => void, band?: Band): void {
    const slot = this.slots.get(playId)
    if (!slot) return
    apply(slot, this.now())
    this.emit({ type: 'control', playId, control, ...(band ? { band } : {}), value, masterBeat: this.nowMasterBeat() })
  }

  /** EQ knob of one band: 0..EQ_MAX (1.5), 1 = unity. */
  setEq(playId: PlayId, band: Band, value: number): void {
    const next = clamp(Number.isFinite(value) ? value : 1, 0, EQ_MAX)
    this.control(playId, 'eq', next, (slot, time) => {
      slot.user.eq[band] = next
      if (slot.channel) glide(slot.channel.graph.user[band].gain, userGainFor(next, slot.user.kill[band]), time)
    }, band)
  }

  /** Kill switch of one band: a hard zero while on, the knob's value again when off. */
  setKill(playId: PlayId, band: Band, on: boolean): void {
    this.control(playId, 'kill', on, (slot, time) => {
      slot.user.kill[band] = on
      if (slot.channel) glide(slot.channel.graph.user[band].gain, userGainFor(slot.user.eq[band], on), time, 0.003)
    }, band)
  }

  /** Filter knob, -1..1: low-pass sweep to the left, high-pass sweep to the right, centre = bypass. */
  setFilter(playId: PlayId, value: number): void {
    const next = clamp(Number.isFinite(value) ? value : 0, -1, 1)
    this.control(playId, 'filter', next, (slot, time) => {
      slot.user.filter = next
      if (slot.channel) this.applyFilter(slot.channel, next, time)
    })
  }

  /** Echo level, 0..1: how much of the tempo-synced feedback delay (a dotted eighth) is heard. */
  setEcho(playId: PlayId, amount: number): void {
    const next = clamp(Number.isFinite(amount) ? amount : 0, 0, 1)
    this.control(playId, 'echo', next, (slot, time) => {
      slot.user.echo = next
      if (next > 0) slot.usedEcho = true
      if (slot.channel) glide(slot.channel.graph.echoReturn.gain, slot.user.echoOut ? Math.max(next, ECHO_OUT_LEVEL) : next, time)
    })
  }

  /** Echo out: while on, the direct signal is cut and only the repeats ring; off restores it. */
  setEchoOut(playId: PlayId, on: boolean): void {
    this.control(playId, 'echoOut', on, (slot, time) => {
      slot.user.echoOut = on
      if (on) slot.usedEcho = true
      if (!slot.channel) return
      const { graph } = slot.channel
      if (on) {
        // The delay line already holds the last beats: stop feeding it, cut the direct signal, and let it repeat.
        glide(graph.echoInput.gain, 0, time, 0.003)
        glide(graph.dry.gain, 0, time, 0.004)
        glide(graph.echoReturn.gain, Math.max(slot.user.echo, ECHO_OUT_LEVEL), time, 0.003)
      } else {
        glide(graph.dry.gain, 1, time, 0.01)
        glide(graph.echoInput.gain, 1, time, 0.01)
        glide(graph.echoReturn.gain, slot.user.echo, time)
      }
    })
  }

  /** Channel fader, 0..1. */
  setFader(playId: PlayId, value: number): void {
    const next = clamp(Number.isFinite(value) ? value : 1, 0, 1)
    this.control(playId, 'fader', next, (slot, time) => {
      slot.user.fader = next
      if (slot.channel) glide(slot.channel.graph.fader.gain, next, time)
    })
  }

  /**
   * Momentary pitch: `rate` below 1 dips, above 1 pushes (0.25..2); null lets
   * go and the record is back where it would have been.
   */
  pitchDip(playId: PlayId, rate: number | null): void {
    const next = rate === null || !Number.isFinite(rate) ? null : clamp(rate, MIN_PITCH_RATE, MAX_PITCH_RATE)
    this.control(playId, 'pitch', next, (slot) => {
      slot.user.pitch = next
      slot.channel?.send({ type: 'pitch', rate: next })
    })
  }

  /** Vinyl brake while on; off drops the record straight back into the mix. */
  brake(playId: PlayId, on: boolean, seconds?: number): void {
    this.control(playId, 'brake', on, (slot) => {
      slot.user.brake = on
      slot.channel?.send({ type: 'brake', on, ...(seconds !== undefined ? { seconds } : {}) })
    })
  }

  /** The hand lands on the record. */
  scratchStart(playId: PlayId): void {
    this.control(playId, 'scratch', true, (slot) => {
      slot.user.scratching = true
      slot.channel?.send({ type: 'scratchStart' })
    })
  }

  /** The hand moves the record by `deltaBeats` (negative = backwards). Not emitted as an event: it fires on every pointer move. */
  scratchMove(playId: PlayId, deltaBeats: number): void {
    const slot = this.slots.get(playId)
    if (!slot?.channel || !slot.user.scratching || !Number.isFinite(deltaBeats)) return
    slot.channel.send({ type: 'scratchMove', frames: deltaBeats * slot.channel.prepared.beatFrames })
  }

  /** The hand lifts: the record is back in the mix. */
  scratchEnd(playId: PlayId): void {
    this.control(playId, 'scratch', false, (slot) => {
      slot.user.scratching = false
      slot.channel?.send({ type: 'scratchEnd' })
    })
  }

  /** Loop roll: repeats `beats` (1/8 … 4) from the moment it is engaged; null releases. */
  loopRoll(playId: PlayId, beats: number | null): void {
    const next = beats === null || !(beats > 0) ? null : clamp(beats, LOOP_ROLL_BEATS[0], LOOP_ROLL_BEATS[LOOP_ROLL_BEATS.length - 1])
    this.control(playId, 'loopRoll', next, (slot) => {
      slot.user.loopRoll = next
      slot.channel?.send({ type: 'loop', beats: next })
    })
  }

  private applyFilter(channel: DeckChannel, value: number, time: number): void {
    const { lowpassHz, highpassHz } = filterFrequencies(value, channel.graph.filterLowpass.context.sampleRate)
    glide(channel.graph.filterLowpass.frequency, lowpassHz, time, 0.015)
    glide(channel.graph.filterHighpass.frequency, highpassHz, time, 0.015)
  }

  /** Knobs turned before the deck existed apply from its first sample. */
  private applyUserState(slot: DeckSlot, time: number): void {
    const channel = slot.channel
    if (!channel) return
    const { graph } = channel
    for (const band of BANDS) graph.user[band].gain.setValueAtTime(userGainFor(slot.user.eq[band], slot.user.kill[band]), time)
    graph.fader.gain.setValueAtTime(slot.user.fader, time)
    graph.echoReturn.gain.setValueAtTime(slot.user.echoOut ? Math.max(slot.user.echo, ECHO_OUT_LEVEL) : slot.user.echo, time)
    if (slot.user.echoOut) {
      graph.dry.gain.setValueAtTime(0, time)
      graph.echoInput.gain.setValueAtTime(0, time)
    }
    if (slot.user.filter !== 0) {
      const { lowpassHz, highpassHz } = filterFrequencies(slot.user.filter, graph.filterLowpass.context.sampleRate)
      graph.filterLowpass.frequency.setValueAtTime(lowpassHz, time)
      graph.filterHighpass.frequency.setValueAtTime(highpassHz, time)
    }
  }

  // --- state --------------------------------------------------------------------

  /**
   * Every buffer of audio the engine holds, by owner. Debug only: computed when asked (by the memory probe that
   * scripts/verify-memory.mjs switches on), and nothing is tracked for it beyond a few numbers per preparation.
   */
  memorySnapshot(): EngineMemorySnapshot {
    const waiting = this.preparedInUse()
    const prepared = [...this.prepared.values()].map((entry) => ({ recordId: entry.recordId, bytes: entry.bytes, waiting: waiting.has(entry.key), format: entry.source.format }))
    const decks: EngineMemorySnapshot['decks'] = []
    let audible = 0
    for (const slot of this.slots.values()) {
      const channel = slot.channel
      if (!channel) continue
      const sounding = this.getDeckState(slot.play.id)?.audible === true
      if (sounding) audible++
      decks.push({
        recordId: slot.record.id,
        bytes: channel.audioBytes,
        state: slot.status === 'ended' ? 'ended' : sounding ? 'audible' : 'scheduled',
        ...(channel.sourceFormat ? { format: channel.sourceFormat } : {}),
      })
    }
    for (const channel of this.draining) decks.push({ recordId: channel.prepared.recordId, bytes: channel.audioBytes, state: 'releasing' })
    const preparing = [...new Set([...this.preparing.values()])].map((job) => ({ ...job.memory }))
    return { prepared, decks, preparing, blend: audible >= 2, totals: engineMemoryTotals({ prepared, decks, preparing }) }
  }

  /** Play ids of every deck the engine holds, in the order they were prepared. */
  getDeckIds(): PlayId[] {
    return [...this.slots.keys()]
  }

  /**
   * Snapshot of one deck; cheap enough to call on every animation frame. Pass
   * `meters: true` to also read the three band level meters.
   */
  getDeckState(playId: PlayId, options: { meters?: boolean } = {}): DeckState | undefined {
    const slot = this.slots.get(playId)
    if (!slot) return undefined
    const { clock } = this
    const channel = slot.channel
    const now = this.now()
    const nominalRecordBeat = clock ? recordBeatOf(slot.play, clock.masterBeatAt(now)) : slot.play.startRecordBeat
    const reported = channel?.state
    const effect = reported?.effect ?? 'none'
    return {
      playId,
      recordId: slot.record.id,
      status: slot.status,
      prepareProgress: slot.status === 'preparing' ? slot.progress : 1,
      ...(slot.error ? { error: slot.error } : {}),
      nominalRecordBeat,
      // Without an effect the read head is on the nominal position by construction; the clock is fresher than the last report.
      positionRecordBeat: channel && reported && effect !== 'none' ? channel.recordBeatOfFrame(reported.positionFrame) : nominalRecordBeat,
      // On the stand-in clock no worklet reports; a deck "sounds" exactly while the clock is inside its play.
      audible: this.simulated
        ? !!clock && !!channel && slot.status === 'scheduled' && nominalRecordBeat >= slot.play.startRecordBeat && nominalRecordBeat < slot.play.endRecordBeat
        : (reported?.playing ?? false),
      effect,
      rate: reported?.rate ?? 1,
      user: { ...slot.user, eq: { ...slot.user.eq }, kill: { ...slot.user.kill } },
      autoGain: channel
        ? { low: channel.autoGainAt('low', now), mid: channel.autoGainAt('mid', now), high: channel.autoGainAt('high', now) }
        : { ...ZERO_BANDS },
      meters:
        options.meters && channel?.graph.meters
          ? { low: readMeter(channel.graph.meters.low), mid: readMeter(channel.graph.meters.mid), high: readMeter(channel.graph.meters.high) }
          : { ...ZERO_BANDS },
    }
  }
}
