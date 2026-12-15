/**
 * The memory gate of the smoke run (issue #16, step 9). `scripts/verify-memory.mjs` measures a long session on the
 * 10-minute reference crate; that takes too long for every pull request, so the smoke run keeps the same promises in
 * small: while all of its checks run, the app window's renderer is sampled, and at the end
 *
 * - its peak must stay within the #16 peak target (700 MB). The smoke records are seconds long, so this does not
 *   prove the target for a real set; it catches a change that makes the renderer hold or decode far more than it
 *   should (a decode moved back into the app window, a deck kept twice, a leak across checks);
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
/** The peak target of #16 for the app window's renderer. */
export const RENDERER_PEAK_LIMIT_BYTES = 700 * MB

export interface MemoryWatchSummary {
  samples: number
  /** 'private bytes' on Windows (what the targets are about), 'working set' where Electron reports nothing else. */
  metric: 'private bytes' | 'working set'
  rendererPeakBytes: number | null
  rendererMedianBytes: number | null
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
  private readonly renderer: number[] = []
  private helperPeak: number | null = null
  private wholeAppPeak: number | null = null
  private helperSamples = 0
  private sharedSamples = 0
  private privateBytesSeen = false
  private readonly helperPids = new Set<number>()
  private readonly appPids = new Set<number>()
  private count = 0

  /** One `diagnostics.getMemory()` result. A sample without the app window (it is being reloaded) counts for the helpers only. */
  add(processes: readonly ProcessMemorySample[]): void {
    if (processes.length === 0) return
    this.count++
    const app = processes.find((process) => process.appWindow)
    if (app) {
      this.appPids.add(app.pid)
      this.renderer.push(bytesOf(app))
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
    const sorted = [...this.renderer].sort((a, b) => a - b)
    return {
      samples: this.count,
      metric: this.privateBytesSeen ? 'private bytes' : 'working set',
      rendererPeakBytes: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      rendererMedianBytes: sorted.length > 0 ? sorted[Math.ceil(sorted.length / 2) - 1] : null,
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
export function memoryGateFailures(summary: MemoryWatchSummary, { rendererPeakLimitBytes = RENDERER_PEAK_LIMIT_BYTES, requireHelper = true } = {}): string[] {
  const failures: string[] = []
  const mb = (bytes: number): string => `${Math.round(bytes / MB)} MB`
  if (summary.rendererPeakBytes === null) failures.push('the app window never appeared in the memory figures')
  else if (summary.rendererPeakBytes > rendererPeakLimitBytes) {
    failures.push(`the app window's renderer peaked at ${mb(summary.rendererPeakBytes)} (${summary.metric}), over the limit of ${mb(rendererPeakLimitBytes)}`)
  }
  if (summary.sharedSamples > 0) failures.push(`a decode helper shared the app window's process in ${summary.sharedSamples} of ${summary.samples} samples`)
  if (requireHelper && summary.helperSamples === 0) failures.push('no decode helper was seen in any sample, so its isolation from the app window is not shown')
  return failures
}
