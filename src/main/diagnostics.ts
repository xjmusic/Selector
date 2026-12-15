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
 */
export function memorySamplesOf(
  metrics: readonly ProcessMetricLike[],
  atMs: number,
  appWindowPid: number | null,
  decoderPids: readonly number[] = [],
): ProcessMemorySample[] {
  const samples: ProcessMemorySample[] = []
  const decoders = new Set(decoderPids)
  for (const metric of metrics) {
    const memory = metric.memory
    if (!memory || !Number.isFinite(memory.workingSetSize)) continue
    const name = metric.serviceName || metric.name
    samples.push({
      atMs,
      type: metric.type,
      ...(metric.type === 'Utility' && name ? { name } : {}),
      pid: metric.pid,
      ...(appWindowPid !== null && metric.pid === appWindowPid ? { appWindow: true } : {}),
      ...(decoders.has(metric.pid) ? { decoderHelper: true } : {}),
      workingSetBytes: memory.workingSetSize * KIB,
      ...(typeof memory.privateBytes === 'number' && Number.isFinite(memory.privateBytes) ? { privateBytes: memory.privateBytes * KIB } : {}),
    })
  }
  return samples
}
