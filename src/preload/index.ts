import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { DECODER_PORT_CHANNEL, DECODER_PORT_KEY } from '@shared/decoder'
import { API_SHAPE, EVENT_CHANNEL, channelOf, importBufferRefusal, type AppEvent, type SelectorApi } from '@shared/ipc'

const api: Record<string, unknown> = {}
for (const [namespace, methods] of Object.entries(API_SHAPE)) {
  const group: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const method of methods) {
    group[method] = (...args: unknown[]) => ipcRenderer.invoke(channelOf(namespace, method), ...args)
  }
  api[namespace] = group
}

// Audio bytes are copied to the main process by the call; bytes it is certain to refuse are stopped here, uncopied.
const sendImportBuffer = (api.library as Record<string, (...args: unknown[]) => Promise<unknown>>).importBuffer
;(api.library as Record<string, unknown>).importBuffer = (playlistId: unknown, file: unknown): Promise<unknown> => {
  const refusal = importBufferRefusal(file)
  return refusal ? Promise.reject(new Error(refusal)) : sendImportBuffer(playlistId, file)
}

// A File cannot cross IPC, so dropped-file paths are resolved here.
;(api.app as Record<string, unknown>).getPathForFile = (file: File): string => {
  try {
    return webUtils.getPathForFile(file)
  } catch {
    return ''
  }
}

// macOS: Electron's process metrics give only the working set, which there counts shared framework pages and is no
// measure of what this window holds. This window can ask for its own private footprint (phys_footprint, what Activity
// Monitor shows as Memory), so its entry gets it as its private bytes (issue #16 step 9: the memory gate compares
// like with like). Other processes keep the working set only.
//
// The read is never waited for: it asks Chromium for a memory dump, which on the nightly macOS runner could take 15 s
// (while a decode helper was going away), and a sampler waiting on it stood still that long. Each call starts a read if
// none is running and answers with the latest figure the window has.
if (process.platform === 'darwin') {
  const diagnostics = api.diagnostics as Record<string, (...args: unknown[]) => Promise<unknown>>
  const getMemory = diagnostics.getMemory
  let footprintBytes: number | undefined
  let reading = false
  const readFootprint = (): void => {
    if (reading) return
    reading = true
    process
      .getProcessMemoryInfo()
      .then((info) => {
        if (Number.isFinite(info.private)) footprintBytes = info.private * 1024
      })
      .catch(() => undefined)
      .finally(() => {
        reading = false
      })
  }
  diagnostics.getMemory = async (): Promise<unknown> => {
    readFootprint()
    const samples = (await getMemory()) as Array<{ pid: number; privateBytes?: number }>
    const own = samples.find((sample) => sample.pid === process.pid)
    if (own && own.privateBytes === undefined && footprintBytes !== undefined) own.privateBytes = footprintBytes
    return samples
  }
}

api.onEvent = (listener: (event: AppEvent) => void): (() => void) => {
  const handler = (_e: IpcRendererEvent, event: AppEvent): void => listener(event)
  ipcRenderer.on(EVENT_CHANNEL, handler)
  return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler)
}

contextBridge.exposeInMainWorld('selector', api as unknown as SelectorApi)

/** The page's window (this build has no DOM types): what a port is posted to its own world through. */
const page = globalThis as unknown as { postMessage(message: unknown, targetOrigin: string, transfer: unknown[]): void }

// A decode helper's result port (issue #16, step 4b; src/shared/decoder.ts). A MessagePort cannot cross the context
// bridge, but it can be posted to the page's own world, which listens for it (src/renderer/src/audio/decoderClient.ts).
ipcRenderer.on(DECODER_PORT_CHANNEL, (event, jobId: unknown) => {
  if (typeof jobId !== 'string' || event.ports.length !== 1) return
  page.postMessage({ [DECODER_PORT_KEY]: jobId }, '*', [...event.ports])
})
