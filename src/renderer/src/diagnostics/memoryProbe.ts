/**
 * The memory probe: what scripts/verify-memory.mjs drives and reads over the DevTools protocol.
 *
 * Installed only when the main process says so (`AppInfo.memoryProbe`, set by SELECTOR_MEMORY_PROBE=1 on a throwaway
 * SELECTOR_USER_DATA), and loaded as a chunk of its own, so a normal run neither evaluates nor pays for any of it.
 *
 * Sampling runs here, in the page, rather than one DevTools round trip per sample: each `diagnostics.getMemory()`
 * is paired with the engine's breakdown taken at the same moment, which is what lets the report say what the
 * renderer held at its peak. The page's own thread being busy delays a sample; the report shows the largest gap.
 *
 * The session is driven through the same actions the Perform screen's buttons call (`sessionActions`), and the
 * structure is accepted the way "Accept suggestions" saves it (`refreshForGrid`, then `savePrep`), so what is
 * measured is the app's own code path, not a stand-in for it.
 */
import { decodedAudioBytes, isDecodingForAnalysis, refreshForGrid, releaseDecodedAudio } from '../audio/analysisService'
import { chooseCueDevice, cueCandidates, refreshOutputDevices, useOutputDevices } from '../audio/outputDevices'
import { sharedAudioMemory } from '../engine/audioMemory'
import type { AudioMemorySnapshot } from '../engine/memoryBudget'
import type { EngineMemorySnapshot } from '../engine/MixEngine'
import { compareHelperWithRenderer, type GoldenResult } from '../audio/decoderGolden'
import { auditionBytes, isAuditionDecoding } from '../prepare/audition'
import { runWorkletBench, type WorkletBenchOptions, type WorkletBenchResult } from './workletBench'
import { engineMemorySnapshot, getSessionController, sessionActions, useSession } from '../session/store'
import { useLibrary } from '../state/library'
import { useNav, type Screen } from '../state/nav'
import type { DeviceRateResult, GoldenResult as StreamGoldenResult } from '../audio/streamGolden'
import type { AudioFormat, BeatGrid, MarkerKind, ProcessMemorySample, RecordId } from '@shared/types'

/** Everything the probe knows about memory at one moment. */
export interface ProbeSample {
  /** Main-process clock of the metrics (`ProcessMemorySample.atMs`). */
  atMs: number
  /** The app window's renderer: where the engine, its workers and the AudioWorklet live. */
  renderer: { privateBytes?: number; workingSetBytes: number } | null
  /** Sums over every process of the app. */
  all: { privateBytes?: number; workingSetBytes: number }
  /** Per process type ('Browser', 'GPU', 'Utility: <service>', 'Decoder helper', 'Tab' for other windows). */
  others: Record<string, { privateBytes?: number; workingSetBytes: number }>
  /**
   * The decode helpers (issue #16, step 4b) at this moment, summed (one runs at a time; an idle one may be waiting),
   * with their pids; null when there is none.
   */
  helpers: { privateBytes?: number; workingSetBytes: number; pids: number[] } | null
  /** The app window's renderer pid. */
  appPid: number | null
  /** A pid that is both the app window's and a helper's: Chromium put a helper in the app's process. Never expected. */
  sharedPid?: boolean
  engine: EngineMemorySnapshot | null
  analysisDecodedBytes: number
  auditionBytes: number
  /** Decodes outside the engine in flight: Chromium's working memory for them is in the renderer but nowhere to be seen. */
  decodingElsewhere: { analysis: boolean; audition: boolean }
  session: {
    status: string
    currentPlayId: string | null
    upcomingPlayId: string | null
    outgoingPlayId: string | null
    alert: string | null
    /** The upcoming record is locked in (README 10), and the state of its deck: whether it was ready in time. */
    locked: boolean
    upcomingDeck: string | null
  }
  /** The audio-memory ledger (engine/memoryBudget.ts), without its entries. */
  ledger: Omit<AudioMemorySnapshot, 'entries'>
  screen: Screen
}

/** A labelled record of the reference crate, as scripts/gen-fixture.mjs --long writes it to truth.json. */
export interface ProbeStructure {
  recordId: RecordId
  grid: BeatGrid
  markers: { beat: number; kind: MarkerKind; label?: string }[]
  primeDropBeat: number
}

export interface MemoryProbe {
  /** The breakdown right now, without the process figures. */
  snapshot(): Pick<ProbeSample, 'engine' | 'analysisDecodedBytes' | 'auditionBytes' | 'decodingElsewhere' | 'ledger'>
  startSampling(intervalMs: number): void
  stopSampling(): void
  /** Samples taken since the last drain (oldest first), and forgets them. */
  drain(): ProbeSample[]
  /** Lets go of the decoded record the analysis keeps for grid nudges, as a session start does. */
  releaseDecoded(): void
  /** Accepts the ground-truth structure of each record and confirms it; one line per record that could not be. */
  acceptStructure(records: ProbeStructure[]): Promise<string[]>
  start(playlistId: string): Promise<{ ok: boolean; reason?: string }>
  reroll(): { ok: boolean; reason?: string }
  stop(): void
  /** The session as the Perform screen shows it, in brief. */
  session(): ProbeSample['session'] & { plays: number; log: string[] }
  /** Output devices, and the ones that could be a cue output. */
  outputs(): Promise<{ devices: string[]; cueCandidates: string[]; mainSinkId: string }>
  /** Chooses the cue output by label (null: none). */
  setCue(label: string | null): Promise<boolean>
  go(screen: Screen, recordId?: RecordId): void
  /**
   * The streaming decoder's golden test (scripts/verify-decode.mjs) on a file the script sends as base64: decoded
   * through the demuxer and WebCodecs and through Chromium's `decodeAudioData`, then compared (audio/streamGolden.ts).
   */
  decodeGolden(base64: string, format: AudioFormat, windows?: number): Promise<StreamGoldenResult & { failures: string[] }>
  /**
   * What a deck plays of the file since 0.1.3 (streamed at its own rate, read by the deck's interpolator at
   * `deviceRate`) against what it played before (Chromium's decoder at `deviceRate`): audio/streamGolden.ts.
   */
  deviceRateGolden(base64: string, format: AudioFormat, deviceRate?: number): Promise<DeviceRateResult & { failures: string[] }>
  /**
   * The decode helper's golden check (issue #16, step 4b) on each record: decoded and prepared in the helper and in
   * this window at the output device's rate, compared by SHA-256.
   */
  golden(recordIds: RecordId[], targetBpm: number): Promise<{ contextRate: number; results: (GoldenResult | { recordId: RecordId; error: string })[] }>
  /** The deck worklet's CPU bench (#16 step 6b; scripts/bench-worklet.mjs records the trace around it). */
  workletBench(options: WorkletBenchOptions): Promise<WorkletBenchResult>
  /** The spare-deck experiment (#16 step 6b): decks after the current one prepared this close to their transition. */
  setPrepareAhead(beats: number | null): void
}

declare global {
  interface Window {
    __selectorMemoryProbe?: MemoryProbe
  }
}

/**
 * Private bytes of a group only when every process in it has them: on macOS only the app window does (its preload
 * reads its own footprint), and a sum of one private figure and nothing else would look like a whole app of one.
 */
const sumOf = (samples: readonly ProcessMemorySample[]): { privateBytes?: number; workingSetBytes: number } => {
  let workingSetBytes = 0
  let privateBytes = 0
  let allPrivate = samples.length > 0
  for (const sample of samples) {
    workingSetBytes += sample.workingSetBytes
    if (sample.privateBytes === undefined) allPrivate = false
    else privateBytes += sample.privateBytes
  }
  return allPrivate ? { privateBytes, workingSetBytes } : { workingSetBytes }
}

function sessionBrief(): ProbeSample['session'] {
  const view = useSession.getState()
  const upcoming = view.upcomingPlayId
  return {
    status: view.status,
    currentPlayId: view.currentPlayId,
    upcomingPlayId: upcoming,
    outgoingPlayId: view.outgoingPlayId,
    alert: view.alert ? `${view.alert.code}: ${view.alert.message}` : null,
    locked: !!upcoming && view.lock?.playId === upcoming && view.lock.locked,
    upcomingDeck: upcoming ? (view.decks[upcoming]?.status ?? null) : null,
  }
}

const ledgerBrief = (): ProbeSample['ledger'] => {
  const { entries: _entries, ...rest } = sharedAudioMemory().snapshot()
  return rest
}

const breakdown = (): Pick<ProbeSample, 'engine' | 'analysisDecodedBytes' | 'auditionBytes' | 'decodingElsewhere' | 'ledger'> => ({
  engine: engineMemorySnapshot(),
  analysisDecodedBytes: decodedAudioBytes(),
  auditionBytes: auditionBytes(),
  decodingElsewhere: { analysis: isDecodingForAnalysis(), audition: isAuditionDecoding() },
  ledger: ledgerBrief(),
})

export function installMemoryProbe(): void {
  let samples: ProbeSample[] = []
  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false

  const sampleOnce = async (): Promise<void> => {
    // One request at a time: a backlog would bunch samples together after a stall instead of showing the stall.
    if (inFlight) return
    inFlight = true
    try {
      const processes = await window.selector.diagnostics.getMemory()
      const own = processes.find((process) => process.appWindow)
      const byKind = new Map<string, ProcessMemorySample[]>()
      const helpers = processes.filter((process) => process.decoderHelper && process !== own)
      for (const process of processes) {
        if (process === own) continue
        const key = process.decoderHelper ? 'Decoder helper' : process.type === 'Utility' && process.name ? `Utility: ${process.name}` : process.type
        byKind.set(key, [...(byKind.get(key) ?? []), process])
      }
      const others: ProbeSample['others'] = Object.fromEntries([...byKind].map(([key, group]) => [key, sumOf(group)]))
      samples.push({
        atMs: processes[0]?.atMs ?? Date.now(),
        renderer: own ? (own.privateBytes !== undefined ? { privateBytes: own.privateBytes, workingSetBytes: own.workingSetBytes } : { workingSetBytes: own.workingSetBytes }) : null,
        all: sumOf(processes),
        others,
        helpers: helpers.length > 0 ? { ...sumOf(helpers), pids: helpers.map((process) => process.pid) } : null,
        appPid: own?.pid ?? null,
        ...(own?.decoderHelper ? { sharedPid: true } : {}),
        ...breakdown(),
        session: sessionBrief(),
        screen: useNav.getState().screen,
      })
    } catch (error) {
      console.warn('[memory-probe] a sample failed', error)
    } finally {
      inFlight = false
    }
  }

  const probe: MemoryProbe = {
    snapshot: breakdown,
    startSampling(intervalMs) {
      if (timer !== undefined) clearInterval(timer)
      timer = setInterval(() => void sampleOnce(), Math.max(10, intervalMs))
      void sampleOnce()
    },
    stopSampling() {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
    drain() {
      const taken = samples
      samples = []
      return taken
    },
    releaseDecoded: releaseDecodedAudio,
    async acceptStructure(records) {
      const problems: string[] = []
      for (const truth of records) {
        try {
          const record = useLibrary.getState().library.records.find((r) => r.id === truth.recordId)
          if (!record) throw new Error('not in the library')
          // Per-beat energies are measured on the grid; bring the analysis onto the one being confirmed, as "Accept suggestions" does.
          await refreshForGrid(truth.recordId, truth.grid)
          const markers = truth.markers.map((marker, index) => ({ id: `truth-${index}`, beat: marker.beat, kind: marker.kind, ...(marker.label ? { label: marker.label } : {}) }))
          const prime = markers.find((marker) => marker.kind === 'drop' && marker.beat === truth.primeDropBeat)
          if (!prime) throw new Error(`no Drop on the Prime Drop beat ${truth.primeDropBeat}`)
          await window.selector.library.savePrep(truth.recordId, {
            grid: truth.grid,
            meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
            markers,
            primeDropMarkerId: prime.id,
            confirmed: true,
          })
        } catch (error) {
          problems.push(`${truth.recordId}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return problems
    },
    start: async (playlistId) => {
      const result = await sessionActions.start(playlistId)
      return result.ok ? { ok: true } : { ok: false, reason: result.reason }
    },
    reroll: () => {
      const result = sessionActions.reroll()
      return result.ok ? { ok: true } : { ok: false, reason: result.reason }
    },
    stop: () => sessionActions.stop(),
    session: () => {
      const view = useSession.getState()
      return { ...sessionBrief(), plays: view.session.plays.length, log: view.session.log.map((entry) => `${entry.kind}: ${entry.message}`) }
    },
    async outputs() {
      await refreshOutputDevices()
      const state = useOutputDevices.getState()
      return {
        devices: state.devices.map((device) => device.label),
        cueCandidates: cueCandidates(state.devices, state.sinkId).map((device) => device.label),
        mainSinkId: state.sinkId,
      }
    },
    async setCue(label) {
      if (label === null) {
        await chooseCueDevice(null)
        return true
      }
      const state = useOutputDevices.getState()
      const device = cueCandidates(state.devices, state.sinkId).find((candidate) => candidate.label === label)
      if (!device) return false
      await chooseCueDevice(device)
      return true
    },
    go(screen, recordId) {
      useNav.getState().go(screen, recordId ? { recordId } : undefined)
    },
    async decodeGolden(base64, format, windows) {
      const { compareWithPlatform, goldenFailures } = await import('../audio/streamGolden')
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer
      const result = await compareWithPlatform(bytes, format, windows !== undefined ? { windows } : {})
      return { ...result, failures: goldenFailures(result) }
    },
    async deviceRateGolden(base64, format, deviceRate) {
      const { compareAtDeviceRate, deviceRateFailures } = await import('../audio/streamGolden')
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer
      const result = await compareAtDeviceRate(bytes, format, deviceRate)
      return { ...result, failures: deviceRateFailures(result) }
    },
    workletBench: runWorkletBench,
    setPrepareAhead: (beats) => getSessionController().setPrepareAhead(beats),
    async golden(recordIds, targetBpm) {
      // The rate the engine will decode at: the output device's, as a session's context opens on it.
      const context = new AudioContext()
      const contextRate = context.sampleRate
      await context.close().catch(() => undefined)
      const results: (GoldenResult | { recordId: RecordId; error: string })[] = []
      for (const recordId of recordIds) {
        const record = useLibrary.getState().library.records.find((candidate) => candidate.id === recordId)
        try {
          if (!record) throw new Error('not in the library')
          results.push(await compareHelperWithRenderer(record, targetBpm, contextRate))
        } catch (error) {
          results.push({ recordId, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return { contextRate, results }
    },
  }
  // Created now so the session store follows the settings before the first command, as it does once a screen asked for it.
  getSessionController()
  window.__selectorMemoryProbe = probe
}
