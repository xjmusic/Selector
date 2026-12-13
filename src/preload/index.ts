import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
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

api.onEvent = (listener: (event: AppEvent) => void): (() => void) => {
  const handler = (_e: IpcRendererEvent, event: AppEvent): void => listener(event)
  ipcRenderer.on(EVENT_CHANNEL, handler)
  return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler)
}

contextBridge.exposeInMainWorld('selector', api as unknown as SelectorApi)
