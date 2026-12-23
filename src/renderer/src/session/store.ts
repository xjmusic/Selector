/**
 * The session as the Perform screen sees it.
 *
 * Playback lives outside React: the shell unmounts screens on navigation and
 * the party must go on. This module owns the one SessionController (and the
 * one MixEngine behind it), mirrors its view into a zustand store, and offers
 * the lookups a screen needs to draw a play: its record, analysis, structure
 * and waveform.
 *
 * Reactive (re-renders): `useSession(selector)`, `usePlayContext(playId)`.
 * Not reactive (read per animation frame): `sessionNow()`, `sessionClock()`,
 * `sessionLock()`, `deckLive()`, `masterLevel()`.
 */
import { create } from 'zustand'
import type { CommandResult } from '@core/session'
import { analyzeStructure } from '@core/structure'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { Band, BandMove, Play, PlayId, PlaylistId, RecordAnalysis, RecordId, RecordStructure, SelectorRecord, TransitionId, WaveformData } from '@shared/types'
import { getAnalysisCached, getWaveformCached, loadAnalyses, loadWaveform, pauseBackgroundAnalysis, releaseDecodedAudio, useAnalysis } from '../audio/analysisService'
import { currentSinkId, registerOutputSink, type OutputFacts } from '../audio/outputDevices'
import { sharedAudioMemory } from '../engine/audioMemory'
import { clockFallbackOf } from '../engine/clock'
import { MixEngine, type DeckState, type EngineMemorySnapshot } from '../engine/MixEngine'
import { useLibrary } from '../state/library'
import { SessionController, idleSessionView, type DeckTarget, type SessionView } from './controller'
import type { LockInfo } from './plan'
import { emitSessionSignal } from './signals'
import type { UsageEvent } from '@shared/usage'
import { reportUsage } from '../usage/report'

export type { DeckTarget, DeckView, HoldView, SessionAlert, SessionControllerStatus, SessionView } from './controller'
export type { LockInfo } from './plan'

/**
 * The session view, replaced as a whole on every change; fields that did not
 * change keep their identity, so select the narrowest thing you render from:
 * `useSession((s) => s.lock)`, `useSession((s) => s.decks[playId])`, …
 *
 * `beat` changes once a beat and `lock` about as often. Nothing here changes
 * per frame: for the playhead call `sessionNow()` inside requestAnimationFrame.
 */
export const useSession = create<SessionView>(() => idleSessionView(DEFAULT_SETTINGS.targetBpm))

let controller: SessionController | null = null
let engine: MixEngine | null = null

/** The one controller of the app, created (inert: no audio device is opened) on first use. */
export function getSessionController(): SessionController {
  if (controller) return controller
  const library = useLibrary.getState
  engine = new MixEngine({
    masterGain: library().settings.masterGain,
    // Only the automated smoke test may run without an audio output; read at every start, once the app info is known.
    clockFallback: () => clockFallbackOf(library().appInfo),
    // The output chosen in Settings → Audio; read when the device is opened.
    outputSinkId: currentSinkId,
    // One ledger and one heavy-audio slot for the decks, Prepare's audition and the analysis (memoryBudget.ts).
    memory: sharedAudioMemory(),
    // The smoke run fails if the ledger ever goes over its limit (see the 'memory-budget' smoke check).
    assertBudget: () => library().appInfo?.smoke === true,
  })
  const mixEngine = engine
  const created = new SessionController({
    engine,
    getLibrary: () => library().library,
    getSettings: () => library().settings,
    getAnalysis: getAnalysisCached,
    loadAnalyses,
    // Deck preparation and analysis share one DSP worker, and a stretch that waits behind an analysis is a late deck.
    holdBackground: () => {
      releaseDecodedAudio()
      return pauseBackgroundAnalysis()
    },
    onSessionStarted: (playlistId) => {
      // Remembered so the app can offer the same playlist next time; playback does not depend on it.
      void window.selector.settings.set({ lastPlaylistId: playlistId }).catch(() => undefined)
    },
  })
  controller = created
  registerOutputSink({
    setSink: (sinkId, label) => mixEngine.setOutputDevice(sinkId, label),
    note: (message) => created.logNotice(message),
  })
  created.subscribe((view) => {
    useSession.setState(view, true)
    ensureWaveforms(view)
  })
  useSession.setState(created.getView(), true)
  useLibrary.subscribe((state, previous) => {
    if (state.settings !== previous.settings) created.applySettings(state.settings)
    if (state.library !== previous.library) created.onLibraryChanged()
  })
  created.applySettings(library().settings)
  return created
}

/** Waveforms of the records on the timeline are wanted on screen; fetch the ones not in memory yet. */
function ensureWaveforms(view: SessionView): void {
  for (const play of view.session.plays) {
    if (!getWaveformCached(play.recordId)) void loadWaveform(play.recordId).catch(() => undefined)
  }
}

// --- commands ----------------------------------------------------------------

/** Passes a live control's result through, announcing it when the deck took it. */
const touched = (applied: boolean): boolean => {
  if (applied) emitSessionSignal('live-touch')
  return applied
}
/** Passes a plan command's verdict through, announcing it when the planner accepted it. */
const edited = (result: CommandResult): CommandResult => {
  if (result.ok) emitSessionSignal('plan-edit')
  return result
}
/** Passes a plan command's verdict through, telling usage reporting that the feature was used when the planner accepted it. */
const used = (event: UsageEvent, result: CommandResult): CommandResult => {
  if (result.ok) reportUsage(event)
  return result
}

/**
 * Everything a screen can ask of the session. Plan commands return the
 * planner's verdict (`{ ok: false, reason }` is meant to be shown to the
 * human); live controls return false when the addressed deck does not exist.
 * Decks are addressed by play id or by role: 'current', 'upcoming', 'outgoing'.
 */
export const sessionActions = {
  /** Starts a session on the playlist; a running one is stopped first. The tempo is the `targetBpm` setting at this moment. */
  start: (playlistId: PlaylistId): Promise<CommandResult> => getSessionController().start(playlistId),
  stop: (): void => {
    // Stop pressed while a set plays, for usage reporting; told before the set ends, which the watcher then tells too.
    if (useSession.getState().status === 'playing') reportUsage('set-stopped')
    getSessionController().stop()
  },
  /** Opens the audio output ahead of Start (see `SessionController.warm`). */
  warm: (): void => {
    getSessionController().warm()
    void engine?.wake().catch(() => undefined)
  },
  /** Loads the first two records of the session Start would begin on this playlist (see `SessionController.prime`). */
  prime: (playlistId: PlaylistId): Promise<void> => getSessionController().prime(playlistId),
  /** Draws another opening record before Start and loads it (see `SessionController.rerollOpener`). */
  rerollOpener: (playlistId: PlaylistId): Promise<void> => getSessionController().rerollOpener(playlistId),
  /** Lets go of what `prime` loaded and lets the output go idle: nobody is about to press Start. */
  standDown: (): void => {
    getSessionController().cancelPrime()
    if (useSession.getState().status !== 'playing' && useSession.getState().status !== 'preparing') engine?.idle()
  },
  // Plan edits and live controls announce themselves (session/signals.ts) once accepted; reading back is not a touch.
  reroll: (): CommandResult => used('reroll', edited(getSessionController().reroll())),
  overrideNext: async (recordId: RecordId): Promise<CommandResult> => used('manual-pick', edited(await getSessionController().overrideNext(recordId))),
  switchPlaylist: async (playlistId: PlaylistId): Promise<CommandResult> => edited(await getSessionController().switchPlaylist(playlistId)),
  editMove: (transitionId: TransitionId, band: Band, patch: Partial<BandMove>): CommandResult => edited(getSessionController().editMove(transitionId, band, patch)),
  resetMoves: (transitionId: TransitionId): CommandResult => edited(getSessionController().resetMoves(transitionId)),

  setEq: (deck: DeckTarget, band: Band, value: number): boolean => touched(getSessionController().setEq(deck, band, value)),
  setKill: (deck: DeckTarget, band: Band, on: boolean): boolean => touched(getSessionController().setKill(deck, band, on)),
  setFilter: (deck: DeckTarget, value: number): boolean => touched(getSessionController().setFilter(deck, value)),
  setEcho: (deck: DeckTarget, amount: number): boolean => touched(getSessionController().setEcho(deck, amount)),
  setEchoOut: (deck: DeckTarget, on: boolean): boolean => touched(getSessionController().setEchoOut(deck, on)),
  setFader: (deck: DeckTarget, value: number): boolean => touched(getSessionController().setFader(deck, value)),
  pitchDip: (deck: DeckTarget, rate: number | null): boolean => touched(getSessionController().pitchDip(deck, rate)),
  brake: (deck: DeckTarget, on: boolean, seconds?: number): boolean => touched(getSessionController().brake(deck, on, seconds)),
  scratchStart: (deck: DeckTarget): boolean => touched(getSessionController().scratchStart(deck)),
  scratchMove: (deck: DeckTarget, deltaBeats: number): boolean => getSessionController().scratchMove(deck, deltaBeats),
  scratchEnd: (deck: DeckTarget): boolean => getSessionController().scratchEnd(deck),
  loopRoll: (deck: DeckTarget, beats: number | null): boolean => touched(getSessionController().loopRoll(deck, beats)),
} as const

// --- non-reactive reads, for animation frames -----------------------------------

/** Master beat leaving the loudspeakers right now (output latency compensated). 0 unless playing. */
export function sessionNow(): number {
  return controller?.getNowMasterBeat() ?? 0
}

/** Master beat of the scheduling clock: the "now" that locking and move edits are measured against. */
export function sessionClock(): number {
  return controller?.getClockMasterBeat() ?? 0
}

/** Exact lock state of the upcoming play right now (the store's `lock` is the same, rounded to whole beats). */
export function sessionLock(): LockInfo | null {
  return controller?.getLock() ?? null
}

/** Live state of a deck: position, held effect, automation gains, and the band meters when asked for. */
export function deckLive(deck: DeckTarget, options?: { meters?: boolean }): DeckState | undefined {
  return controller?.getDeckState(deck, options)
}

/** RMS level of the master output, linear. */
export function masterLevel(): number {
  return controller?.getMasterLevel() ?? 0
}

/** What the open audio output reports (sample rate, latency, sink); null until the output has been opened. */
export function outputFacts(): (OutputFacts & { sinkId: string }) | null {
  return engine?.getOutputFacts() ?? null
}

/** Bytes of stretched audio held ready for decks that are not playing yet; for the memory measurements. */
export function preparedBytes(): number {
  return engine?.preparedBytes ?? 0
}

/** Every buffer of audio the engine holds, by owner (debug only: the memory probe asks); null before the engine exists. */
export function engineMemorySnapshot(): EngineMemorySnapshot | null {
  return engine?.memorySnapshot() ?? null
}

/** Smoke runs: why the app's engine saw its audio-memory ledger go over the limit, or null (see `MixEngine.budgetViolation`). */
export function engineBudgetViolation(): string | null {
  return engine?.budgetViolation ?? null
}

// --- lookups ------------------------------------------------------------------

export interface PlayContext {
  play: Play
  /** Undefined if the record was deleted from the library while it is on the timeline. */
  record: SelectorRecord | undefined
  analysis: RecordAnalysis | null
  /** Sections, prime structure and insights (README 8e); null without a record. */
  structure: RecordStructure | null
  /** Null until it has been loaded; the store asks for it as soon as the play is planned. */
  waveform: WaveformData | null
}

const structures = new WeakMap<SelectorRecord, { analysis: RecordAnalysis | null; structure: RecordStructure }>()

/** The record's structure against its analysis, computed once per (record, analysis) pair. */
export function structureOf(record: SelectorRecord, analysis: RecordAnalysis | null): RecordStructure {
  const cached = structures.get(record)
  if (cached && cached.analysis === analysis) return cached.structure
  const structure = analyzeStructure(record.prep, analysis?.beatCount ?? 0, analysis ?? undefined)
  structures.set(record, { analysis, structure })
  return structure
}

/** The analysis a play should be drawn with: the cache, or what the plan was made with if the cache has moved on. */
export function analysisForRecord(recordId: RecordId): RecordAnalysis | null {
  return getAnalysisCached(recordId) ?? controller?.getPinnedAnalysis(recordId) ?? null
}

/** Everything known about one play, read now. Use `usePlayContext` in components. */
export function getPlayContext(playId: PlayId | null | undefined): PlayContext | null {
  if (!playId) return null
  const play = useSession.getState().session.plays.find((p) => p.id === playId)
  if (!play) return null
  const record = useLibrary.getState().library.records.find((r) => r.id === play.recordId)
  const analysis = analysisForRecord(play.recordId)
  return {
    play,
    record,
    analysis,
    structure: record ? structureOf(record, analysis) : null,
    waveform: getWaveformCached(play.recordId),
  }
}

/**
 * Reactive `getPlayContext`: re-renders when the play, its record, or its
 * cached analysis or waveform changes.
 */
export function usePlayContext(playId: PlayId | null | undefined): PlayContext | null {
  const play = useSession((state) => (playId ? state.session.plays.find((p) => p.id === playId) : undefined))
  const record = useLibrary((state) => (play ? state.library.records.find((r) => r.id === play.recordId) : undefined))
  // The caches are plain maps; their revision is what tells React they changed.
  useAnalysis((state) => state.revision)
  if (!play) return null
  const analysis = analysisForRecord(play.recordId)
  return {
    play,
    record,
    analysis,
    structure: record ? structureOf(record, analysis) : null,
    waveform: getWaveformCached(play.recordId),
  }
}
