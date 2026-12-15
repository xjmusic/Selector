/**
 * The memory gate of the smoke run (issue #16, step 9). The #16 targets themselves (renderer median <= 400 MB, peak
 * <= 700 MB, <= 1% of the time above 500 MB) are about a real set, and are gated by `scripts/verify-memory.mjs --gate`
 * in the nightly job: 15 minutes on the 10-minute reference crate, too long for every pull request. The smoke run is
 * not a set: its checks build test records, render offline mixes three ways and decode in the app window on purpose
 * (to compare it with the helper), so its renderer peaks higher than a set does (measured: 841-907 MB private bytes
 * on Windows, 1,003 MB working set on Linux) and the 700 MB target cannot apply to it. What the smoke run gates, while
 * all of its checks run, with the page's garbage collected before each check where the run allows it:
 *
 * - the renderer's peak stays under a tripwire (`SMOKE_RENDERER_PEAK_LIMIT_BYTES`), about 20% above the highest
 *   smoke run measured: a change that makes a check hold or decode far more than it did (a deck kept twice, a whole
 *   record decoded where a window was, a leak across checks) fails here, on every pull request. The 700 MB target
 *   itself is gated where a set is played: by 'memory-budget' over its own live session (engine/smokeChecks.ts).
 *   Which checks go above 700 MB, and why the run-wide figure stays at 1,200 MB (#16 step 10a; per-check peaks of
 *   four Windows runs, audio and SELECTOR_SMOKE_NO_AUDIO=1): 'prepare' (747-752 MB) and 'quick-accept' (810-881 MB)
 *   synthesise demo records in the app window's DSP worker, encode them and analyse them in its workers (a worker's
 *   memory is the app window's process), with Prepare's audition loaded on top; 'decoder-helper' (590-648 MB) decodes
 *   every test record in the app window on purpose, to compare it with the helper. On top of that the renderer keeps
 *   what earlier checks made (its median over the run is ~480-500 MB against 40 MB at boot): V8 and Chromium do not
 *   hand freed memory back to the OS at once, so a check's peak includes the checks before it. 'memory-budget' runs
 *   after 'engine-live' and peaked at 470-493 MB;
 * - no decode helper may ever have shared the app window's process. Chromium may put two renderers in one process
 *   (a process limit, a low-memory machine); the decoder's working memory would then land in the app window after
 *   all, and every figure of #16 would be wrong without anything failing. The 'decoder-helper' check asserts it at one
 *   moment; this asserts it at every sample of the run;
 * - at least one helper must have been seen, or the isolation above proved nothing.
 *
 * Pure bookkeeping over `diagnostics.getMemory()` results, so it is tested in Node (memoryWatch.test.ts).
 */
import type { ProcessMemorySample } from '@shared/types'

export const MB = 1_000_000
/** The smoke run's tripwire for the app window's renderer (see above; not the 700 MB target of a set). */
export const SMOKE_RENDERER_PEAK_LIMIT_BYTES = 1_200 * MB

export interface MemoryWatchSummary {
  samples: number
  /** 'private bytes' on Windows (what the targets are about), 'working set' where Electron reports nothing else. */
  metric: 'private bytes' | 'working set'
  rendererPeakBytes: number | null
  rendererMedianBytes: number | null
  /** What was going on at the renderer's peak (the smoke run passes the name of the check that was running). */
  rendererPeakDuring: string | null
  /** The renderer's peak while each label was current, in the order the labels first appeared. */
  rendererPeakBy: Array<[string, number]>
  /** The sum over the helper processes alive at a sample, at its highest. */
  helperPeakBytes: number | null
  wholeAppPeakBytes: number | null
  /** Samples in which a helper existed. */
  helperSamples: number
  helperPids: number[]
  appPids: number[]
  /** Samples in which a helper's pid was the app window's. */
  sharedSamples: number
}

const bytesOf = (process: ProcessMemorySample): number => process.privateBytes ?? process.workingSetBytes

export class MemoryWatch {
  /**
   * The app window's figure at each sample, and whether it was its private figure. Once any sample has the private
   * figure, samples without it are not counted (the macOS footprint read may not have answered yet): their working
   * set is not the same measure, and on macOS it is over 1 GB.
   */
  private readonly renderer: Array<{ bytes: number; isPrivate: boolean; during: string | null }> = []
  private helperPeak: number | null = null
  private wholeAppPeak: number | null = null
  private helperSamples = 0
  private sharedSamples = 0
  private privateBytesSeen = false
  private readonly helperPids = new Set<number>()
  private readonly appPids = new Set<number>()
  private count = 0

  /** One `diagnostics.getMemory()` result. A sample without the app window (it is being reloaded) counts for the helpers only. */
  add(processes: readonly ProcessMemorySample[], during: string | null = null): void {
    if (processes.length === 0) return
    this.count++
    const app = processes.find((process) => process.appWindow)
    if (app) {
      this.appPids.add(app.pid)
      this.renderer.push({ bytes: bytesOf(app), isPrivate: app.privateBytes !== undefined, during })
      if (app.privateBytes !== undefined) this.privateBytesSeen = true
    }
    const helpers = processes.filter((process) => process.decoderHelper)
    if (helpers.length > 0) {
      this.helperSamples++
      let sum = 0
      let shared = false
      for (const helper of helpers) {
        this.helperPids.add(helper.pid)
        sum += bytesOf(helper)
        // `appWindow` on a helper entry is the main process saying the two are one process.
        if (helper.appWindow || (app && helper.pid === app.pid)) shared = true
      }
      if (shared) this.sharedSamples++
      this.helperPeak = Math.max(this.helperPeak ?? 0, sum)
    }
    // A process listed twice (a helper sharing the app's process) is counted once in the whole app.
    const seen = new Map<number, number>()
    for (const process of processes) seen.set(process.pid, bytesOf(process))
    let total = 0
    for (const bytes of seen.values()) total += bytes
    this.wholeAppPeak = Math.max(this.wholeAppPeak ?? 0, total)
  }

  summary(): MemoryWatchSummary {
    const counted = this.renderer.filter((entry) => entry.isPrivate || !this.privateBytesSeen)
    const sorted = counted.map((entry) => entry.bytes).sort((a, b) => a - b)
    let peakDuring: string | null = null
    let peak = -1
    const peakBy = new Map<string, number>()
    for (const entry of counted) {
      if (entry.bytes > peak) {
        peak = entry.bytes
        peakDuring = entry.during
      }
      if (entry.during !== null) peakBy.set(entry.during, Math.max(peakBy.get(entry.during) ?? 0, entry.bytes))
    }
    return {
      samples: this.count,
      metric: this.privateBytesSeen ? 'private bytes' : 'working set',
      rendererPeakBytes: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      rendererMedianBytes: sorted.length > 0 ? sorted[Math.ceil(sorted.length / 2) - 1] : null,
      rendererPeakDuring: peakDuring,
      rendererPeakBy: [...peakBy],
      helperPeakBytes: this.helperPeak,
      wholeAppPeakBytes: this.wholeAppPeak,
      helperSamples: this.helperSamples,
      helperPids: [...this.helperPids],
      appPids: [...this.appPids],
      sharedSamples: this.sharedSamples,
    }
  }
}

/** What is wrong with a run's figures, one sentence each; empty when the gate holds. */
export function memoryGateFailures(summary: MemoryWatchSummary, { rendererPeakLimitBytes = SMOKE_RENDERER_PEAK_LIMIT_BYTES, requireHelper = true } = {}): string[] {
  const failures: string[] = []
  const mb = (bytes: number): string => `${Math.round(bytes / MB)} MB`
  if (summary.rendererPeakBytes === null) failures.push('the app window never appeared in the memory figures')
  else if (summary.rendererPeakBytes > rendererPeakLimitBytes) {
    const during = summary.rendererPeakDuring ? ` during ${summary.rendererPeakDuring}` : ''
    failures.push(`the app window's renderer peaked at ${mb(summary.rendererPeakBytes)} (${summary.metric})${during}, over the limit of ${mb(rendererPeakLimitBytes)}`)
  }
  if (summary.sharedSamples > 0) failures.push(`a decode helper shared the app window's process in ${summary.sharedSamples} of ${summary.samples} samples`)
  if (requireHelper && summary.helperSamples === 0) failures.push('no decode helper was seen in any sample, so its isolation from the app window is not shown')
  return failures
}
