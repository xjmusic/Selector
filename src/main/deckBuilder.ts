/**
 * The decode helper's scheduler in the main process (issue #16, step 4b; the protocol is in src/shared/decoder.ts).
 *
 * Every `decodeAudioData` of the app runs in a hidden window of its own that lives for one job: Chromium's decoder
 * working memory (540–1,110 MB for a ten-minute record, benchmarks/memory/) then lands in a process that is ended
 * right after, so the OS has it back at once, and the renderer that plays the set never holds it. Rules:
 *
 * - **One helper at a time**, jobs in priority order (deck, then Prepare's audition, then the analysis; first come
 *   first served within one), as at the renderer's heavy-audio slot. Two decodes at once were the worst moment step 1
 *   measured; across processes they would be just as bad for the machine.
 * - **The next helper is started ahead** (after a job, when nothing is queued) so a deck does not wait the
 *   ~100 ms a window takes to load. An idle helper that is not used within `idleMs` is let go.
 * - **Free memory gates each launch**: the job's predicted spike against the available memory (`os.freemem()`, or
 *   on macOS what can be reclaimed at once: availableMemory.ts). A launch that does not fit waits a little (a deck
 *   hardly at all: a late deck is worse than paging) and then goes anyway. Every launch is logged with the figures it was decided on.
 * - **Timeout and crash**: a job that runs too long has its helper ended; a helper that crashes ends its job. Either
 *   way the caller gets an error, and the app carries on. A file that breaks the decoder is never retried in the
 *   app's renderer.
 * - A helper that cannot start at all is reported as `unavailable`: the caller then decodes in its own renderer, as
 *   before this step (logged there).
 *
 * No Electron here (src/main/decoderWindow.ts makes the windows), so the rules are unit-tested with fake helpers.
 */
import { awakeTimeout } from './awakeTimeout'
import type { DecoderJob, DecoderJobFacts, DecoderPriority, DecoderRunResult } from '@shared/decoder'

/** One helper process, as the scheduler sees it. `R` is whoever asked (the app window's webContents). */
export interface HelperProcess<R> {
  /** Resolves once the helper's page listens for its job; rejects if it could not be started. */
  readonly ready: Promise<void>
  /** The helper's OS process id, once it has one. */
  pid(): number | null
  /** Hands the job to the helper and its result port to `requester`. Throws if either is gone. */
  start(jobId: string, job: DecoderJob, requester: R): void
  /** The helper says its job is over (the result was acknowledged, or it reported an error to the requester). */
  onDone(listener: () => void): void
  /** The helper went away by itself (crashed, killed, failed to load). */
  onGone(listener: (reason: string) => void): void
  destroy(): void
  /** Smoke runs only: crashes the helper's renderer, to show a crash ends the job and not the app. */
  crash?(): void
}

export interface DeckBuilderOptions<R> {
  spawn(): HelperProcess<R>
  /** Free physical memory now, bytes (`os.freemem()`). */
  freemem(): number
  log(message: string): void
  /** How long an idle helper started ahead is kept. Default 60 s. */
  idleMs?: number
  /** How long a helper may take to load its page. Default 15 s. */
  startTimeoutMs?: number
  /** How often the free-memory gate looks again. Default 250 ms. */
  gatePollMs?: number
}

const MB = 1_000_000
/** The reference crate's length, assumed for a record whose length is not known yet. */
const UNKNOWN_DURATION_SEC = 600
/** An empty helper page: the renderer process and V8 before any audio (measured about 40–60 MB). */
const HELPER_BASE_BYTES = 60 * MB

/** The formats the spike table knows; the library's AudioFormat plus the file extensions that map onto them. */
type SpikeFormat = 'm4a' | 'mp3' | 'flac' | 'ogg' | 'pcm'
const SPIKE_FORMAT_OF: Record<string, SpikeFormat> = { m4a: 'm4a', mp4: 'm4a', aac: 'm4a', mp3: 'mp3', flac: 'flac', ogg: 'ogg', wav: 'pcm', aiff: 'pcm', aif: 'pcm' }

/**
 * What a deck preparation costs the decode helper per minute of audio at its worst, per platform, re-derived in #16
 * step 10e from 584 measured preparations that had the helper to themselves (verify:memory raw samples of every run
 * since step 6b's Int16 decks: 17 local Windows runs, 9 CI runs each on Windows and Linux, 12 on macOS;
 * benchmarks/memory/README.md has the derivation and its table). The last nightly's 92 preparations were measured
 * after the values were chosen and are all below them. The step 10b drift flag showed the old single table (M4A 120, WAV/AIFF 35, others 60
 * MB/min) 22–39% too LOW on the 7 GB macOS runner for MP3, FLAC and Ogg, the machines the free-memory gate protects,
 * and 25–51% too high on Windows and Linux. The platforms differ by up to 2× for one file (M4A: Linux 695, Windows
 * 1,190, macOS 1,483 MB) because their decoders and their memory figures differ (Windows private bytes, macOS private
 * footprint, Linux RssAnon; each is the figure that platform's free memory is spent from), so each platform has its own
 * row. Each value is the smallest multiple of 5 MB/min for which `predictSpikeBytes` is at least 3% above every
 * measured helper peak of that format on that platform: an upper bound (the gate must not start a decode on less
 * memory than it takes), not a typical value, so the typical preparation sits 5–20% below it.
 *
 * Highest measured helper peak for a ten-minute record (MB), and the value chosen (MB per minute):
 *
 *   format     macOS (CI, low tier)   Windows (CI + local)   Linux (CI)
 *   M4A        1,483 → 145            1,190 → 115            695 → 65
 *   FLAC       1,044 → 100              646 → 55             526 → 45
 *   MP3          952 → 95               596 → 55             504 → 45
 *   Ogg          988 → 95               615 → 60             540 → 50
 *   WAV/AIFF     475 → 35               391 → 25             373 → 25
 *
 * WAV and AIFF are read in windows by the app's own decoders (step 4), so their peak follows the play's window, which
 * these facts do not carry: the value covers the longest window measured (the typical one is 25–35% lower).
 * Since 0.1.3 a WAV or AIFF deck (and a streamed MP3 one) is converted to the device rate in the helper (@dsp/resample),
 * which holds the converted span next to the decoded one: about 15 MB more per minute of record (the span at 48 kHz,
 * stereo Float32). Measured with it (a local Windows run and nightly run 50274376135): highest WAV/AIFF peaks 542 MB on
 * Windows (was 391), 648 MB on macOS (was 475), 374 MB on Linux (unchanged); the PCM row is 40, 52 and 25 MB/min.
 * MP3 keeps Chromium's figure although the streaming decoder (#16 step 5, released in 0.1.3) holds about 30% less
 * (Windows, ten minutes: 413–419 MB against 586–595 MB): the helper cannot know before decoding whether the demuxer
 * will refuse the file and hand it to Chromium's whole-file decoder, which needs all of it. The memory report flags
 * only an MP3 preparation above the estimate (scripts/memory-report.mjs, `BOUND_ONLY_FORMATS`).
 * A platform not measured (FreeBSD, …) takes the highest value of any platform; a format not known, the platform's
 * M4A value (the job's facts say "unknown is assumed large").
 */
export const SPIKE_MB_PER_MINUTE: Record<'darwin' | 'win32' | 'linux', Record<SpikeFormat, number>> = {
  darwin: { m4a: 145, flac: 100, mp3: 95, ogg: 95, pcm: 52 },
  win32: { m4a: 115, flac: 55, mp3: 55, ogg: 60, pcm: 40 },
  linux: { m4a: 65, flac: 45, mp3: 45, ogg: 50, pcm: 25 },
}

/** The table's row for a platform: its own, or the highest of every measured platform. */
function spikeRowOf(platform: string): Record<SpikeFormat, number> {
  // Own properties only: a lookup by a name such as 'constructor' must not reach Object.prototype.
  if (Object.hasOwn(SPIKE_MB_PER_MINUTE, platform)) return SPIKE_MB_PER_MINUTE[platform as keyof typeof SPIKE_MB_PER_MINUTE]
  const rows = Object.values(SPIKE_MB_PER_MINUTE)
  const highest = (format: SpikeFormat): number => Math.max(...rows.map((row) => row[format]))
  return { m4a: highest('m4a'), flac: highest('flac'), mp3: highest('mp3'), ogg: highest('ogg'), pcm: highest('pcm') }
}

/**
 * The most a helper is predicted to hold for a job: the gate's figure. An empty helper, the spike per minute of audio
 * for the format on this platform, and the file, which is read whole before it is decoded.
 */
export function predictSpikeBytes(facts: DecoderJobFacts | undefined, platform: string = process.platform): number {
  const minutes = (facts?.durationSec && facts.durationSec > 0 ? facts.durationSec : UNKNOWN_DURATION_SEC) / 60
  const row = spikeRowOf(platform)
  // The format comes from the library's database; anything the table does not own (including 'constructor',
  // 'toString', …, which a plain lookup would find on Object.prototype and turn into NaN) is assumed large.
  const name = (facts?.format ?? '').toLowerCase()
  const perMinute = row[Object.hasOwn(SPIKE_FORMAT_OF, name) ? SPIKE_FORMAT_OF[name] : 'm4a'] * MB
  return HELPER_BASE_BYTES + Math.round(minutes * perMinute) + Math.max(0, facts?.sizeBytes ?? 0)
}

/** How long a launch may wait for free memory before it goes anyway. A deck is needed for the set: it hardly waits. */
export const GATE_MAX_WAIT_MS: Record<DecoderPriority, number> = { deck: 1_000, audition: 10_000, analysis: 30_000 }

/**
 * How long a job may run before its helper is ended. Generous: a ten-minute record takes 1–4 s on the bench, and a
 * slow laptop or an hour-long mix many times that; this only catches a decoder that hangs.
 */
export function jobTimeoutMs(job: Pick<DecoderJob, 'facts'>): number {
  const durationSec = job.facts?.durationSec && job.facts.durationSec > 0 ? job.facts.durationSec : UNKNOWN_DURATION_SEC
  return 60_000 + Math.round(durationSec * 200)
}

const PRIORITY_RANK: Record<DecoderPriority, number> = { deck: 0, audition: 1, analysis: 2 }

interface Queued<R> {
  jobId: string
  job: DecoderJob
  requester: R
  seq: number
  resolve: (result: DecoderRunResult) => void
  cancelled: boolean
  crashForTest: boolean
}

const megabytes = (bytes: number): string => `${Math.round(bytes / MB).toLocaleString('en-US')} MB`
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export class DeckBuilder<R> {
  private readonly queue: Queued<R>[] = []
  private active: { entry: Queued<R>; helper: HelperProcess<R> | null } | null = null
  private idle: HelperProcess<R> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private seq = 0
  private disposed = false
  /** Nobody is asking (the app window closed): no helper is started ahead until the next job. */
  private quiet = false
  /** Pids that were helpers, newest last (a few dozen): memory samples mark them, a helper's exit lags its destroy. */
  private readonly pids: number[] = []
  private readonly idleMs: number
  private readonly startTimeoutMs: number
  private readonly gatePollMs: number

  constructor(private readonly options: DeckBuilderOptions<R>) {
    this.idleMs = options.idleMs ?? 60_000
    this.startTimeoutMs = options.startTimeoutMs ?? 15_000
    this.gatePollMs = options.gatePollMs ?? 250
  }

  /** Queues a job; resolves once its helper is gone (see `DecoderRunResult`). */
  run(jobId: string, job: DecoderJob, requester: R, options: { crashForTest?: boolean } = {}): Promise<DecoderRunResult> {
    if (this.disposed) return Promise.resolve({ ok: false, error: 'The app is closing.', unavailable: true })
    if (this.isKnown(jobId)) return Promise.resolve({ ok: false, error: `A decode job ${jobId} is already running.` })
    this.quiet = false
    return new Promise<DecoderRunResult>((resolve) => {
      this.queue.push({ jobId, job, requester, seq: ++this.seq, resolve, cancelled: false, crashForTest: options.crashForTest === true })
      this.pump()
    })
  }

  /** Stops a job: out of the queue, or its helper ended. Unknown ids are ignored (the job may just have finished). */
  cancel(jobId: string): void {
    const index = this.queue.findIndex((entry) => entry.jobId === jobId)
    if (index >= 0) {
      const [entry] = this.queue.splice(index, 1)
      entry.resolve({ ok: false, error: 'The decode was cancelled.', cancelled: true })
      return
    }
    if (this.active?.entry.jobId !== jobId) return
    // A job still at the memory gate sees the flag there; one with a helper ends now, and `pump` destroys the helper.
    this.active.entry.cancelled = true
    this.activeCancel?.()
  }

  /** Every job of a requester that went away (the app window reloaded or closed). */
  cancelAll(requester: R): void {
    for (const entry of [...this.queue]) if (entry.requester === requester) this.cancel(entry.jobId)
    if (this.active?.entry.requester === requester) this.cancel(this.active.entry.jobId)
  }

  /**
   * The app window closed: every job ends and the idle helper goes, and none is started ahead until a job comes.
   * A hidden helper window would otherwise keep the app alive with no window to show (Windows and Linux quit when
   * the last window closes).
   */
  release(): void {
    this.quiet = true
    for (const entry of [...this.queue]) this.cancel(entry.jobId)
    if (this.active) this.cancel(this.active.entry.jobId)
    this.dropIdle()
  }

  /** Starts a helper ahead of the first job (app start), so the first deck does not wait for one. */
  warm(): void {
    if (this.disposed || this.quiet || this.active || this.idle || this.queue.length > 0) return
    this.idle = this.spawnTracked()
    this.armIdleTimer()
  }

  /** Pids of helper processes (running, idle, and recently ended), for the memory samples. */
  helperPids(): readonly number[] {
    const current = [this.active?.helper?.pid(), this.idle?.pid()].filter((pid): pid is number => typeof pid === 'number')
    for (const pid of current) this.rememberPid(pid)
    return this.pids
  }

  /** Jobs waiting, plus the one running: for tests and diagnostics. */
  get pending(): number {
    return this.queue.length + (this.active ? 1 : 0)
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.queue.splice(0)) entry.resolve({ ok: false, error: 'The app is closing.', cancelled: true })
    if (this.active) this.cancel(this.active.entry.jobId)
    this.dropIdle()
  }

  private activeCancel: (() => void) | null = null

  private isKnown(jobId: string): boolean {
    return this.active?.entry.jobId === jobId || this.queue.some((entry) => entry.jobId === jobId)
  }

  private next(): Queued<R> | undefined {
    if (this.queue.length === 0) return undefined
    let best = 0
    for (let i = 1; i < this.queue.length; i++) {
      const a = this.queue[i]
      const b = this.queue[best]
      if (PRIORITY_RANK[a.job.priority] < PRIORITY_RANK[b.job.priority] || (PRIORITY_RANK[a.job.priority] === PRIORITY_RANK[b.job.priority] && a.seq < b.seq)) best = i
    }
    return this.queue.splice(best, 1)[0]
  }

  private pump(): void {
    if (this.active || this.disposed) return
    const entry = this.next()
    if (!entry) return
    this.active = { entry, helper: null }
    void this.execute(entry).then((result) => {
      const helper = this.active?.helper
      this.active = null
      this.activeCancel = null
      helper?.destroy()
      entry.resolve(result)
      if (this.disposed) return
      // The next helper starts now, while nothing decodes: one helper process at a time, and none waits for a window.
      if (this.queue.length === 0) this.warm()
      this.pump()
    })
  }

  private async execute(entry: Queued<R>): Promise<DecoderRunResult> {
    const { job } = entry
    const what = `${job.kind} ${job.facts?.format ?? 'audio'} "${job.title ?? job.recordId}" (${job.priority})`
    const cancelled = (): DecoderRunResult => ({ ok: false, error: 'The decode was cancelled.', cancelled: true })

    // The gate: the predicted spike against free memory, looked at again for a while if it does not fit.
    const predicted = predictSpikeBytes(job.facts)
    const waitUntil = Date.now() + GATE_MAX_WAIT_MS[job.priority]
    let free = this.options.freemem()
    const firstFree = free
    while (free < predicted && Date.now() < waitUntil && !entry.cancelled && !this.disposed) {
      await sleep(this.gatePollMs)
      free = this.options.freemem()
    }
    if (entry.cancelled || this.disposed) return cancelled()
    const waited = free !== firstFree || free < predicted
    this.options.log(
      `[decoder] ${what}: predicted ${megabytes(predicted)}, free ${megabytes(free)}${
        free >= predicted ? (waited ? ` (was ${megabytes(firstFree)}; waited for it)` : '') : `, starting anyway after waiting ${GATE_MAX_WAIT_MS[job.priority] / 1000} s`
      }`,
    )

    const helper = this.idle ?? this.spawnTracked()
    this.idle = null
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    if (this.active) this.active.helper = helper

    return new Promise<DecoderRunResult>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let cancelStartTimer: (() => void) | undefined
      const finish = (result: DecoderRunResult): void => {
        if (settled) return
        settled = true
        // Both timers: a job that ends early (cancelled, crashed) must not leave its start timer pending for 15 s.
        if (timer !== undefined) clearTimeout(timer)
        cancelStartTimer?.()
        resolve(result)
      }
      this.activeCancel = () => finish({ ...cancelled(), pid: helper.pid() })
      if (entry.cancelled) {
        finish(cancelled())
        return
      }
      let given = false
      helper.onGone((reason) =>
        // Gone before it had its job: it never started (its page or preload failed), which is not the file's fault.
        finish(
          given
            ? { ok: false, error: `The decoder stopped while reading "${job.title ?? job.recordId}" (${reason}).`, pid: helper.pid() }
            : { ok: false, error: `The decoder could not start: ${reason}`, unavailable: true },
        ),
      )
      helper.onDone(() => finish({ ok: true, pid: helper.pid() }))
      timer = setTimeout(() => {
        // Either the page never loaded or the job hangs: both end the helper.
        finish({ ok: false, error: `Reading "${job.title ?? job.recordId}" took longer than ${Math.round(jobTimeoutMs(job) / 1000)} s and was stopped.`, pid: helper.pid() })
      }, jobTimeoutMs(job))
      // Awake time, not wall time: a stalled main process must not give up on a helper whose "ready" is waiting.
      cancelStartTimer = awakeTimeout(this.startTimeoutMs, () => {
        finish({ ok: false, error: `The decoder did not start within ${this.startTimeoutMs / 1000} s.`, unavailable: true })
      })
      const askedAt = Date.now()
      helper.ready.then(
        () => {
          cancelStartTimer?.()
          // A slow start is what sends a record to the app window when it passes the time-out: say so before then.
          const tookMs = Date.now() - askedAt
          if (tookMs >= 2000) this.options.log(`[decoder] helper ready after ${(tookMs / 1000).toFixed(1)} s${settled ? ' (too late: given up)' : ''}`)
          if (settled) return
          try {
            helper.start(entry.jobId, job, entry.requester)
            given = true
            const pid = helper.pid()
            if (pid !== null) this.rememberPid(pid)
            if (entry.crashForTest) helper.crash?.()
          } catch (error) {
            finish({ ok: false, error: `The decoder could not be given its job: ${messageOf(error)}`, pid: helper.pid() })
          }
        },
        (error: unknown) => {
          cancelStartTimer?.()
          finish({ ok: false, error: `The decoder could not start: ${messageOf(error)}`, unavailable: true })
        },
      )
    })
  }

  private spawnTracked(): HelperProcess<R> {
    const helper = this.options.spawn()
    // An idle helper that dies is simply not used; an active one ends its job (see `execute`).
    helper.onGone(() => {
      if (this.idle === helper) this.dropIdle()
    })
    void helper.ready.then(
      () => {
        const pid = helper.pid()
        if (pid !== null) this.rememberPid(pid)
      },
      () => {
        if (this.idle === helper) this.dropIdle()
      },
    )
    return helper
  }

  private armIdleTimer(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.dropIdle(), this.idleMs)
  }

  private dropIdle(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    const idle = this.idle
    this.idle = null
    idle?.destroy()
  }

  private rememberPid(pid: number): void {
    if (this.pids.includes(pid)) return
    this.pids.push(pid)
    if (this.pids.length > 64) this.pids.shift()
  }
}
