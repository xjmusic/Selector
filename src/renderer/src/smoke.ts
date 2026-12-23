/**
 * Renderer self-test, run by scripts/smoke.mjs through the main process
 * (SELECTOR_SMOKE=1 → `await window.__selectorSmoke()`).
 *
 * Any module may add checks with `registerSmokeCheck`. Registration is inert:
 * nothing runs, and nothing touches the library, until the function is called.
 */
import { playabilityOf } from '@core/structure'
import { analyzeRecord } from '@dsp/analyze'
import { decodeWav, encodeWav } from '@dsp/decode'
import { synthesizeDemoTrack } from '@dsp/synth'
import { BUILD_EDITION, BUILD_STORE, EDITIONS, fullVersionUrl, trackLimitOf } from '@shared/edition'
import { analysisKeyFor } from '@shared/grid'
import { audioUrl } from '@shared/ipc'
import type { SelectorRecord } from '@shared/types'
import { statusOf, useLibrary } from '@renderer/state/library'
import { MB, MemoryWatch, memoryGateFailures, type MemoryWatchSummary } from '@renderer/diagnostics/memoryWatch'

export interface SmokeResult {
  ok: boolean
  /** Names of the checks that passed, in run order. */
  checks: string[]
  /** One "<name>: <message>" per failed check. */
  errors: string[]
}

interface SmokeCheck {
  name: string
  run: () => Promise<void>
  timeoutMs: number
  /** Runs after every other check: for assertions about the whole run (the audio-memory ledger's peak). */
  last?: boolean
}

declare global {
  interface Window {
    /** `only`: run just these checks, by name (SELECTOR_SMOKE_ONLY, src/main/smoke.ts); null or absent: all of them. */
    __selectorSmoke?: (only?: readonly string[] | null) => Promise<SmokeResult>
  }
}

const DEFAULT_TIMEOUT_MS = 15000
const checks: SmokeCheck[] = []

/** Registers a check. A name registered twice (e.g. by hot reload) replaces the earlier one in place. */
export function registerSmokeCheck(name: string, run: () => Promise<void>, timeoutMs: number = DEFAULT_TIMEOUT_MS, options: { last?: boolean } = {}): void {
  const check: SmokeCheck = { name, run, timeoutMs, ...(options.last ? { last: true } : {}) }
  const existing = checks.findIndex((c) => c.name === name)
  if (existing >= 0) checks[existing] = check
  else checks.push(check)
}

function withTimeout(check: SmokeCheck): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${check.timeoutMs}ms`)), check.timeoutMs)
    // Promise.resolve().then so a synchronous throw inside run() is caught too.
    Promise.resolve()
      .then(check.run)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
  })
}

/** The run's memory figures (issue #16, step 9), sampled from the first check to the last; see 'memory-run' below. */
let runMemory: MemoryWatch | null = null
/** The check running now, so the memory gate can say during which one the renderer peaked. */
let runningCheck: string | null = null
/** Often enough to see a decode helper (it lives for a second or two per job), rarely enough to cost nothing. */
const MEMORY_SAMPLE_MS = 100

/**
 * A check's own memory figures: samples `diagnostics.getMemory()` every `intervalMs` from now until `stop()`, which
 * takes one last sample and returns the summary (issue #16: 'memory-budget' gates its own session's renderer peak).
 */
export function watchCheckMemory(intervalMs = 50): { stop(): Promise<MemoryWatchSummary> } {
  const watch = new MemoryWatch()
  const stopSampling = sampleMemory(watch, intervalMs)
  return {
    async stop() {
      stopSampling()
      const bridge = typeof window.selector === 'object' && window.selector !== null ? window.selector.diagnostics : undefined
      if (bridge) watch.add(await bridge.getMemory().catch(() => []))
      return watch.summary()
    },
  }
}

/** Samples `diagnostics.getMemory()` into `watch` until the returned function is called. One request at a time. */
function sampleMemory(watch: MemoryWatch, intervalMs = MEMORY_SAMPLE_MS): () => void {
  const bridge = typeof window.selector === 'object' && window.selector !== null ? window.selector.diagnostics : undefined
  if (!bridge) return () => undefined
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    bridge
      .getMemory()
      .then((processes) => watch.add(processes, runningCheck))
      .catch(() => undefined)
      .finally(() => (busy = false))
  }, intervalMs)
  return () => clearInterval(timer)
}

/**
 * Collects the page's garbage where the smoke run allows it (scripts/smoke.mjs starts Electron with
 * --js-flags=--expose-gc; without it, as in a packaged app's smoke run, this does nothing). Twice, with a pause for the
 * workers' and worklets' transferred buffers to come back, as their owners let go of them asynchronously.
 */
async function collectGarbage(): Promise<boolean> {
  const gc = (globalThis as { gc?: () => void }).gc
  if (typeof gc !== 'function') return false
  gc()
  await new Promise((resolve) => setTimeout(resolve, 100))
  gc()
  return true
}

/** Sequential, because checks share one library and must not see each other's half-done changes. */
export async function runSmokeChecks(only?: readonly string[] | null): Promise<SmokeResult> {
  const passed: string[] = []
  const errors: string[] = []
  // A name nobody registered is an error, not an empty pass: a renamed check must not turn a CI step green by vanishing.
  const unknown = (only ?? []).filter((name) => !checks.some((check) => check.name === name))
  for (const name of unknown) errors.push(`${name}: no such smoke check`)
  const selected = only && only.length > 0 ? checks.filter((check) => only.includes(check.name)) : checks
  runMemory = new MemoryWatch()
  const stopSampling = sampleMemory(runMemory)
  try {
    // Registration order, except that the checks about the whole run come after all the others.
    for (const check of [...selected.filter((c) => !c.last), ...selected.filter((c) => c.last)]) {
      await collectGarbage()
      runningCheck = check.name
      try {
        await withTimeout(check)
        passed.push(check.name)
      } catch (error) {
        errors.push(`${check.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  } finally {
    stopSampling()
  }
  return { ok: errors.length === 0, checks: passed, errors }
}

/** Polls until `probe` returns something truthy; rejects with `what` after the timeout. For use inside checks. */
export async function smokeWaitFor<T>(what: string, probe: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`waited ${timeoutMs}ms for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

export function smokeAssert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

// ---- Built-in checks -------------------------------------------------------

registerSmokeCheck('boot', async () => {
  smokeAssert(typeof window.selector === 'object' && window.selector !== null, 'window.selector is missing (preload bridge not loaded)')
  await smokeWaitFor('the app root element', () => document.querySelector('[data-testid="app-root"]'))
  const info = await window.selector.app.getInfo()
  smokeAssert(typeof info.version === 'string' && info.version !== '', 'app.getInfo() returned no version')
  await useLibrary.getState().init()
  const { loadError } = useLibrary.getState()
  smokeAssert(!loadError, `initial load failed: ${loadError}`)
})

// The edition (src/shared/edition.ts) is baked into the main process and into this page separately, by the same
// build. This holds the two together, and holds what the main process reports to what an edition means. It imports
// nothing, so it is one of the checks that can be named for a demo build (SELECTOR_SMOKE_ONLY=boot,edition).
registerSmokeCheck('edition', async () => {
  const info = await window.selector.app.getInfo()
  smokeAssert((EDITIONS as readonly string[]).includes(info.edition), `app.getInfo() reported the edition ${JSON.stringify(info.edition)}`)
  smokeAssert(info.edition === BUILD_EDITION, `the main process is the ${info.edition} edition and the page was built as the ${BUILD_EDITION} edition`)
  smokeAssert(info.store === BUILD_STORE, `the main process was built for ${JSON.stringify(info.store)} and the page for ${JSON.stringify(BUILD_STORE)}`)
  smokeAssert(info.trackLimit === trackLimitOf(info.edition), `the ${info.edition} edition reported a track limit of ${JSON.stringify(info.trackLimit)}`)
  smokeAssert(info.fullVersionUrl === fullVersionUrl(info.store) && info.fullVersionUrl.startsWith('https://'), `the full version's address is ${JSON.stringify(info.fullVersionUrl)}`)
})

registerSmokeCheck('library', async () => {
  const api = window.selector.library
  const store = (): ReturnType<typeof useLibrary.getState> => useLibrary.getState()
  await store().init()

  const snapshot = await api.get()
  smokeAssert(typeof snapshot.libraryDir === 'string' && snapshot.libraryDir !== '', 'library.get() returned no libraryDir')
  smokeAssert(Array.isArray(snapshot.records) && Array.isArray(snapshot.playlists), 'library.get() returned a malformed snapshot')

  const name = `Smoke ${Date.now()}`
  const created = await api.createLocalPlaylist(name)
  smokeAssert(created.provider === 'local' && created.name === name, 'createLocalPlaylist returned the wrong playlist')
  const find = () => store().library.playlists.find((p) => p.id === created.id)
  try {
    // The store only learns about it from the library-changed push event.
    await smokeWaitFor('the new playlist to reach the store', find)
    await api.renamePlaylist(created.id, `${name} renamed`)
    await smokeWaitFor('the rename to reach the store', () => find()?.name === `${name} renamed`)
    await api.deletePlaylist(created.id)
    await smokeWaitFor('the deletion to reach the store', () => !find())
  } finally {
    // Leave the library as we found it even when a step above failed.
    if ((await api.get()).playlists.some((p) => p.id === created.id)) await api.deletePlaylist(created.id).catch(() => undefined)
  }
})

registerSmokeCheck('settings', async () => {
  const api = window.selector.settings
  await useLibrary.getState().init()
  const original = await api.get()
  smokeAssert(Number.isFinite(original.targetBpm), 'settings.get() returned no targetBpm')
  const changed = original.targetBpm === 128 ? 127 : 128
  try {
    const saved = await api.set({ targetBpm: changed })
    smokeAssert(saved.targetBpm === changed, `settings.set() returned targetBpm ${saved.targetBpm}, expected ${changed}`)
    smokeAssert((await api.get()).targetBpm === changed, 'settings.get() did not return the saved targetBpm')
    smokeAssert(saved.lockLeadBeats === original.lockLeadBeats, 'settings.set() changed a setting that was not in the patch')
    await smokeWaitFor('the settings change to reach the store', () => useLibrary.getState().settings.targetBpm === changed)
  } finally {
    await api.set({ targetBpm: original.targetBpm })
  }
  smokeAssert((await api.get()).targetBpm === original.targetBpm, 'targetBpm was not restored')
})

registerSmokeCheck('connections', async () => {
  const connections = await window.selector.connections.get()
  for (const provider of ['spotify', 'youtube', 'beatport'] as const) {
    smokeAssert(connections[provider]?.provider === provider, `connections.get() has no state for ${provider}`)
  }
  await useLibrary.getState().init()
  await smokeWaitFor('connections to reach the store', () => useLibrary.getState().connections)
})

/**
 * The whole preparation contract in one pass, through the real bridge: bytes in
 * (importBuffer), bytes back out (media protocol), analysis saved, and the
 * record ends up 'prepared' by core's definition — which is exactly what the
 * analysisKey written by main and the one expected by core must agree on.
 */
registerSmokeCheck(
  'prepare-contract',
  async () => {
    const api = window.selector.library
    const store = (): ReturnType<typeof useLibrary.getState> => useLibrary.getState()
    await store().init()

    const info = await window.selector.app.getInfo()
    smokeAssert(typeof info.secretsEncrypted === 'boolean', 'app.getInfo() did not report secretsEncrypted')
    smokeAssert(store().appInfo?.secretsEncrypted === info.secretsEncrypted, 'secretsEncrypted did not reach the store')
    // A File made in the page has no path on disk; the bridge must say so with '' rather than throw.
    const pathless = window.selector.app.getPathForFile(new File([new Uint8Array(4)], 'made-in-page.wav'))
    smokeAssert(pathless === '', `app.getPathForFile returned ${JSON.stringify(pathless)} for a File without a path`)

    const track = synthesizeDemoTrack({ bpm: 126, bars: 32, keyTonic: 9, mode: 'minor', seed: 7 })
    const wav = encodeWav(track.channels, track.sampleRate)
    const playlist = await api.createLocalPlaylist(`Smoke contract ${Date.now()}`)
    let recordId: string | undefined
    try {
      const imported = await api.importBuffer(playlist.id, { fileName: 'Smoke Demo.wav', data: wav, title: 'Smoke Demo', artists: ['Selector'] })
      recordId = imported.id
      const inStore = (): SelectorRecord | undefined => store().library.records.find((r) => r.id === imported.id)
      smokeAssert(imported.audio?.origin === 'manual' && imported.audio.sizeBytes === wav.byteLength, 'importBuffer stored the wrong audio facts')
      await smokeWaitFor('the imported record to reach the store', inStore)
      smokeAssert(statusOf(imported) === 'acquired', `a freshly imported record is ${statusOf(imported)}, expected acquired`)

      const response = await fetch(audioUrl(imported.id))
      smokeAssert(response.ok, `the media protocol answered ${response.status} for the imported audio`)
      const bytes = await response.arrayBuffer()
      smokeAssert(bytes.byteLength === wav.byteLength, `the media protocol served ${bytes.byteLength} bytes, ${wav.byteLength} were imported`)
      const decoded = decodeWav(bytes)
      const { analysis, waveform } = analyzeRecord({ recordId: imported.id, channels: decoded.channels, sampleRate: decoded.sampleRate, grid: track.grid })
      smokeAssert(Number.isFinite(analysis.loudness.lufs), 'the analysis has no measured LUFS')

      await api.setAudioInfo(imported.id, { durationSec: analysis.durationSec, sampleRate: decoded.sampleRate, channels: decoded.channels.length })
      const markers = track.markers.map((marker, index) => ({ id: `m${index}`, beat: marker.beat, kind: marker.kind }))
      const prime = markers.find((marker) => marker.kind === 'drop' && marker.beat === track.primeDropBeat)
      smokeAssert(prime, 'the demo track has no Prime Drop')
      const withPrep = await api.savePrep(imported.id, {
        grid: track.grid,
        meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
        markers,
        primeDropMarkerId: prime.id,
        confirmed: true,
      })
      smokeAssert(statusOf(withPrep) === 'acquired', 'a confirmed record without analysis must not count as prepared')

      await api.saveWaveform(imported.id, waveform)
      const analysed = await api.saveAnalysis(imported.id, analysis)
      smokeAssert(analysed.analysisKey === analysisKeyFor(track.grid), `main wrote analysisKey ${analysed.analysisKey}, core expects ${analysisKeyFor(track.grid)}`)
      smokeAssert(analysed.key?.camelot === analysis.key.camelot && analysed.key.tonic === analysis.key.tonic, 'saveAnalysis did not copy the key onto the record')
      smokeAssert(statusOf(analysed) === 'prepared', `the record is ${statusOf(analysed)} after preparation and analysis, expected prepared`)
      await smokeWaitFor('the prepared record to reach the store', () => {
        const record = inStore()
        return record !== undefined && statusOf(record) === 'prepared' && record.key?.camelot === analysis.key.camelot
      })

      const stored = await api.getAnalysis(imported.id)
      smokeAssert(stored?.loudness.lufs === analysis.loudness.lufs, 'the measured LUFS did not survive the round trip to disk')
      const playability = playabilityOf(analysed, stored)
      smokeAssert(playability.playable, `the prepared record is not playable: ${playability.playable ? '' : playability.reason}`)
      const storedWaveform = await api.getWaveform(imported.id)
      smokeAssert(storedWaveform?.low.length === waveform.low.length, 'the waveform did not survive the round trip to disk')

      await api.detachAudio(imported.id)
      await smokeWaitFor('the detach to reach the store', () => {
        const record = inStore()
        return record !== undefined && !record.audio && record.key === undefined && statusOf(record) === 'wanted'
      })
    } finally {
      if (recordId) await api.deleteRecord(recordId).catch(() => undefined)
      await api.deletePlaylist(playlist.id).catch(() => undefined)
    }
  },
  60000,
)

/**
 * Issue #16, step 9: over the whole smoke run (with or without SELECTOR_SMOKE_NO_AUDIO), the app window's renderer
 * stayed under the smoke run's tripwire and no decode helper ever shared its process (src/renderer/src/diagnostics/
 * memoryWatch.ts says why each matters, and why the smoke run's limit is not the 700 MB target of a set). Sampled from the page's main thread, so a spike shorter than a check's
 * longest synchronous stretch can be missed; scripts/verify-memory.mjs is the measurement, this is the tripwire.
 */
registerSmokeCheck(
  'memory-run',
  async () => {
    const watch = runMemory
    smokeAssert(watch, 'the memory figures were not sampled (the check ran outside runSmokeChecks)')
    // One last sample, so a run shorter than the sampling interval still has one.
    watch.add(await window.selector.diagnostics.getMemory())
    const summary = watch.summary()
    const mb = (bytes: number | null): number | null => (bytes === null ? null : Math.round(bytes / MB))
    console.info(
      `[smoke] memory-run ${JSON.stringify({
        samples: summary.samples,
        metric: summary.metric,
        rendererPeakMB: mb(summary.rendererPeakBytes),
        rendererMedianMB: mb(summary.rendererMedianBytes),
        peakDuring: summary.rendererPeakDuring,
        peakByCheckMB: Object.fromEntries(summary.rendererPeakBy.map(([check, bytes]) => [check, mb(bytes)])),
        helperPeakMB: mb(summary.helperPeakBytes),
        wholeAppPeakMB: mb(summary.wholeAppPeakBytes),
        helperPids: summary.helperPids.length,
        appPids: summary.appPids,
      })}`,
    )
    const failures = memoryGateFailures(summary)
    smokeAssert(failures.length === 0, failures.join('; '))
  },
  5000,
  { last: true },
)

window.__selectorSmoke = runSmokeChecks
