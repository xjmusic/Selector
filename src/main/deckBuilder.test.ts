import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecoderJob, DecoderPriority } from '@shared/decoder'
import { DeckBuilder, GATE_MAX_WAIT_MS, jobTimeoutMs, predictSpikeBytes, SPIKE_MB_PER_MINUTE, type HelperProcess } from './deckBuilder'

const MB = 1_000_000

/** A helper whose life the test drives: load it, finish its job, crash it. */
class FakeHelper implements HelperProcess<string> {
  static made: FakeHelper[] = []
  static nextPid = 100
  readonly ready: Promise<void>
  readonly id = FakeHelper.made.length
  pidValue = FakeHelper.nextPid++
  started: { jobId: string; job: DecoderJob; requester: string }[] = []
  destroyed = false
  crashed = false
  private resolveReady: () => void = () => undefined
  private rejectReady: (error: Error) => void = () => undefined
  private done: (() => void)[] = []
  private gone: ((reason: string) => void)[] = []

  constructor() {
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    this.ready.catch(() => undefined)
    FakeHelper.made.push(this)
  }

  load(): void {
    this.resolveReady()
  }
  failToLoad(message: string): void {
    this.rejectReady(new Error(message))
    for (const listener of this.gone) listener(message)
  }
  finish(): void {
    for (const listener of this.done) listener()
  }
  die(reason: string): void {
    for (const listener of this.gone) listener(reason)
  }
  pid(): number | null {
    return this.destroyed ? null : this.pidValue
  }
  start(jobId: string, job: DecoderJob, requester: string): void {
    this.started.push({ jobId, job, requester })
  }
  onDone(listener: () => void): void {
    this.done.push(listener)
  }
  onGone(listener: (reason: string) => void): void {
    this.gone.push(listener)
  }
  destroy(): void {
    this.destroyed = true
  }
  crash(): void {
    this.crashed = true
  }
}

const job = (priority: DecoderPriority, extra: Partial<DecoderJob> = {}): DecoderJob =>
  ({ kind: 'decode', recordId: `r-${priority}`, title: priority, contextRate: 48000, priority, facts: { format: 'mp3', durationSec: 600, sizeBytes: 10 * MB }, ...extra }) as DecoderJob

/** Lets queued promise callbacks run (the scheduler's awaits) without moving the clock. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

/** What the gate predicts for `job`'s facts on the platform the tests run on, as the gate logs it. */
const JOB_PREDICTED = `${Math.round(predictSpikeBytes({ format: 'mp3', durationSec: 600, sizeBytes: 10 * MB }) / MB).toLocaleString('en-US')} MB`

/**
 * The highest decode-helper peak measured per platform and format for a ten-minute record of the reference crate,
 * with that record's file size (#16 step 10e: every verify:memory run since step 6b, local Windows and the CI nightly
 * on three OSes; benchmarks/memory/README.md). The estimate must stay at or above each: it is the free-memory gate's
 * upper bound. Re-measure and extend this table when a decoder or the job changes, never lower it by hand. WAV/AIFF
 * re-measured in 0.1.3, when the helper started converting decks to the device rate (@dsp/resample).
 */
const HIGHEST_MEASURED: Record<'darwin' | 'win32' | 'linux', Array<[format: string, peakMb: number, fileMb: number]>> = {
  darwin: [['m4a', 1483, 19], ['flac', 1044, 55], ['mp3', 952, 20], ['ogg', 988, 18], ['aiff', 646, 106], ['wav', 648, 106]],
  win32: [['m4a', 1190, 21], ['flac', 646, 56], ['mp3', 596, 24], ['ogg', 615, 18], ['aiff', 542, 106], ['wav', 475, 106]],
  linux: [['m4a', 695, 21], ['flac', 526, 56], ['mp3', 504, 24], ['ogg', 540, 18], ['aiff', 372, 106], ['wav', 374, 106]],
}

describe('predictSpikeBytes and jobTimeoutMs', () => {
  it('scales the predicted spike with the record: the format at its rate on this platform, plus the file and an empty helper', () => {
    const tenMinutes = (format: string, platform = 'win32'): number => predictSpikeBytes({ format, durationSec: 600, sizeBytes: 0 }, platform)
    expect(tenMinutes('mp3')).toBe(60 * MB + 550 * MB)
    expect(tenMinutes('m4a')).toBe(60 * MB + 1150 * MB)
    expect(tenMinutes('M4A')).toBe(tenMinutes('m4a'))
    expect(tenMinutes('aac')).toBe(tenMinutes('m4a'))
    expect(tenMinutes('aif')).toBe(tenMinutes('aiff'))
    expect(tenMinutes('wav')).toBeLessThan(tenMinutes('flac'))
    // The file is read whole before it is decoded.
    expect(predictSpikeBytes({ format: 'mp3', durationSec: 600, sizeBytes: 24 * MB }, 'win32')).toBe(tenMinutes('mp3') + 24 * MB)
    // Unknown length: the reference crate's ten minutes. Unknown format: assumed large (M4A).
    expect(predictSpikeBytes({ format: 'mp3' }, 'win32')).toBe(tenMinutes('mp3'))
    expect(predictSpikeBytes(undefined, 'win32')).toBe(tenMinutes('m4a'))
    expect(predictSpikeBytes({ format: 'opus' }, 'linux')).toBe(tenMinutes('m4a', 'linux'))
    // A name Object.prototype has is not a format or a platform the table knows: still a number, assumed large.
    for (const odd of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(predictSpikeBytes({ format: odd }, 'win32')).toBe(tenMinutes('m4a'))
      expect(predictSpikeBytes({ format: 'mp3', durationSec: 600 }, odd)).toBe(predictSpikeBytes({ format: 'mp3', durationSec: 600 }, 'freebsd'))
    }
    expect(predictSpikeBytes({ format: 'mp3', durationSec: 300, sizeBytes: -5 }, 'win32')).toBe(60 * MB + 275 * MB)
    // The platform the app runs on is the default.
    expect(predictSpikeBytes({ format: 'flac', durationSec: 600 })).toBe(predictSpikeBytes({ format: 'flac', durationSec: 600 }, process.platform))
  })

  it('has a row per measured platform; one not measured takes the highest of every platform', () => {
    for (const format of ['m4a', 'flac', 'mp3', 'ogg', 'wav']) {
      const highest = Math.max(...(['darwin', 'win32', 'linux'] as const).map((platform) => predictSpikeBytes({ format, durationSec: 600 }, platform)))
      expect(predictSpikeBytes({ format, durationSec: 600 }, 'freebsd')).toBe(highest)
    }
    expect(Object.keys(SPIKE_MB_PER_MINUTE).sort()).toEqual(['darwin', 'linux', 'win32'])
  })

  for (const [platform, measured] of Object.entries(HIGHEST_MEASURED)) {
    it(`is an upper bound on ${platform}: at least every helper peak measured there, and not wildly above it`, () => {
      for (const [format, peakMb, fileMb] of measured) {
        const predicted = predictSpikeBytes({ format, durationSec: 600, sizeBytes: fileMb * MB }, platform) / MB
        // At least the highest peak measured (the derivation asks for 3% more; rounding to 5 MB/min gives 3–12%) ...
        expect(predicted, `${platform} ${format}`).toBeGreaterThanOrEqual(peakMb * 1.03)
        // ... and not so far above it that the gate keeps a decode waiting for memory it will not use. WAV and AIFF share
        // one value (the app's own windowed reader), so it is judged against the higher of the two.
        const pcm = (name: string): boolean => name === 'wav' || name === 'aiff'
        const sharedPeakMb = pcm(format) ? Math.max(...measured.filter(([other]) => pcm(other)).map(([, peak]) => peak)) : peakMb
        expect(predicted, `${platform} ${format}`).toBeLessThanOrEqual(sharedPeakMb * 1.15)
      }
    })
  }

  it('gives a long record longer before it is stopped, and never less than a minute', () => {
    expect(jobTimeoutMs({ facts: { durationSec: 600 } })).toBe(180_000)
    expect(jobTimeoutMs({ facts: { durationSec: 3600 } })).toBe(780_000)
    expect(jobTimeoutMs({})).toBe(180_000)
    expect(jobTimeoutMs({ facts: { durationSec: 0 } })).toBe(180_000)
    expect(jobTimeoutMs({ facts: { durationSec: 1 } })).toBeGreaterThanOrEqual(60_000)
  })
})

describe('DeckBuilder', () => {
  let free = 32_000 * MB
  let logs: string[] = []
  const builder = (options: { idleMs?: number } = {}): DeckBuilder<string> =>
    new DeckBuilder<string>({ spawn: () => new FakeHelper(), freemem: () => free, log: (message) => logs.push(message), startTimeoutMs: 5000, gatePollMs: 100, ...options })

  beforeEach(() => {
    vi.useFakeTimers()
    FakeHelper.made = []
    free = 32_000 * MB
    logs = []
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs a job in a helper, answers with its pid once the helper is done, and destroys it', async () => {
    const decks = builder()
    const result = decks.run('j1', job('deck'), 'app')
    await settle()
    const [helper] = FakeHelper.made
    expect(helper.started).toEqual([])
    helper.load()
    await settle()
    expect(helper.started.map((entry) => [entry.jobId, entry.requester])).toEqual([['j1', 'app']])
    helper.finish()
    await expect(result).resolves.toEqual({ ok: true, pid: helper.pidValue })
    expect(helper.destroyed).toBe(true)
    expect(logs[0]).toMatch(new RegExp(`^\\[decoder\\] decode mp3 "deck" \\(deck\\): predicted ${JOB_PREDICTED}, free 32,000 MB$`))
  })

  it('runs one helper at a time, deck before audition before analysis, first come first served within one', async () => {
    const decks = builder()
    const order: string[] = []
    const results = [
      decks.run('a1', job('analysis'), 'app'),
      decks.run('u1', job('audition'), 'app'),
      decks.run('a2', job('analysis'), 'app'),
      decks.run('d1', job('deck'), 'app'),
      decks.run('d2', job('deck'), 'app'),
    ]
    // a1 started at once (nothing else was queued yet); the rest wait for it.
    for (let step = 0; step < 5; step++) {
      await settle()
      const running = FakeHelper.made.filter((helper) => !helper.destroyed && helper.started.length > 0)
      const loading = FakeHelper.made.filter((helper) => !helper.destroyed && helper.started.length === 0)
      expect(running.length).toBeLessThanOrEqual(1)
      for (const helper of loading) helper.load()
      await settle()
      const active = FakeHelper.made.find((helper) => !helper.destroyed && helper.started.length > 0)
      expect(active).toBeDefined()
      expect(FakeHelper.made.filter((helper) => !helper.destroyed && helper.started.length > 0)).toHaveLength(1)
      order.push(active!.started[0].jobId)
      active!.finish()
      await settle()
    }
    expect(order).toEqual(['a1', 'd1', 'd2', 'u1', 'a2'])
    for (const result of results) await expect(result).resolves.toMatchObject({ ok: true })
  })

  it('starts the next helper ahead once nothing is queued, uses it for the next job, and lets it go when idle', async () => {
    const decks = builder({ idleMs: 30_000 })
    decks.warm()
    expect(FakeHelper.made).toHaveLength(1)
    FakeHelper.made[0].load()
    const first = decks.run('j1', job('deck'), 'app')
    await settle()
    // The one started ahead takes the job: no second window.
    expect(FakeHelper.made).toHaveLength(1)
    expect(FakeHelper.made[0].started).toHaveLength(1)
    FakeHelper.made[0].finish()
    await first
    await settle()
    // The next one is started now, while nothing decodes.
    expect(FakeHelper.made).toHaveLength(2)
    expect(FakeHelper.made[1].destroyed).toBe(false)
    FakeHelper.made[1].load()
    await settle()
    expect(decks.helperPids()).toEqual([FakeHelper.made[0].pidValue, FakeHelper.made[1].pidValue])
    vi.advanceTimersByTime(30_000)
    expect(FakeHelper.made[1].destroyed).toBe(true)
  })

  it('waits for free memory when the predicted spike does not fit, and goes anyway after the wait (logged)', async () => {
    const decks = builder()
    free = 100 * MB
    const result = decks.run('j1', job('audition'), 'app')
    await settle()
    expect(FakeHelper.made).toHaveLength(0)
    vi.advanceTimersByTime(1000)
    await settle()
    expect(FakeHelper.made).toHaveLength(0)
    free = 2_000 * MB
    vi.advanceTimersByTime(100)
    await settle()
    expect(FakeHelper.made).toHaveLength(1)
    expect(logs[0]).toMatch(new RegExp(`predicted ${JOB_PREDICTED}, free 2,000 MB \\(was 100 MB; waited for it\\)$`))
    FakeHelper.made[0].load()
    await settle()
    FakeHelper.made[0].finish()
    await expect(result).resolves.toMatchObject({ ok: true })

    // Never enough: a deck waits a second at most, then goes.
    free = 100 * MB
    const deck = decks.run('j2', job('deck'), 'app')
    await settle()
    vi.advanceTimersByTime(GATE_MAX_WAIT_MS.deck + 100)
    await settle()
    expect(logs[1]).toMatch(/free 100 MB, starting anyway after waiting 1 s$/)
    const helper = FakeHelper.made.find((candidate) => !candidate.destroyed)!
    helper.load()
    await settle()
    helper.finish()
    await expect(deck).resolves.toMatchObject({ ok: true })
  })

  it('ends a job whose helper crashes with an error for the caller, and goes on with the next', async () => {
    const decks = builder()
    const crashed = decks.run('j1', job('deck', { title: 'Bad File' }), 'app')
    const next = decks.run('j2', job('deck'), 'app')
    await settle()
    FakeHelper.made[0].load()
    await settle()
    FakeHelper.made[0].die('its process ended: crashed, exit code 3')
    await expect(crashed).resolves.toEqual({ ok: false, error: 'The decoder stopped while reading "Bad File" (its process ended: crashed, exit code 3).', pid: FakeHelper.made[0].pidValue })
    expect(FakeHelper.made[0].destroyed).toBe(true)
    await settle()
    const second = FakeHelper.made[1]
    second.load()
    await settle()
    expect(second.started[0].jobId).toBe('j2')
    second.finish()
    await expect(next).resolves.toMatchObject({ ok: true })
  })

  it('stops a job that runs too long, and reports a helper that never loads as unavailable', async () => {
    const decks = builder()
    const slow = decks.run('j1', job('deck', { title: 'Slow', facts: { durationSec: 1 } }), 'app')
    await settle()
    FakeHelper.made[0].load()
    await settle()
    vi.advanceTimersByTime(jobTimeoutMs({ facts: { durationSec: 1 } }))
    await expect(slow).resolves.toMatchObject({ ok: false, error: 'Reading "Slow" took longer than 60 s and was stopped.' })
    expect(FakeHelper.made[0].destroyed).toBe(true)

    const never = decks.run('j2', job('deck'), 'app')
    await settle()
    vi.advanceTimersByTime(5000)
    await expect(never).resolves.toEqual({ ok: false, error: 'The decoder did not start within 5 s.', unavailable: true })

    const broken = decks.run('j3', job('deck'), 'app')
    await settle()
    FakeHelper.made[FakeHelper.made.length - 1].failToLoad('its page did not load (ERR_FILE_NOT_FOUND)')
    await expect(broken).resolves.toMatchObject({ ok: false, unavailable: true, error: 'The decoder could not start: its page did not load (ERR_FILE_NOT_FOUND)' })
  })

  it('cancels a queued job without a helper and a running one by ending its helper; unknown ids are ignored', async () => {
    const decks = builder()
    const running = decks.run('j1', job('deck'), 'app')
    const queued = decks.run('j2', job('analysis'), 'app')
    await settle()
    FakeHelper.made[0].load()
    await settle()
    decks.cancel('nobody')
    decks.cancel('j2')
    await expect(queued).resolves.toEqual({ ok: false, error: 'The decode was cancelled.', cancelled: true })
    expect(FakeHelper.made).toHaveLength(1)
    decks.cancel('j1')
    await expect(running).resolves.toMatchObject({ ok: false, cancelled: true })
    expect(FakeHelper.made[0].destroyed).toBe(true)
  })

  it('leaves no timer behind for a job that ended before its helper loaded (cancelled while starting)', async () => {
    const decks = builder({ idleMs: 60_000 })
    const result = decks.run('j1', job('deck'), 'app')
    await settle()
    decks.cancel('j1')
    await expect(result).resolves.toMatchObject({ ok: false, cancelled: true })
    await settle()
    // Only the idle timer of the helper started ahead: neither the job's timeout nor its start timer.
    expect(vi.getTimerCount()).toBe(1)
    decks.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("cancels everything of a window that went away, and nobody else's", async () => {
    const decks = builder()
    const mine = [decks.run('a', job('deck'), 'app'), decks.run('b', job('analysis'), 'app')]
    const theirs = decks.run('c', job('analysis'), 'other')
    await settle()
    FakeHelper.made[0].load()
    await settle()
    decks.cancelAll('app')
    for (const result of mine) await expect(result).resolves.toMatchObject({ cancelled: true })
    await settle()
    const helper = FakeHelper.made.find((candidate) => !candidate.destroyed)!
    helper.load()
    await settle()
    expect(helper.started[0].requester).toBe('other')
    helper.finish()
    await expect(theirs).resolves.toMatchObject({ ok: true })
  })

  it('refuses a job id that is already queued, and everything once disposed', async () => {
    const decks = builder()
    const first = decks.run('same', job('deck'), 'app')
    await expect(decks.run('same', job('deck'), 'app')).resolves.toMatchObject({ ok: false, error: 'A decode job same is already running.' })
    decks.dispose()
    await expect(first).resolves.toMatchObject({ cancelled: true })
    await expect(decks.run('later', job('deck'), 'app')).resolves.toMatchObject({ ok: false, unavailable: true })
  })

  it('crashes the helper on request (smoke runs), once it has its job', async () => {
    const decks = builder()
    const result = decks.run('j1', job('deck'), 'app', { crashForTest: true })
    await settle()
    FakeHelper.made[0].load()
    await settle()
    expect(FakeHelper.made[0].crashed).toBe(true)
    FakeHelper.made[0].die('crashed')
    await expect(result).resolves.toMatchObject({ ok: false })
  })

  it('lets everything go when the app window closes, and starts no helper ahead until the next job', async () => {
    const decks = builder()
    decks.warm()
    const running = decks.run('j1', job('deck'), 'app')
    await settle()
    FakeHelper.made[0].load()
    await settle()
    decks.release()
    await expect(running).resolves.toMatchObject({ cancelled: true })
    await settle()
    expect(FakeHelper.made.every((helper) => helper.destroyed)).toBe(true)
    decks.warm()
    expect(FakeHelper.made.filter((helper) => !helper.destroyed)).toHaveLength(0)
    const later = decks.run('j2', job('deck'), 'app')
    await settle()
    const helper = FakeHelper.made.find((candidate) => !candidate.destroyed)!
    helper.load()
    await settle()
    helper.finish()
    await expect(later).resolves.toMatchObject({ ok: true })
  })
})
