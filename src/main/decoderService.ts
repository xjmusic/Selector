/**
 * Wires the decode helper (issue #16, step 4b) into the app: the `decoder` IPC namespace, the helper session, and one
 * `DeckBuilder` for the whole app. See src/shared/decoder.ts for the protocol and deckBuilder.ts for the rules.
 */
import { freemem } from 'node:os'
import { ipcMain, type WebContents } from 'electron'
import { DECODER_JOB_ID } from '@shared/decoder'
import { channelOf } from '@shared/ipc'
import { availableMemoryBytes } from './availableMemory'
import { DeckBuilder } from './deckBuilder'
import { createDecoderHelper, installDecoderSession } from './decoderWindow'
import { isTrustedSender } from './ipc'
import type { AudioLocator } from './mediaResponse'
import { asDecoderJob } from './decoderJob'
import { asString, ValidationError } from './validate'

/** After `ready`. Returns the app's one scheduler (its pids mark the helpers in the memory samples). */
export function installDecoder(library: AudioLocator, options: { smoke: boolean }): DeckBuilder<WebContents> {
  installDecoderSession(library)
  const builder = new DeckBuilder<WebContents>({
    spawn: createDecoderHelper,
    freemem: () => availableMemoryBytes(process.platform, freemem(), () => process.getSystemMemoryInfo()),
    log: (message) => console.log(message),
  })
  const watched = new WeakSet<WebContents>()
  ipcMain.handle(channelOf('decoder', 'run'), async (event, jobId: unknown, job: unknown, test: unknown) => {
    if (!isTrustedSender(event)) throw new Error('decoder.run is not available to this window')
    const id = asString(jobId, 'jobId', { max: 64 })
    if (!DECODER_JOB_ID.test(id)) throw new ValidationError('jobId has the wrong shape')
    const sender = event.sender
    if (!watched.has(sender)) {
      watched.add(sender)
      // A window that reloads or closes takes its jobs with it: their ports went with its page.
      sender.on('destroyed', () => builder.cancelAll(sender))
      sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) builder.cancelAll(sender)
      })
    }
    const crashForTest = options.smoke && typeof test === 'object' && test !== null && (test as { crash?: unknown }).crash === true
    return builder.run(id, asDecoderJob(job), sender, { crashForTest })
  })
  ipcMain.handle(channelOf('decoder', 'cancel'), async (event, jobId: unknown) => {
    if (!isTrustedSender(event)) throw new Error('decoder.cancel is not available to this window')
    builder.cancel(asString(jobId, 'jobId', { max: 64 }))
  })
  return builder
}
