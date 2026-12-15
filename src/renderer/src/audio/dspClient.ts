/**
 * Promise API over the DSP worker.
 *
 * Jobs run strictly one at a time, first in first out: two analyses or
 * stretches at once would hold two decoded records in memory at the same
 * moment for no gain in throughput. A queued job can be cancelled for free; a
 * running one is cancelled by replacing the worker, which is also how a
 * crashed worker is recovered.
 */
import type { AnalysisStage, AnalyzeResult } from '@dsp/analyze'
import type { DeckSource, DeckSourceFormat } from '@dsp/deckSource'
import type { SynthOptions } from '@dsp/synth'
import type { BeatGrid, GridSuggestion, RecordAnalysis, RecordId } from '@shared/types'
import { discardBuffers } from './discard'
import type { AudioFormat } from '@shared/types'
import type { CodecSupport, DecodeResult, DecodeStreamResult, DecodeWindowResult, DspJob, DspRequest, DspResponse, DspResults, SynthResult } from './dspProtocol'

export class DspCancelledError extends Error {
  constructor(message = 'The job was cancelled.') {
    super(message)
    this.name = 'DspCancelledError'
  }
}

export const isDspCancelled = (error: unknown): error is DspCancelledError => error instanceof DspCancelledError

export interface DspJobOptions {
  /** Aborting rejects the job with DspCancelledError, whether it is queued or running. */
  signal?: AbortSignal
  onProgress?: (fraction: number, stage?: AnalysisStage) => void
}

/** The part of Worker the client uses, so tests can stand in for it. */
export interface WorkerLike {
  postMessage(message: DspRequest, transfer: Transferable[]): void
  terminate(): void
  onmessage: ((event: { data: DspResponse }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
  onmessageerror?: ((event: unknown) => void) | null
}

interface Pending {
  id: number
  job: DspJob
  transfer: Transferable[]
  resolve: (result: never) => void
  reject: (error: Error) => void
  onProgress?: (fraction: number, stage?: AnalysisStage) => void
  signal?: AbortSignal
  onAbort?: () => void
}

function createDspWorker(name = 'selector-dsp'): WorkerLike {
  return new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module', name }) as unknown as WorkerLike
}

const buffersOf = (channels: readonly Float32Array[]): Transferable[] => channels.map((channel) => channel.buffer as ArrayBuffer)

export interface DspClientOptions {
  /**
   * Jobs after which the worker is replaced by a fresh one. What a job leaves
   * behind in the worker (the input of a stretch is 160 MB for a seven-minute
   * record, its working copy half as much again) is only freed when the
   * worker's garbage collector gets to it, or at once when the worker ends.
   */
  recycleAfter?: (job: DspJob) => boolean
}

export class DspClient {
  private worker: WorkerLike | null = null
  private readonly queue: Pending[] = []
  private running: Pending | null = null
  private nextId = 1
  private disposed = false

  constructor(
    private readonly createWorker: () => WorkerLike = () => createDspWorker(),
    private readonly options: DspClientOptions = {},
  ) {}

  /** Jobs waiting or running. */
  get pending(): number {
    return this.queue.length + (this.running ? 1 : 0)
  }

  /** Full analysis of a record. `channels` are copied to the worker, not detached. */
  analyze(
    input: { recordId: RecordId; channels: Float32Array[]; sampleRate: number; grid?: BeatGrid; hintBpm?: number },
    options: DspJobOptions = {},
  ): Promise<AnalyzeResult> {
    return this.enqueue({ op: 'analyze', ...input }, [], options)
  }

  /** Where the beats of a known tempo fall in the audio. `channels` are copied to the worker, not detached. */
  phase(input: { channels: Float32Array[]; sampleRate: number; bpm: number }, options: DspJobOptions = {}): Promise<GridSuggestion> {
    return this.enqueue({ op: 'phase', ...input }, [], options)
  }

  /** Cheap re-analysis after the grid changed. `channels` are copied to the worker, not detached. */
  refresh(
    input: { analysis: RecordAnalysis; channels: Float32Array[]; sampleRate: number; grid: BeatGrid },
    options: DspJobOptions = {},
  ): Promise<RecordAnalysis> {
    return this.enqueue({ op: 'refresh', ...input }, [], options)
  }

  /**
   * Pitch-preserving time-stretch; output length is exactly round(length * ratio).
   * With `transfer` (default) the input arrays are handed to the worker and
   * become unusable here, so pass copies you own. `skipFrames` leading frames
   * are left out of the stretch, and so is everything after `frames` more,
   * which saves cutting them off (a copy) here; the worker frees them.
   */
  stretch(
    input: { channels: Float32Array[]; sampleRate: number; ratio: number; skipFrames?: number; frames?: number },
    options: DspJobOptions & { transfer?: boolean } = {},
  ): Promise<Float32Array[]> {
    return this.enqueue({ op: 'stretch', ...input }, options.transfer === false ? [] : buffersOf(input.channels), options)
  }

  /**
   * The deck source of a span (#16 step 6b): its stretch plan and the span itself, Int16 by default. Cuts the span
   * out of `channels` as `stretch` does; the input arrays are handed to the worker and become unusable here.
   */
  deckSource(
    input: { channels: Float32Array[]; sampleRate: number; ratio: number; skipFrames?: number; frames?: number; format?: DeckSourceFormat },
    options: DspJobOptions = {},
  ): Promise<DeckSource> {
    return this.enqueue({ op: 'deckSource', ...input, format: input.format ?? 'int16' }, buffersOf(input.channels), options)
  }

  /**
   * Decodes a whole WAV or AIFF file with the pure decoders, off the main
   * thread. `bytes` is handed to the worker and becomes unusable here.
   */
  decode(input: { bytes: ArrayBuffer; format: 'wav' | 'aiff' }, options: DspJobOptions = {}): Promise<DecodeResult> {
    return this.enqueue({ op: 'decode', ...input }, [input.bytes], options)
  }

  /** A window of a WAV or AIFF file, read by range by the worker itself; see the `decodeWindow` job. */
  decodeWindow(input: { url: string; fromSec: number; toSec: number }, options: DspJobOptions = {}): Promise<DecodeWindowResult> {
    return this.enqueue({ op: 'decodeWindow', ...input }, [], options)
  }

  /**
   * Streaming decode with WebCodecs (issue #16, step 5) of the record between `fromSec` and `toSec` (default: all
   * of it). `bytes` is handed to the worker; a refused file comes back in the result for the slow path.
   */
  decodeStream(input: { bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number }, options: DspJobOptions = {}): Promise<DecodeStreamResult> {
    return this.enqueue({ op: 'decodeStream', ...input }, [input.bytes], options)
  }

  /** Which WebCodecs audio codecs the worker can decode; null when it has no AudioDecoder at all. */
  codecSupport(codecs: readonly string[], options: DspJobOptions = {}): Promise<CodecSupport> {
    return this.enqueue({ op: 'codecSupport', codecs: [...codecs] }, [], options)
  }

  /** Synthesizes a demo track; with `wav` the result also carries its 16-bit WAV encoding. */
  synth(options: SynthOptions, extra: DspJobOptions & { wav?: boolean } = {}): Promise<SynthResult> {
    return this.enqueue({ op: 'synth', options, wav: extra.wav === true }, [], extra)
  }

  /** Rejects everything outstanding and stops the worker. The client can be used again afterwards. */
  reset(reason = 'The DSP worker was reset.'): void {
    const all = [...(this.running ? [this.running] : []), ...this.queue.splice(0)]
    this.running = null
    this.dropWorker()
    for (const pending of all) this.settle(pending, new DspCancelledError(reason))
  }

  dispose(): void {
    this.reset('The DSP worker was shut down.')
    this.disposed = true
  }

  private enqueue<K extends DspJob['op']>(job: Extract<DspJob, { op: K }>, transfer: Transferable[], options: DspJobOptions): Promise<DspResults[K]> {
    return new Promise<DspResults[K]>((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('The DSP worker has been shut down.'))
        return
      }
      if (options.signal?.aborted) {
        reject(new DspCancelledError())
        return
      }
      const pending: Pending = {
        id: this.nextId++,
        job,
        transfer,
        resolve: resolve as (result: never) => void,
        reject,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      }
      if (options.signal) {
        pending.onAbort = () => this.cancel(pending)
        options.signal.addEventListener('abort', pending.onAbort, { once: true })
      }
      this.queue.push(pending)
      this.pump()
    })
  }

  private settle(pending: Pending, error: Error | null, result?: unknown): void {
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort)
    if (error) pending.reject(error)
    else pending.resolve(result as never)
  }

  private cancel(pending: Pending): void {
    const index = this.queue.indexOf(pending)
    if (index >= 0) {
      this.queue.splice(index, 1)
      this.settle(pending, new DspCancelledError())
      return
    }
    if (this.running !== pending) return
    // The work is synchronous inside the worker; the only way to stop it is to stop the worker.
    this.running = null
    this.dropWorker()
    this.settle(pending, new DspCancelledError())
    this.pump()
  }

  private dropWorker(): void {
    const worker = this.worker
    this.worker = null
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    if ('onmessageerror' in worker) worker.onmessageerror = null
    try {
      worker.terminate()
    } catch {
      /* already gone */
    }
  }

  private fail(message: string): void {
    const pending = this.running
    this.running = null
    // After an uncaught error the worker's state is unknown; the next job gets a fresh one.
    this.dropWorker()
    if (pending) this.settle(pending, new Error(message))
    this.pump()
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker
    const worker = this.createWorker()
    worker.onmessage = (event) => this.receive(event.data)
    worker.onerror = (event) => this.fail(`The DSP worker crashed: ${event?.message || 'unknown error'}`)
    worker.onmessageerror = () => this.fail('The DSP worker sent a message that could not be read.')
    this.worker = worker
    return worker
  }

  private pump(): void {
    if (this.running || this.queue.length === 0) return
    const pending = this.queue.shift() as Pending
    this.running = pending
    try {
      this.ensureWorker().postMessage({ id: pending.id, job: pending.job }, pending.transfer)
    } catch (error) {
      this.fail(`Could not start the DSP job: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private receive(message: DspResponse): void {
    if (message.type === 'discard') {
      // What the worker cut away from a stretch's input, also for a job given up meanwhile: only the page's buffer
      // bin frees it at once (discard.ts).
      discardBuffers(message.buffers)
      return
    }
    const pending = this.running
    if (!pending || message.id !== pending.id) return
    if (message.type === 'progress') {
      pending.onProgress?.(message.fraction, message.stage)
      return
    }
    this.running = null
    if (this.options.recycleAfter?.(pending.job)) {
      // The result has crossed over; everything else the job allocated goes with the worker. The next one is
      // started now, so the job after this does not wait for it.
      this.dropWorker()
      if (!this.disposed) {
        try {
          this.ensureWorker()
        } catch {
          // Created again when the next job needs it, which then reports the failure.
        }
      }
    }
    if (message.type === 'error') this.settle(pending, new Error(message.message))
    else this.settle(pending, null, message.result)
    this.pump()
  }
}

let shared: DspClient | null = null
let deckClient: DspClient | null = null

/** The app-wide client for analysis and the demo synth (one worker, one job at a time). */
export function getDspClient(): DspClient {
  if (!shared) shared = new DspClient()
  return shared
}

/**
 * The client deck preparation uses (decoding fallbacks and time-stretching),
 * with a worker of its own. Jobs are strictly first in, first out per client,
 * and an analysis takes about two seconds: on the shared client a deck asked
 * for while one runs would start that much later. The worker is only created
 * when the first deck is prepared, and replaced after every job, which is what
 * gives the memory of a finished stretch back at once.
 */
export function getDeckDspClient(): DspClient {
  if (!deckClient) deckClient = new DspClient(() => createDspWorker('selector-dsp-decks'), { recycleAfter: (job) => job.op === 'stretch' || job.op === 'deckSource' || job.op === 'decode' || job.op === 'decodeWindow' || job.op === 'decodeStream' })
  return deckClient
}
