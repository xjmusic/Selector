/**
 * The decode helper's page (issue #16, step 4b): a hidden window that runs one job (job.ts) and is then destroyed by
 * the main process (src/main/deckBuilder.ts). The job and its port to the app window arrive from the preload
 * (src/preload/decoder.ts) through `window.postMessage`; the result goes straight to the app window over the port.
 */
import { DECODER_JOB_KEY, type DecoderJob, type DecoderMessage, type DecoderReply } from '@shared/decoder'
import { runDecoderJob } from './job'

interface DecoderBridge {
  ready(): void
  done(): void
}

const bridge = (window as unknown as { selectorDecoder: DecoderBridge }).selectorDecoder
/** After a final message the app window acknowledges it; if it never does (it went away), the helper still goes. */
const ACK_TIMEOUT_MS = 10_000
/** Progress is posted at most once per percent: the stretch reports far more often than anyone can show. */
const progressStep = 0.01

let busy = false

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || !event.data || typeof event.data !== 'object') return
  const job = (event.data as Record<string, unknown>)[DECODER_JOB_KEY] as DecoderJob | undefined
  const port = event.ports[0]
  if (!job || !port || busy) return
  busy = true
  void run(job, port)
})

async function run(job: DecoderJob, port: MessagePort): Promise<void> {
  let finished = false
  const done = (): void => {
    if (finished) return
    finished = true
    bridge.done()
  }
  port.onmessage = (event: MessageEvent<DecoderReply>) => {
    if (event.data?.type === 'ack') done()
  }
  port.start()
  const final = (message: DecoderMessage, transfer: ArrayBuffer[] = []): void => {
    try {
      port.postMessage(message, transfer)
    } catch {
      // A buffer the platform will not let go (an AudioBuffer's own channel data): copied instead. The copy is
      // this process's memory, which goes with it in a moment.
      port.postMessage(message)
    }
    setTimeout(done, ACK_TIMEOUT_MS)
  }
  let lastStage = ''
  let lastFraction = -1
  try {
    const { message, transfer } = await runDecoderJob(job, {
      progress: (stage, fraction) => {
        if (stage === lastStage && fraction - lastFraction < progressStep && fraction < 1) return
        lastStage = stage
        lastFraction = fraction
        port.postMessage({ type: 'progress', stage, fraction } satisfies DecoderMessage)
      },
    })
    final(message, transfer)
  } catch (error) {
    final({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

// Listening: the main process may hand over a job now.
bridge.ready()
