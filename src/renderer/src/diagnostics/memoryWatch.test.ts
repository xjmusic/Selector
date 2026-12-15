import { describe, expect, it } from 'vitest'
import type { ProcessMemorySample } from '@shared/types'
import { MB, MemoryWatch, memoryGateFailures } from './memoryWatch'

const browser = (bytes: number): ProcessMemorySample => ({ atMs: 0, type: 'Browser', pid: 1, workingSetBytes: bytes + 10 * MB, privateBytes: bytes })
const app = (bytes: number, pid = 2): ProcessMemorySample => ({ atMs: 0, type: 'Tab', pid, appWindow: true, workingSetBytes: bytes + 50 * MB, privateBytes: bytes })
const helper = (bytes: number, pid: number): ProcessMemorySample => ({ atMs: 0, type: 'Tab', pid, decoderHelper: true, workingSetBytes: bytes + 5 * MB, privateBytes: bytes })

describe('MemoryWatch', () => {
  it('does not count a sample without the private figure once others have it (a macOS footprint read not answered)', () => {
    const watch = new MemoryWatch()
    const workingSetOnly: ProcessMemorySample = { atMs: 0, type: 'Tab', pid: 2, appWindow: true, workingSetBytes: 1400 * MB }
    watch.add([browser(80 * MB), workingSetOnly], 'boot')
    watch.add([browser(80 * MB), app(300 * MB)], 'deck-source')
    watch.add([browser(80 * MB), workingSetOnly], 'session')
    const summary = watch.summary()
    expect(summary.rendererPeakBytes).toBe(300 * MB)
    expect(summary.rendererPeakBy).toEqual([['deck-source', 300 * MB]])
  })

  it('keeps the renderer peak and median, the helpers summed per sample, and the whole app', () => {
    const watch = new MemoryWatch()
    watch.add([browser(80 * MB), app(200 * MB)], 'boot')
    watch.add([browser(80 * MB), app(300 * MB), helper(500 * MB, 7), helper(40 * MB, 8)], 'deck-source')
    watch.add([browser(80 * MB), app(300 * MB)], 'later, as high')
    watch.add([browser(80 * MB), app(250 * MB), helper(600 * MB, 9)], 'session')
    const summary = watch.summary()
    expect(summary).toEqual({
      samples: 4,
      metric: 'private bytes',
      rendererPeakBytes: 300 * MB,
      rendererMedianBytes: 250 * MB,
      rendererPeakDuring: 'deck-source',
      rendererPeakBy: [
        ['boot', 200 * MB],
        ['deck-source', 300 * MB],
        ['later, as high', 300 * MB],
        ['session', 250 * MB],
      ],
      helperPeakBytes: 600 * MB,
      wholeAppPeakBytes: 930 * MB,
      helperSamples: 2,
      helperPids: [7, 8, 9],
      appPids: [2],
      sharedSamples: 0,
    })
    expect(memoryGateFailures(summary)).toEqual([])
  })

  it('fails a renderer over the limit, in the units the targets use', () => {
    const watch = new MemoryWatch()
    watch.add([app(1201 * MB), helper(100 * MB, 7)], 'engine-mix')
    expect(memoryGateFailures(watch.summary())).toEqual(["the app window's renderer peaked at 1201 MB (private bytes) during engine-mix, over the limit of 1200 MB"])
    expect(memoryGateFailures(watch.summary(), { rendererPeakLimitBytes: 1300 * MB })).toEqual([])
  })

  it('fails a helper in the app window’s process, whether the main process marked it so or only the pids say it', () => {
    const watch = new MemoryWatch()
    // The main process lists one entry with both marks when the pids agree (src/main/diagnostics.ts).
    watch.add([{ ...app(400 * MB), decoderHelper: true }])
    watch.add([app(200 * MB), helper(300 * MB, 7)])
    const summary = watch.summary()
    expect(summary.sharedSamples).toBe(1)
    // Counted once in the whole app, not twice.
    expect(summary.wholeAppPeakBytes).toBe(500 * MB)
    expect(memoryGateFailures(summary)).toEqual(["a decode helper shared the app window's process in 1 of 2 samples"])
  })

  it('needs a helper to have been seen, an app window at all, and says which figure it read', () => {
    const watch = new MemoryWatch()
    watch.add([])
    watch.add([browser(80 * MB)])
    const summary = watch.summary()
    expect(summary.samples).toBe(1)
    expect(memoryGateFailures(summary)).toEqual([
      'the app window never appeared in the memory figures',
      'no decode helper was seen in any sample, so its isolation from the app window is not shown',
    ])
    expect(memoryGateFailures(summary, { requireHelper: false })).toEqual(['the app window never appeared in the memory figures'])

    const linux = new MemoryWatch()
    linux.add([{ atMs: 0, type: 'Tab', pid: 2, appWindow: true, workingSetBytes: 720 * MB }])
    expect(linux.summary().metric).toBe('working set')
    expect(memoryGateFailures(linux.summary(), { requireHelper: false, rendererPeakLimitBytes: 700 * MB })).toEqual(["the app window's renderer peaked at 720 MB (working set), over the limit of 700 MB"])
  })
})
