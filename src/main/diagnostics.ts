import { readFileSync } from 'node:fs'
import type { ProcessMemorySample } from '@shared/types'

/** The part of Electron's `ProcessMetric` read here; declared so the conversion can be tested without Electron. */
export interface ProcessMetricLike {
  pid: number
  type: string
  name?: string
  serviceName?: string
  memory?: {
    /** Kilobytes (KiB), as Electron reports them. */
    workingSetSize: number
    /** Kilobytes (KiB); Windows only. */
    privateBytes?: number
  }
}

const KIB = 1024

/**
 * `app.getAppMetrics()` as `ProcessMemorySample`s: bytes instead of Electron's kilobytes, the utility service named,
 * the app window's renderer marked (other windows, such as the Beatport store, are 'Tab' processes too), and so are
 * the decode helpers' renderers (`decoderPids`, issue #16 step 4b). A pid that is both (Chromium put a helper in the
 * app window's process) is marked as both, which is exactly what scripts/verify-memory.mjs checks never happens.
 * A process without memory figures (one that is just starting or exiting) is left out rather than reported as zero.
 * `privateOf` fills in private bytes where Electron reports none (Linux: `linuxPrivateBytes`).
 */
export function memorySamplesOf(
  metrics: readonly ProcessMetricLike[],
  atMs: number,
  appWindowPid: number | null,
  decoderPids: readonly number[] = [],
  privateOf: (pid: number) => number | undefined = () => undefined,
): ProcessMemorySample[] {
  const samples: ProcessMemorySample[] = []
  const decoders = new Set(decoderPids)
  for (const metric of metrics) {
    const memory = metric.memory
    if (!memory || !Number.isFinite(memory.workingSetSize)) continue
    const name = metric.serviceName || metric.name
    const reported = typeof memory.privateBytes === 'number' && Number.isFinite(memory.privateBytes) ? memory.privateBytes * KIB : undefined
    const privateBytes = reported ?? privateOf(metric.pid)
    samples.push({
      atMs,
      type: metric.type,
      ...(metric.type === 'Utility' && name ? { name } : {}),
      pid: metric.pid,
      ...(appWindowPid !== null && metric.pid === appWindowPid ? { appWindow: true } : {}),
      ...(decoders.has(metric.pid) ? { decoderHelper: true } : {}),
      workingSetBytes: memory.workingSetSize * KIB,
      ...(privateBytes !== undefined ? { privateBytes } : {}),
    })
  }
  return samples
}

/**
 * A process's private memory on Linux, where Electron reports only the working set (issue #16, step 9). The working
 * set (VmRSS) also counts the pages of Electron's binary and libraries that every process maps and shares (about
 * 100 MB per renderer on an Ubuntu runner), so it cannot be compared with the private bytes the #16 targets were
 * measured in on Windows. `RssAnon` is the resident memory the process alone owns: its heaps, the audio it holds,
 * Chromium's own allocations. It counts only what is resident, where Windows' private bytes also count what is paged
 * out; with memory to spare (a CI runner) the two agree. Undefined where /proc has no such line (a process that has
 * just exited, another OS).
 */
export function linuxPrivateBytes(pid: number, read: (path: string) => string = (path) => readFileSync(path, 'latin1')): number | undefined {
  let status: string
  try {
    status = read(`/proc/${pid}/status`)
  } catch {
    return undefined
  }
  const match = /^RssAnon:\s+(\d+)\s+kB$/m.exec(status)
  return match ? Number(match[1]) * KIB : undefined
}
