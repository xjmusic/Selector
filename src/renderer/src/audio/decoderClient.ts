/**
 * The app window's side of the decode helper (issue #16, step 4b; protocol in src/shared/decoder.ts): a job goes to
 * the main process, which runs it in a hidden window of its own; the result comes back over a MessagePort straight
 * from that window, its buffers transferred, and this page acknowledges it so the helper can go.
 *
 * Nothing here decodes. When no helper can be started at all (`DecoderUnavailableError`), callers decode in this
 * renderer as before the step, and say so in the console; any other failure (the file is bad, the helper crashed or
 * hung) is the caller's error, because a file that breaks the decoder must not get a second go in the app's renderer.
 */
import { DECODER_PORT_KEY, type DecoderJob, type DecoderJobFacts, type DecoderMessage, type DecoderRunResult, type DecoderStage } from '@shared/decoder'
import type { RecordAudio } from '@shared/types'

export class DecoderUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DecoderUnavailableError'
  }
}

export const isDecoderUnavailable = (error: unknown): error is DecoderUnavailableError => error instanceof DecoderUnavailableError

/** The part of MessagePort used, so tests can stand in for it. */
export interface PortLike {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown): void
  start(): void
  close(): void
}

/** The part of `window.selector.decoder` used. */
export interface DecoderBridge {
  run(jobId: string, job: DecoderJob, test?: { crash?: boolean }): Promise<DecoderRunResult>
  cancel(jobId: string): Promise<void>
}

export interface DecoderRunOptions {
  signal?: AbortSignal
  onProgress?: (stage: DecoderStage, fraction: number) => void
  /** Smoke runs only: the helper is crashed once it has the job (the main process ignores this otherwise). */
  crashForTest?: boolean
}

/** What the main process gates a helper's launch on, from what the library knows of the file. */
export function decoderFactsOf(audio: Partial<Pick<RecordAudio, 'format' | 'sizeBytes' | 'durationSec'>> | null | undefined): { facts?: DecoderJobFacts } {
  if (!audio) return {}
  const facts: DecoderJobFacts = {
    ...(audio.format ? { format: audio.format } : {}),
    ...(typeof audio.sizeBytes === 'number' && audio.sizeBytes >= 0 ? { sizeBytes: audio.sizeBytes } : {}),
    ...(typeof audio.durationSec === 'number' && audio.durationSec > 0 ? { durationSec: audio.durationSec } : {}),
  }
  return Object.keys(facts).length > 0 ? { facts } : {}
}

export type DecoderResult = Extract<DecoderMessage, { type: 'decoded' | 'prepared' }>

const abortError = (): DOMException => new DOMException('The decode was cancelled.', 'AbortError')

let jobSeq = 0

export class DecoderClient {
  private readonly waiting = new Map<string, (port: PortLike) => void>()
  /** Ports that arrived before anyone waited for them (the main process can be quicker than this page's await). */
  private readonly early = new Map<string, PortLike>()

  constructor(private readonly bridge: () => DecoderBridge | null) {}

  /** A helper can be asked: the app window's preload exposes the bridge (not in unit tests). */
  get available(): boolean {
    return this.bridge() !== null
  }

  /** Called with each job's port as it arrives (see `installDecoderPorts`). */
  receivePort(jobId: string, port: PortLike): void {
    const waiter = this.waiting.get(jobId)
    if (waiter) {
      this.waiting.delete(jobId)
      waiter(port)
    } else {
      this.early.set(jobId, port)
    }
  }

  /** Runs a job in a helper. Rejects with the helper's message, an AbortError, or `DecoderUnavailableError`. */
  run<K extends DecoderJob['kind']>(job: DecoderJob & { kind: K }, options: DecoderRunOptions = {}): Promise<Extract<DecoderResult, { type: K extends 'decode' ? 'decoded' : 'prepared' }>> {
    const bridge = this.bridge()
    if (!bridge) return Promise.reject(new DecoderUnavailableError('there is no decoder bridge in this window'))
    if (options.signal?.aborted) return Promise.reject(abortError())
    const jobId = `job-${Date.now().toString(36)}-${++jobSeq}`
    return new Promise((resolve, reject) => {
      let settled = false
      let port: PortLike | null = null
      const finish = (error: Error | null, result?: DecoderResult): void => {
        if (settled) return
        settled = true
        this.waiting.delete(jobId)
        this.early.delete(jobId)
        options.signal?.removeEventListener('abort', onAbort)
        if (error) {
          // A result that arrived anyway (cancelled at the last moment) is dropped with the port.
          port?.close()
          reject(error)
        } else resolve(result as never)
      }
      const onAbort = (): void => {
        void bridge.cancel(jobId).catch(() => undefined)
        finish(abortError())
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const attach = (received: PortLike): void => {
        port = received
        if (settled) {
          received.close()
          return
        }
        received.onmessage = (event) => {
          const message = event.data as DecoderMessage
          if (!message || typeof message !== 'object') return
          if (message.type === 'progress') {
            if (!settled) options.onProgress?.(message.stage, message.fraction)
            return
          }
          // Whatever the outcome, the helper may go now: it waits for this before telling the main process.
          received.postMessage({ type: 'ack' })
          received.close()
          if (message.type === 'error') finish(new Error(message.message))
          else finish(null, message)
        }
        received.start()
      }
      const early = this.early.get(jobId)
      if (early) {
        this.early.delete(jobId)
        attach(early)
      } else {
        this.waiting.set(jobId, attach)
      }

      bridge.run(jobId, job, options.crashForTest ? { crash: true } : undefined).then(
        (result) => {
          if (settled) return
          if (result.ok) finish(new Error('the decoder ended without a result'))
          else if (result.cancelled) finish(abortError())
          else if (result.unavailable) finish(new DecoderUnavailableError(result.error))
          else finish(new Error(result.error))
        },
        (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
      )
    })
  }
}

let shared: DecoderClient | null = null
let installed = false

/** The page's one client. Ports reach it from the preload through `window.postMessage`. */
export function getDecoderClient(): DecoderClient {
  if (!shared) {
    shared = new DecoderClient(() => (typeof window !== 'undefined' ? ((window.selector as { decoder?: DecoderBridge } | undefined)?.decoder ?? null) : null))
    installDecoderPorts(shared)
  }
  return shared
}

function installDecoderPorts(client: DecoderClient): void {
  if (installed || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  installed = true
  window.addEventListener('message', (event: MessageEvent) => {
    // Only what this window's own preload posted: same window, our key, exactly one port.
    if (event.source !== window || !event.data || typeof event.data !== 'object') return
    const jobId = (event.data as Record<string, unknown>)[DECODER_PORT_KEY]
    if (typeof jobId !== 'string' || event.ports.length !== 1) return
    client.receivePort(jobId, event.ports[0] as unknown as PortLike)
  })
}
