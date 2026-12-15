/**
 * Preload of the decode helper's window (issue #16, step 4b; src/main/decoderWindow.ts). It passes MessagePorts and
 * two signals, nothing else: the helper's page gets its job and the port to the app window, and says when it is
 * listening and when its job is over. No library, no settings, no Node.
 *
 * It imports nothing but 'electron': a sandboxed preload cannot require a chunk beside it, and anything shared with
 * another entry of the build would become one. That is also why it is built with the main process (as
 * out/main/decoderPreload.js; electron.vite.config.ts) rather than beside the app's preload, whose build must stay a
 * single file. The channel names are therefore written out here; src/main/decoderPreload.test.ts checks they are
 * the ones in src/shared/decoder.ts.
 */
import { contextBridge, ipcRenderer } from 'electron'

const JOB_CHANNEL = 'selector:decoder-job'
const READY_CHANNEL = 'selector:decoder-ready'
const DONE_CHANNEL = 'selector:decoder-done'
const JOB_KEY = 'selectorDecoderJob'

/** The page's window (this build has no DOM types): what a port is posted to its own world through. */
const page = globalThis as unknown as { postMessage(message: unknown, targetOrigin: string, transfer: unknown[]): void }

ipcRenderer.on(JOB_CHANNEL, (event, job: unknown) => {
  if (event.ports.length !== 1) return
  page.postMessage({ [JOB_KEY]: job }, '*', [...event.ports])
})

contextBridge.exposeInMainWorld('selectorDecoder', {
  ready: (): void => ipcRenderer.send(READY_CHANNEL),
  done: (): void => ipcRenderer.send(DONE_CHANNEL),
})
