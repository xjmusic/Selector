/**
 * Analysis of records (README 8e, 9d, 9g): runs the dsp worker over a
 * record's audio, stores the result through the bridge, and keeps what the
 * session planner and the screens need in memory.
 *
 * - `analyzeRecordNow` / `refreshForGrid` / `ensureAnalyzed` do the work;
 * - `useAnalysis` exposes per-record progress to React;
 * - `getAnalysisCached` / `getWaveformCached` are synchronous reads (the
 *   planner needs a synchronous lookup), filled by `loadAnalysis` / `loadWaveform`;
 * - `startBackgroundAnalysis` analyses newly acquired records one at a time,
 *   and `useAnalysisQueue` says how far along that is.
 */
import { create } from 'zustand'
import { gridKey } from '@shared/grid'
import { ANALYSIS_VERSION } from '@shared/types'
import type { BeatGrid, GridSuggestion, RecordAnalysis, RecordId, SelectorRecord, WaveformData } from '@shared/types'
import type { AnalysisStage } from '@dsp/analyze'
import { useLibrary } from '../state/library'
import { TaggedLru, analysisAttemptKey, analysisNeedOf } from './analysisCache'
import { decodesOnPlatform, getDecodeSampleRate, loadRecordAudio, recordDecodeKey, type LoadedAudio } from './decode'
import { decoderFactsOf } from './decoderClient'
import { sharedAudioMemory } from '../engine/audioMemory'
import { estimatePreparationBytes, megabytesText } from '../engine/memoryBudget'
import { getDspClient } from './dspClient'

export type AnalysisPhase = 'queued' | 'decoding' | 'analysing' | 'saving' | 'done' | 'error'

export interface AnalysisJobState {
  phase: AnalysisPhase
  /** 0..1 across the whole job. */
  progress: number
  /** Which part of the analysis is running, while `phase` is `analysing`. */
  stage?: AnalysisStage
  error?: string
}

interface AnalysisStore {
  /** Latest job per record. Entries stay after `done` / `error` until the record goes away. */
  jobs: Record<RecordId, AnalysisJobState>
  /** Bumped whenever a cached analysis or waveform changes, so components reading the caches re-render. */
  revision: number
}

export const useAnalysis = create<AnalysisStore>(() => ({ jobs: {}, revision: 0 }))

/**
 * Progress of the background queue through the current batch. A batch starts
 * when the queue finds work after being idle and ends when it runs dry, so
 * "4 of 13" counts the folder that was just imported and not the whole library.
 */
export interface AnalysisQueueState {
  /** False under the automated smoke test, where nothing is analysed unasked: nothing is "queued" then. */
  active: boolean
  /** The record being analysed, if any. */
  currentId: RecordId | null
  /** Records finished (or given up on) in this batch. */
  done: number
  /** Records in this batch: finished, in hand and waiting. */
  total: number
}

export const useAnalysisQueue = create<AnalysisQueueState>(() => ({ active: false, currentId: null, done: 0, total: 0 }))

function setJob(recordId: RecordId, job: AnalysisJobState): void {
  useAnalysis.setState((state) => ({ jobs: { ...state.jobs, [recordId]: job } }))
}

const bumpRevision = (): void => useAnalysis.setState((state) => ({ revision: state.revision + 1 }))
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const recordOf = (recordId: RecordId): SelectorRecord | undefined => useLibrary.getState().library.records.find((r) => r.id === recordId)

// --- caches -----------------------------------------------------------------

/** Analyses are small (a few numbers per beat); a whole evening's collection fits. */
const analyses = new TaggedLru<RecordAnalysis>(512)
/** Waveforms are ~100 bytes per second and band; only the records on screen or on deck are needed. */
const waveforms = new TaggedLru<WaveformData>(48)
const analysisLoads = new Map<RecordId, Promise<RecordAnalysis | null>>()
const waveformLoads = new Map<RecordId, Promise<WaveformData | null>>()

const analysisTag = (record: SelectorRecord | undefined): string => record?.analysisKey ?? ''
const waveformTag = (record: SelectorRecord | undefined): string => `${record?.audio?.importedAt ?? ''}`

/** The cached analysis of a record if it is in memory and still current, else null. Never touches the disk. */
export function getAnalysisCached(recordId: RecordId): RecordAnalysis | null {
  const record = recordOf(recordId)
  if (!record?.analysisKey) return null
  return analyses.get(recordId, analysisTag(record)) ?? null
}

export function getWaveformCached(recordId: RecordId): WaveformData | null {
  const record = recordOf(recordId)
  if (!record?.audio) return null
  return waveforms.get(recordId, waveformTag(record)) ?? null
}

/** The stored analysis of a record (memory first, then the library); null when it has none. */
export function loadAnalysis(recordId: RecordId): Promise<RecordAnalysis | null> {
  const cached = getAnalysisCached(recordId)
  if (cached) return Promise.resolve(cached)
  const record = recordOf(recordId)
  if (record && !record.analysisKey) return Promise.resolve(null)
  let pending = analysisLoads.get(recordId)
  if (!pending) {
    const tagAtStart = analysisTag(record)
    pending = window.selector.library
      .getAnalysis(recordId)
      .then((analysis) => {
        // If the record was re-analysed while this read was in flight, what came back may already be stale.
        if (analysis && analysisTag(recordOf(recordId)) === tagAtStart && tagAtStart !== '') {
          analyses.set(recordId, tagAtStart, analysis)
          bumpRevision()
        }
        return analysis
      })
      .finally(() => analysisLoads.delete(recordId))
    analysisLoads.set(recordId, pending)
  }
  return pending
}

/** Loads the analyses of many records into the cache, e.g. a playlist before a session starts. */
export async function loadAnalyses(recordIds: readonly RecordId[]): Promise<void> {
  await Promise.all(recordIds.map((id) => loadAnalysis(id).catch(() => null)))
}

export function loadWaveform(recordId: RecordId): Promise<WaveformData | null> {
  const cached = getWaveformCached(recordId)
  if (cached) return Promise.resolve(cached)
  const record = recordOf(recordId)
  if (record && !record.audio) return Promise.resolve(null)
  let pending = waveformLoads.get(recordId)
  if (!pending) {
    const tagAtStart = waveformTag(record)
    pending = window.selector.library
      .getWaveform(recordId)
      .then((waveform) => {
        if (waveform && waveformTag(recordOf(recordId)) === tagAtStart && tagAtStart !== '') {
          waveforms.set(recordId, tagAtStart, waveform)
          bumpRevision()
        }
        return waveform
      })
      .finally(() => waveformLoads.delete(recordId))
    waveformLoads.set(recordId, pending)
  }
  return pending
}

/** Drops cache entries (and finished job states) whose record changed underneath them or is gone. */
function reconcile(records: readonly SelectorRecord[]): void {
  const byId = new Map(records.map((record) => [record.id, record]))
  let changed = false
  for (const id of analyses.keys()) {
    if (analyses.tagOf(id) !== analysisTag(byId.get(id))) {
      analyses.delete(id)
      changed = true
    }
  }
  for (const id of waveforms.keys()) {
    const record = byId.get(id)
    if (!record?.audio || waveforms.tagOf(id) !== waveformTag(record)) {
      waveforms.delete(id)
      changed = true
    }
  }
  const { jobs } = useAnalysis.getState()
  const gone = Object.keys(jobs).filter((id) => !byId.has(id))
  if (gone.length > 0) {
    const kept = { ...jobs }
    for (const id of gone) delete kept[id]
    useAnalysis.setState({ jobs: kept })
  }
  if (changed) bumpRevision()
}

let reconciling = false
function watchLibrary(): void {
  if (reconciling) return
  reconciling = true
  let previous = useLibrary.getState().library.records
  useLibrary.subscribe((state) => {
    if (state.library.records === previous) return
    previous = state.library.records
    reconcile(previous)
  })
}

// --- decoded audio, kept briefly --------------------------------------------

/**
 * Nudging a grid re-reads the same file again and again; the last decoded
 * record is kept for a short while so only the first nudge pays for decoding.
 */
const DECODED_KEEP_MS = 45_000
let decoded: { key: string; audio: LoadedAudio } | null = null
let decodedTimer: ReturnType<typeof setTimeout> | undefined

/** The kept record's entry in the audio-memory ledger (engine/memoryBudget.ts). */
export const KEPT_ENTRY = 'analysis:kept'

/**
 * Lets go of the decoded record kept for grid nudges (about 160 MB for seven
 * minutes of audio). Called when a session starts: its memory is needed for
 * the decks, and nobody nudges a grid in that moment. Also what the ledger asks
 * for first when a deck needs room.
 */
export function releaseDecodedAudio(): void {
  decoded = null
  if (decodedTimer !== undefined) clearTimeout(decodedTimer)
  decodedTimer = undefined
  sharedAudioMemory().release(KEPT_ENTRY)
}

let roomMakerInstalled = false
/** The kept record is a cache: it is let go before a deck waits for memory (it is nobody's audio but a nudge's). */
function installRoomMaker(): void {
  if (roomMakerInstalled) return
  roomMakerInstalled = true
  const ledger = sharedAudioMemory()
  ledger.addRoomMaker(() => {
    const freed = ledger.bytesOf(KEPT_ENTRY)
    if (freed === 0) return 0
    releaseDecodedAudio()
    ledger.noteEviction()
    ledger.log('Let go of the record kept for grid nudges in Prepare: the set needed the memory.')
    return freed
  })
}

/** Decodes for analysis in flight (debug only: the memory probe reports them, since the decoder's memory is invisible). */
let decodesInFlight = 0

/** Bytes of the decoded record kept for grid nudges, 0 when none is (debug only: the memory measurements ask). */
export function decodedAudioBytes(): number {
  return decoded ? decoded.audio.channels.reduce((total, channel) => total + channel.byteLength, 0) : 0
}

/** True while the analysis service is decoding a file (debug only: the memory measurements ask). */
export function isDecodingForAnalysis(): boolean {
  return decodesInFlight > 0
}

let analysisDecodes = 0

/**
 * Decodes a record for the analysis, in its turn at the renderer's one heavy-audio slot: after any deck being
 * prepared for a set and after Prepare's audition, never at the same time as either (step 1 of issue #16 measured
 * two whole-file decodes at once as the renderer's worst moment). Only the decode holds the slot; what the analysis
 * worker does with the result afterwards does not (step 8 of the issue moves that under the ledger).
 */
async function decodeForAnalysis(record: SelectorRecord): Promise<LoadedAudio> {
  installRoomMaker()
  const ledger = sharedAudioMemory()
  const facts = record.audio
  const platformDecode = decodesOnPlatform(facts?.format, recordDecodeKey(record.id, facts?.importedAt))
  const estimate = estimatePreparationBytes({
    fileBytes: facts?.sizeBytes ?? 0,
    ...(facts?.durationSec ? { durationSec: facts.durationSec } : {}),
    // The streaming decoder (MP3) decodes at the file's rate, Chromium's at the decode rate.
    decodedRate: platformDecode || !facts?.sampleRate ? Math.max(getDecodeSampleRate(), facts?.sampleRate ?? 0) : facts.sampleRate,
    channels: facts?.channels ?? 2,
    spanStartSec: 0,
    ratio: 1,
  })
  const id = `analysis:decode:${++analysisDecodes}`
  const admission = await ledger.admit({
    entry: { id, kind: 'analysis', bytes: estimate.decodeStageBytes, recordId: record.id, title: record.title },
    priority: 'analysis',
    platformDecode,
    // With no deck on a worklet no set is playing, and nothing that is held will go by itself: a record too long
    // for the budget (an hour-long mix on the low tier) is decoded over it rather than never. During a set it waits.
    mayExceed: () => ledger.bytesOfKind('deck') === 0,
  })
  try {
    const audio = await loadRecordAudio(record.id, record.audio?.importedAt, record.title, { priority: 'analysis', ...decoderFactsOf(facts) })
    // A file the streaming decoder refused went to Chromium's decoder, which the admission did not expect: counted.
    if (audio.fallback && !platformDecode) ledger.countPlatformDecode()
    return audio
  } finally {
    admission.done()
    ledger.release(id)
  }
}

async function decodedAudioOf(record: SelectorRecord): Promise<LoadedAudio> {
  const key = `${record.id}|${record.audio?.importedAt ?? ''}`
  if (decoded?.key !== key) {
    releaseDecodedAudio()
    let audio: LoadedAudio
    decodesInFlight++
    try {
      audio = await decodeForAnalysis(record)
    } finally {
      decodesInFlight--
    }
    // The copy kept for nudges is a cache, so it is kept only where it fits the budget. On the low tier a whole
    // ten-minute record (about 230 MB of Float32) is larger than the whole limit; keeping it anyway put the ledger
    // over its limit (found by the nightly memory job on a 7 GB macOS runner, issue #16 step 9). Each nudge then
    // decodes again, in the helper, which is slower but holds nothing.
    const bytes = audio.channels.reduce((total, channel) => total + channel.byteLength, 0)
    const ledger = sharedAudioMemory()
    if (!ledger.fits(bytes)) {
      ledger.log(`Not keeping "${record.title}" decoded for grid nudges: ${megabytesText(bytes)} does not fit the audio-memory budget.`)
      return audio
    }
    decoded = { key, audio }
    ledger.add({ id: KEPT_ENTRY, kind: 'analysis', bytes, recordId: record.id, title: record.title })
  }
  if (decodedTimer !== undefined) clearTimeout(decodedTimer)
  decodedTimer = setTimeout(() => {
    decoded = null
    decodedTimer = undefined
    sharedAudioMemory().release(KEPT_ENTRY)
  }, DECODED_KEEP_MS)
  return decoded.audio
}

// --- doing the work ---------------------------------------------------------

const inFlight = new Map<string, Promise<RecordAnalysis>>()

function requireRecord(recordId: RecordId): SelectorRecord {
  const record = recordOf(recordId)
  if (!record) throw new Error(`Record ${recordId} is not in the library.`)
  if (!record.audio) throw new Error(`"${record.title}" has no audio file to analyse.`)
  return record
}

/**
 * Thrown when a result was computed from audio the record no longer has. Not a
 * failure of the record: the replaced file's result is dropped, and the new
 * file gets its own run (its flight key differs, see `audioIdOf`).
 */
class SupersededAudioError extends Error {
  constructor(title: string) {
    super(`The audio of "${title}" was replaced while it was being analysed; the result for the old file was discarded.`)
    this.name = 'SupersededAudioError'
  }
}

/** Identity of the audio file a run works on; part of every flight key so a run on replaced audio is never joined. */
const audioIdOf = (record: SelectorRecord | undefined): string => record?.audio?.importedAt ?? ''

/**
 * Saves what a run computed. `source` is the record as it was when the run
 * decoded its audio: an analysis takes seconds, and if the audio was replaced
 * in the meantime the result must not land on the new file. The check here
 * saves the round trips; main repeats it inside its queued mutation (the
 * third argument of the three calls), which is the one that cannot be raced.
 */
async function store(source: SelectorRecord, analysis: RecordAnalysis, waveform: WaveformData | undefined, audio: LoadedAudio): Promise<void> {
  const api = window.selector.library
  const recordId = source.id
  const importedAt = source.audio?.importedAt
  const before = recordOf(recordId)
  if (before?.audio?.importedAt !== importedAt) throw new SupersededAudioError(source.title)
  try {
    if (
      before?.audio &&
      (before.audio.durationSec !== audio.durationSec || before.audio.sampleRate !== audio.sampleRate || before.audio.channels !== audio.channels.length)
    ) {
      await api.setAudioInfo(recordId, { durationSec: audio.durationSec, sampleRate: audio.sampleRate, channels: audio.channels.length }, importedAt)
    }
    if (waveform) {
      await api.saveWaveform(recordId, waveform, importedAt)
    }
    const saved = await api.saveAnalysis(recordId, analysis, importedAt)
    analyses.set(recordId, analysisTag(saved), analysis)
    if (waveform) waveforms.set(recordId, waveformTag(saved), waveform)
    bumpRevision()
  } catch (error) {
    // Main refused because the audio changed between the check above and its own; the store here may not know yet.
    const now = recordOf(recordId)
    if (now && now.audio?.importedAt !== importedAt) throw new SupersededAudioError(source.title)
    throw error
  }
}

function run(recordId: RecordId, flightKey: string, work: (record: SelectorRecord) => Promise<RecordAnalysis>): Promise<RecordAnalysis> {
  const existing = inFlight.get(flightKey)
  if (existing) return existing
  watchLibrary()
  const promise = (async () => {
    try {
      const record = requireRecord(recordId)
      const analysis = await work(record)
      setJob(recordId, { phase: 'done', progress: 1 })
      return analysis
    } catch (error) {
      if (error instanceof SupersededAudioError) {
        // Nothing went wrong with the record as it is now. If a run on its new audio is under way the job state
        // is that run's to write; otherwise the entry is cleared so the record reads as "not analysed yet".
        const prefix = `${recordId}|`
        const othersRunning = [...inFlight.keys()].some((key) => key !== flightKey && key.startsWith(prefix))
        if (!othersRunning) {
          useAnalysis.setState((state) => {
            const jobs = { ...state.jobs }
            delete jobs[recordId]
            return { jobs }
          })
        }
      } else {
        setJob(recordId, { phase: 'error', progress: 0, error: messageOf(error) })
      }
      throw error
    } finally {
      inFlight.delete(flightKey)
    }
  })()
  inFlight.set(flightKey, promise)
  return promise
}

/**
 * Full analysis of a record's audio, saved to the library (analysis, waveform,
 * audio facts). Uses `options.grid`, else the grid set on the record, else the
 * grid the analysis detects. Concurrent calls for the same record and grid share one run.
 */
export function analyzeRecordNow(recordId: RecordId, options: { grid?: BeatGrid } = {}): Promise<RecordAnalysis> {
  const requested = options.grid ?? recordOf(recordId)?.prep.grid
  return run(recordId, `${recordId}|${audioIdOf(recordOf(recordId))}|full|${requested ? gridKey(requested) : 'auto'}`, async (record) => {
    setJob(recordId, { phase: 'decoding', progress: 0 })
    const audio = await decodedAudioOf(record)
    setJob(recordId, { phase: 'analysing', progress: 0.1 })
    const { analysis, waveform } = await getDspClient().analyze(
      { recordId, channels: audio.channels, sampleRate: audio.sampleRate, ...(requested ? { grid: requested } : {}), ...hintOf(record) },
      { onProgress: (fraction, stage) => setJob(recordId, { phase: 'analysing', progress: 0.1 + 0.8 * fraction, ...(stage ? { stage } : {}) }) },
    )
    setJob(recordId, { phase: 'saving', progress: 0.92 })
    await store(record, analysis, waveform, audio)
    return analysis
  })
}

/** The tag tempo the detector may use to choose between related readings of the pulse. */
const hintOf = (record: SelectorRecord): { hintBpm?: number } => {
  // Serato's grid is a tempo a DJ has played the record at; the plain BPM tag is whatever some tool wrote.
  const bpm = record.serato?.bpm ?? record.tagHints?.bpm
  return bpm !== undefined ? { hintBpm: bpm } : {}
}

/**
 * Where the beats fall for a tempo the human chose (typed, or taken from the tags): the grid at that BPM whose
 * first beat sits on the record's attacks. Not saved: the caller puts it on the record as an edit.
 */
export async function phaseFor(recordId: RecordId, bpm: number): Promise<GridSuggestion> {
  const record = recordOf(recordId)
  if (!record) throw new Error('The record is no longer in the library.')
  const audio = await decodedAudioOf(record)
  return getDspClient().phase({ channels: audio.channels, sampleRate: audio.sampleRate, bpm })
}

/**
 * The cheap path after the grid moved: recomputes only what depends on the
 * grid (beat count, per-beat energies, low pattern) and keeps key, loudness,
 * bands and waveform. Falls back to a full analysis when there is nothing current to build on.
 */
export function refreshForGrid(recordId: RecordId, grid: BeatGrid): Promise<RecordAnalysis> {
  return run(recordId, `${recordId}|${audioIdOf(recordOf(recordId))}|grid|${gridKey(grid)}`, async (record) => {
    const base = getAnalysisCached(recordId) ?? (await window.selector.library.getAnalysis(recordId))
    if (!base || base.version !== ANALYSIS_VERSION) {
      // The outer run owns this record's job state; do the full work inline rather than through a second run.
      setJob(recordId, { phase: 'decoding', progress: 0 })
      const audio = await decodedAudioOf(record)
      setJob(recordId, { phase: 'analysing', progress: 0.1 })
      const full = await getDspClient().analyze(
        { recordId, channels: audio.channels, sampleRate: audio.sampleRate, grid, ...hintOf(record) },
        { onProgress: (fraction, stage) => setJob(recordId, { phase: 'analysing', progress: 0.1 + 0.8 * fraction, ...(stage ? { stage } : {}) }) },
      )
      setJob(recordId, { phase: 'saving', progress: 0.92 })
      await store(record, full.analysis, full.waveform, audio)
      return full.analysis
    }
    if (base.gridKey === gridKey(grid) && record.analysisKey && analysisNeedOf({ ...record, prep: { ...record.prep, grid } }) === 'none') return base
    setJob(recordId, { phase: 'decoding', progress: 0 })
    const audio = await decodedAudioOf(record)
    setJob(recordId, { phase: 'analysing', progress: 0.3 })
    const analysis = await getDspClient().refresh({ analysis: base, channels: audio.channels, sampleRate: audio.sampleRate, grid })
    setJob(recordId, { phase: 'saving', progress: 0.9 })
    await store(record, analysis, undefined, audio)
    return analysis
  })
}

/**
 * Makes sure the record's cached analysis is current for its grid, doing as
 * little as possible: nothing, the grid-only refresh, or the full analysis.
 * Resolves to the current analysis, or null for a record without audio.
 */
export async function ensureAnalyzed(record: SelectorRecord): Promise<RecordAnalysis | null> {
  const need = analysisNeedOf(record)
  if (!record.audio) return null
  if (need === 'none') return loadAnalysis(record.id)
  if (need === 'grid' && record.prep.grid) return refreshForGrid(record.id, record.prep.grid)
  return analyzeRecordNow(record.id)
}

// --- background queue -------------------------------------------------------

let backgroundStarted = false
let backgroundPauses = 0
let backgroundBusy = false
/** Records whose last automatic attempt failed, by attempt identity: not retried until the audio or grid changes. */
const failedAttempts = new Map<RecordId, string>()

/**
 * A failure that was written to the library (`analysisError`) keeps the record
 * out of the queue across restarts: a file the decoder cannot read is not going
 * to read better tomorrow, and retrying it at every launch would stall the
 * queue in front of everything behind it. "Try again" clears it.
 */
const failedForGood = (record: SelectorRecord): boolean => record.analysisError !== undefined && record.analysisError.audioImportedAt === record.audio?.importedAt

/** Its file was left where the DJ keeps it and cannot be read right now (issue #13): nothing to analyse until it is back. */
const audioUnavailable = (recordId: RecordId): boolean => useLibrary.getState().library.audioStatus?.[recordId] !== undefined

const waitsForBackground = (record: SelectorRecord): boolean =>
  analysisNeedOf(record) !== 'none' && !failedForGood(record) && failedAttempts.get(record.id) !== analysisAttemptKey(record) && !audioUnavailable(record.id)

/** Whether the background queue will get to this record by itself. For the "Queued" label of a row. */
export function isQueuedForAnalysis(record: SelectorRecord): boolean {
  return useAnalysisQueue.getState().active && waitsForBackground(record)
}

function nextBackgroundRecord(): SelectorRecord | undefined {
  return useLibrary.getState().library.records.find(waitsForBackground)
}

let batchDone = 0
function publishQueue(currentId: RecordId | null): void {
  const waiting = useLibrary.getState().library.records.filter(waitsForBackground).length
  if (waiting === 0 && currentId === null) batchDone = 0
  const next: AnalysisQueueState = { active: backgroundStarted, currentId, done: batchDone, total: batchDone + waiting }
  const now = useAnalysisQueue.getState()
  if (now.active !== next.active || now.currentId !== next.currentId || now.done !== next.done || now.total !== next.total) useAnalysisQueue.setState(next)
}

async function pumpBackground(): Promise<void> {
  if (backgroundBusy || backgroundPauses > 0 || !backgroundStarted) return
  backgroundBusy = true
  try {
    for (;;) {
      if (backgroundPauses > 0) break
      const record = nextBackgroundRecord()
      if (!record) break
      const attempt = analysisAttemptKey(record)
      publishQueue(record.id)
      if (!useAnalysis.getState().jobs[record.id] || useAnalysis.getState().jobs[record.id].phase === 'done') {
        setJob(record.id, { phase: 'queued', progress: 0 })
      }
      try {
        await ensureAnalyzed(record)
        // The record in the store is replaced by the library-changed event; if that has not landed yet
        // the same record would be picked again, so wait for the store to catch up.
        await waitFor(() => {
          const current = recordOf(record.id)
          return !current || analysisNeedOf(current) === 'none' || analysisAttemptKey(current) !== attempt
        })
      } catch (error) {
        // The error is on the record's job state for the UI; one automatic attempt per audio file and grid is enough.
        failedAttempts.set(record.id, attempt)
        // A file left in place whose drive was pulled, or that was moved, mid-read: that is not a file that cannot be
        // read. Nothing is written down, and the record is tried again when the file is back.
        if (record.audio?.storage === 'referenced') {
          const snapshot = await window.selector.library.refreshAudio().catch(() => null)
          if (snapshot?.audioStatus?.[record.id] !== undefined) {
            useLibrary.getState().setLibrary(snapshot)
            failedAttempts.delete(record.id)
            setJob(record.id, { phase: 'done', progress: 1 })
            batchDone += 1
            continue
          }
        }
        // Written down so the row still says why after a restart. Not for a result that was merely overtaken by new
        // audio, and best effort: main refuses it if the audio changed meanwhile, which is the right outcome too.
        if (!(error instanceof SupersededAudioError) && recordOf(record.id)?.audio?.importedAt === record.audio?.importedAt) {
          await window.selector.library.setAnalysisFailure(record.id, messageOf(error), record.audio?.importedAt).catch(() => undefined)
        }
      }
      batchDone += 1
    }
  } finally {
    backgroundBusy = false
    publishQueue(null)
  }
}

/**
 * Forgets that a record's analysis failed and puts it back in the queue: the
 * "Try again" of a row that says "Can't read file".
 */
export async function retryAnalysis(recordId: RecordId): Promise<void> {
  failedAttempts.delete(recordId)
  useAnalysis.setState((state) => {
    if (state.jobs[recordId]?.phase !== 'error') return state
    const jobs = { ...state.jobs }
    delete jobs[recordId]
    return { jobs }
  })
  if (recordOf(recordId)?.analysisError) await window.selector.library.setAnalysisFailure(recordId, null)
  // Without the background queue (the smoke run) the retry is done here and now.
  if (!backgroundStarted) {
    const record = recordOf(recordId)
    if (record) await ensureAnalyzed(record)
    return
  }
  publishQueue(useAnalysisQueue.getState().currentId)
  void pumpBackground()
}

function waitFor(done: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise<void>((resolve) => {
    const deadline = Date.now() + timeoutMs
    const tick = (): void => {
      if (done() || Date.now() > deadline) resolve()
      else setTimeout(tick, 30)
    }
    tick()
  })
}

/**
 * Starts analysing records as they acquire audio (and re-analysing them when
 * their grid changes), one at a time, for as long as the app runs. Idempotent.
 * Does nothing under the automated smoke test, which drives the library itself.
 */
export function startBackgroundAnalysis(): void {
  if (backgroundStarted) return
  backgroundStarted = true
  void useLibrary
    .getState()
    .init()
    .then(() => {
      if (useLibrary.getState().appInfo?.smoke) {
        backgroundStarted = false
        return
      }
      watchLibrary()
      useLibrary.subscribe((state, previous) => {
        if (state.library.records === previous.library.records) return
        // Records that arrive while a batch is running join it: "4 of 13" becomes "4 of 20".
        publishQueue(useAnalysisQueue.getState().currentId)
        void pumpBackground()
      })
      publishQueue(null)
      void pumpBackground()
    })
    .catch(() => {
      backgroundStarted = false
    })
}

/**
 * Holds the background queue (the job in flight still finishes) until the
 * returned function is called. For flows that import and analyse records
 * themselves and must not race the queue for them.
 */
export function pauseBackgroundAnalysis(): () => void {
  backgroundPauses += 1
  let resumed = false
  return () => {
    if (resumed) return
    resumed = true
    backgroundPauses -= 1
    void pumpBackground()
  }
}
