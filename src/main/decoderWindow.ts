/**
 * The decode helper's window (issue #16, step 4b): a hidden, sandboxed renderer that lives for one job. The scheduling
 * rules are in deckBuilder.ts; this is only the Electron side of one helper.
 *
 * The window has a session of its own (DECODER_PARTITION, in memory only) with nothing but the media protocol on it,
 * no permissions, no navigation and no popups; its preload passes MessagePorts and nothing else
 * (src/preload/decoder.ts). Its page is the `decoder` entry of the renderer build (src/renderer/decoder/).
 */
import { join } from 'node:path'
import { BrowserWindow, MessageChannelMain, ipcMain, session, type IpcMainEvent, type WebContents } from 'electron'
import { DECODER_DONE_CHANNEL, DECODER_JOB_CHANNEL, DECODER_PORT_CHANNEL, DECODER_READY_CHANNEL, type DecoderJob } from '@shared/decoder'
import { MEDIA_SCHEME } from '@shared/ipc'
import { appWindowIcon } from './appIcon'
import type { HelperProcess } from './deckBuilder'
import { serveAudio, type AudioLocator } from './mediaResponse'

/** In memory only (no `persist:`): the helper keeps nothing between runs. */
export const DECODER_PARTITION = 'selector-decoder'

const DEV_SERVER_URL = process.env.ELECTRON_RENDERER_URL
const PAGE_FILE = join(__dirname, '../renderer/decoder/index.html')
// Built with the main process (electron.vite.config.ts): a sandboxed preload must be one file.
const PRELOAD_FILE = join(__dirname, 'decoderPreload.js')

/** Helpers by their webContents id: the IPC listeners are installed once and find their helper here. */
const helpers = new Map<number, { onReady(): void; onDone(): void }>()

/**
 * Once, after `ready`: the helper session serves `selector-media://` (Range-capable, as for the app window) and
 * refuses every permission; the helpers' IPC is routed to them by sender.
 */
export function installDecoderSession(library: AudioLocator): void {
  const helperSession = session.fromPartition(DECODER_PARTITION)
  helperSession.protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      return await serveAudio(request, library)
    } catch (error) {
      console.error('[decoder] media request failed', error)
      return new Response('Internal error', { status: 500 })
    }
  })
  helperSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  helperSession.setPermissionCheckHandler(() => false)
  const route = (event: IpcMainEvent, pick: (helper: { onReady(): void; onDone(): void }) => void): void => {
    // Only a helper's own main frame is listened to; anything else sending on these channels is ignored.
    if (event.senderFrame !== event.sender.mainFrame) return
    const helper = helpers.get(event.sender.id)
    if (helper) pick(helper)
  }
  ipcMain.on(DECODER_READY_CHANNEL, (event) => route(event, (helper) => helper.onReady()))
  ipcMain.on(DECODER_DONE_CHANNEL, (event) => route(event, (helper) => helper.onDone()))
}

/** One helper: a hidden window, loaded at once. */
export function createDecoderHelper(): HelperProcess<WebContents> {
  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 200,
    title: 'XJ Selector decoder',
    // Never shown, but every window of the app carries the XJ icon (src/main/appIcon.test.ts), should one ever be.
    icon: appWindowIcon(),
    skipTaskbar: true,
    webPreferences: {
      preload: PRELOAD_FILE,
      partition: DECODER_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      spellcheck: false,
      // Hidden windows are throttled by default; a decode must run at full speed.
      backgroundThrottling: false,
    },
  })
  const contents = win.webContents
  const id = contents.id
  const doneListeners: (() => void)[] = []
  const goneListeners: ((reason: string) => void)[] = []
  let destroyed = false
  let gone = false
  const markGone = (reason: string): void => {
    if (gone || destroyed) return
    gone = true
    for (const listener of goneListeners) listener(reason)
  }

  let resolveReady: () => void = () => undefined
  let rejectReady: (error: Error) => void = () => undefined
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // Nobody may be listening yet (an idle helper); the scheduler handles the rejection when it uses it.
  ready.catch(() => undefined)
  helpers.set(id, { onReady: () => resolveReady(), onDone: () => doneListeners.forEach((listener) => listener()) })

  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return
    const error = new Error(`its page did not load (${description || code}: ${url})`)
    rejectReady(error)
    markGone(error.message)
  })
  contents.on('preload-error', (_event, _path, error) => {
    rejectReady(new Error(`its preload failed: ${error.message}`))
    markGone(`its preload failed: ${error.message}`)
  })
  contents.on('render-process-gone', (_event, details) => {
    rejectReady(new Error(`its process ended (${details.reason})`))
    markGone(`its process ended: ${details.reason}${details.exitCode ? `, exit code ${details.exitCode}` : ''}`)
  })
  // No 'unresponsive' handler: a stretch is seconds of synchronous work on the helper's thread by design, and a
  // decoder that really hangs is caught by the job's timeout (deckBuilder.ts).
  win.once('closed', () => {
    helpers.delete(id)
    markGone('its window closed')
  })

  if (DEV_SERVER_URL) void win.loadURL(`${DEV_SERVER_URL.replace(/\/$/, '')}/decoder/index.html`).catch(() => undefined)
  else void win.loadFile(PAGE_FILE).catch(() => undefined)

  return {
    ready,
    pid: () => {
      if (destroyed || contents.isDestroyed()) return null
      const pid = contents.getOSProcessId()
      return pid > 0 ? pid : null
    },
    start: (jobId: string, job: DecoderJob, requester: WebContents) => {
      if (destroyed || contents.isDestroyed()) throw new Error('the helper is gone')
      if (requester.isDestroyed()) throw new Error('the window that asked is gone')
      const { port1, port2 } = new MessageChannelMain()
      contents.postMessage(DECODER_JOB_CHANNEL, job, [port1])
      requester.postMessage(DECODER_PORT_CHANNEL, jobId, [port2])
    },
    crash: () => {
      if (!destroyed && !contents.isDestroyed()) contents.forcefullyCrashRenderer()
    },
    onDone: (listener) => doneListeners.push(listener),
    onGone: (listener) => goneListeners.push(listener),
    destroy: () => {
      if (destroyed) return
      destroyed = true
      helpers.delete(id)
      // destroy(), not close(): no unload handlers to wait for, and the process (with the decoder's memory) goes now.
      if (!win.isDestroyed()) win.destroy()
    },
  }
}
