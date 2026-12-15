/**
 * How much physical memory a decode helper can have without the machine paging: what the decode gate in deckBuilder.ts
 * compares a job's predicted spike against.
 *
 * `os.freemem()` means that on Windows (available physical memory) and on Linux (MemAvailable), but on macOS libuv
 * returns only the *free* pages, and macOS keeps almost none free: it fills idle memory with inactive and file-backed
 * pages it can drop at once. The nightly memory job (issue #16, step 9) saw 74-190 MB "free" on a 7 GB macOS runner,
 * so every decode waited out its gate (30 s for an analysis, 10 s for an audition, 1 s for a deck) before starting
 * anyway. Electron's `process.getSystemMemoryInfo().free` was tried first and reads the same there.
 *
 * On macOS the figure is the kernel's own: `kern.memorystatus_level`, the percentage of memory available that
 * `memory_pressure` prints as "System-wide memory free percentage", times the installed memory. Reading it takes a
 * `sysctl` process (no native modules in this app), so it is read in the background, at most once a second and only
 * while something asks: the gate looks again every 250 ms while it waits, so a fresh figure is there by its next look.
 */
import { execFile } from 'node:child_process'

/** Available bytes from `kern.memorystatus_level` (a percentage) and the installed memory; null for anything else. */
export function memoryStatusBytes(sysctlOutput: string, totalBytes: number): number | null {
  const level = Number(sysctlOutput.trim())
  if (!/^\d+$/.test(sysctlOutput.trim()) || !(level >= 0 && level <= 100) || !(totalBytes > 0)) return null
  return Math.round((level / 100) * totalBytes)
}

export interface AvailableMemoryOptions {
  platform: NodeJS.Platform
  freemem: () => number
  totalmem: () => number
  /** Runs `sysctl -n kern.memorystatus_level`; resolves with its output. */
  readLevel?: () => Promise<string>
  now?: () => number
}

const REFRESH_MS = 1000

/** A `freemem()` for the decode gate: `os.freemem()` off macOS; on macOS the larger of it and the kernel's figure. */
export function availableMemory(options: AvailableMemoryOptions): () => number {
  if (options.platform !== 'darwin') return options.freemem
  const now = options.now ?? Date.now
  const readLevel =
    options.readLevel ??
    (() =>
      new Promise<string>((resolve, reject) => {
        execFile('sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 2000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))))
      }))
  let known: number | null = null
  let readAt = Number.NEGATIVE_INFINITY
  let reading = false
  return () => {
    if (!reading && now() - readAt >= REFRESH_MS) {
      reading = true
      readAt = now()
      readLevel()
        .then((output) => {
          known = memoryStatusBytes(output, options.totalmem())
        })
        .catch(() => {
          known = null
        })
        .finally(() => {
          reading = false
        })
    }
    return Math.max(options.freemem(), known ?? 0)
  }
}
