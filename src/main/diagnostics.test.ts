import { describe, expect, it } from 'vitest'
import { linuxPrivateBytes, memorySamplesOf } from './diagnostics'

describe('memorySamplesOf (app.getAppMetrics as ProcessMemorySample)', () => {
  it('turns Electron kilobytes into bytes and marks the app window', () => {
    const samples = memorySamplesOf(
      [
        { pid: 10, type: 'Browser', memory: { workingSetSize: 100_000, privateBytes: 80_000 } },
        { pid: 11, type: 'Tab', memory: { workingSetSize: 300_000, privateBytes: 250_000 } },
        { pid: 12, type: 'Tab', memory: { workingSetSize: 50_000 } },
      ],
      1234,
      11,
    )
    expect(samples).toEqual([
      { atMs: 1234, type: 'Browser', pid: 10, workingSetBytes: 102_400_000, privateBytes: 81_920_000 },
      { atMs: 1234, type: 'Tab', pid: 11, appWindow: true, workingSetBytes: 307_200_000, privateBytes: 256_000_000 },
      // No privateBytes off Windows: absent, not zero, so a report can tell "not measured" from "nothing".
      { atMs: 1234, type: 'Tab', pid: 12, workingSetBytes: 51_200_000 },
    ])
  })

  it('names utility services (the audio service lives there) and nothing else', () => {
    const [utility, gpu] = memorySamplesOf(
      [
        { pid: 20, type: 'Utility', serviceName: 'audio.mojom.AudioService', name: 'Audio Service', memory: { workingSetSize: 1 } },
        { pid: 21, type: 'GPU', name: 'GPU', memory: { workingSetSize: 1 } },
      ],
      0,
      null,
    )
    expect(utility.name).toBe('audio.mojom.AudioService')
    expect(gpu.name).toBeUndefined()
    expect(gpu.appWindow).toBeUndefined()
  })

  it('leaves out a process that has no memory figures yet', () => {
    expect(memorySamplesOf([{ pid: 1, type: 'Tab' }, { pid: 2, type: 'Tab', memory: { workingSetSize: Number.NaN } }], 0, 1)).toEqual([])
  })

  it('marks the decode helpers, and a pid that is both the app window and a helper as both (never expected)', () => {
    const samples = memorySamplesOf(
      [
        { pid: 11, type: 'Tab', memory: { workingSetSize: 1 } },
        { pid: 30, type: 'Tab', memory: { workingSetSize: 2 } },
        { pid: 31, type: 'Tab', memory: { workingSetSize: 3 } },
      ],
      0,
      11,
      [30, 11, 99],
    )
    expect(samples.map((sample) => [sample.pid, sample.appWindow ?? false, sample.decoderHelper ?? false])).toEqual([
      [11, true, true],
      [30, false, true],
      [31, false, false],
    ])
  })
})

describe('linuxPrivateBytes (issue #16, step 9)', () => {
  const status = ['Name:\telectron', 'VmRSS:\t  412340 kB', 'RssAnon:\t  301000 kB', 'RssFile:\t  101000 kB', 'RssShmem:\t   10340 kB', ''].join('\n')

  it('reads the resident memory the process alone owns, in bytes', () => {
    expect(linuxPrivateBytes(42, (path) => (path === '/proc/42/status' ? status : ''))).toBe(301000 * 1024)
  })

  it('is undefined for a process that is gone or a status without the line', () => {
    expect(
      linuxPrivateBytes(43, () => {
        throw new Error('ENOENT')
      }),
    ).toBeUndefined()
    expect(linuxPrivateBytes(44, () => 'Name:\telectron\nVmRSS:\t 1 kB\n')).toBeUndefined()
    expect(linuxPrivateBytes(45, () => 'RssAnon:\t garbage kB\n')).toBeUndefined()
  })

  it('fills in private bytes where Electron reports none, and never overrides what it does report', () => {
    const samples = memorySamplesOf(
      [
        { pid: 10, type: 'Tab', memory: { workingSetSize: 100_000 } },
        { pid: 11, type: 'Tab', memory: { workingSetSize: 100_000, privateBytes: 5 } },
        { pid: 12, type: 'GPU', memory: { workingSetSize: 100_000 } },
      ],
      0,
      10,
      [],
      (pid) => (pid === 12 ? undefined : 7_000),
    )
    expect(samples.map((sample) => sample.privateBytes)).toEqual([7_000, 5 * 1024, undefined])
  })
})
