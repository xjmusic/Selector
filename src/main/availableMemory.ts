/**
 * How much physical memory a decode helper can have without the machine paging: what the decode gate in deckBuilder.ts
 * compares a job's predicted spike against.
 *
 * `os.freemem()` means that on Windows (available physical memory) and on Linux (MemAvailable), but on macOS libuv
 * returns only the *free* pages. macOS keeps almost no page free: it fills idle memory with inactive and file-backed
 * pages it can drop at once. The nightly memory job (issue #16, step 9) saw 75-140 MB "free" on a 7 GB macOS runner
 * with gigabytes reclaimable, so every decode waited out its gate (30 s for an analysis, 10 s for an audition, 1 s
 * for a deck) before starting anyway. Electron's `process.getSystemMemoryInfo()` counts on macOS what Activity Monitor
 * counts as available (free + inactive + file-backed), in KiB; that is used there, and never less than `os.freemem()`.
 */
export interface SystemMemoryInfoLike {
  /** KiB, as Electron reports it. */
  free: number
}

export function availableMemoryBytes(platform: NodeJS.Platform, osFreeBytes: number, systemInfo: () => SystemMemoryInfoLike | null): number {
  if (platform !== 'darwin') return osFreeBytes
  let info: SystemMemoryInfoLike | null = null
  try {
    info = systemInfo()
  } catch {
    info = null
  }
  const electronFree = info && Number.isFinite(info.free) ? info.free * 1024 : 0
  return Math.max(osFreeBytes, electronFree)
}
