import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { API_SHAPE, EVENT_CHANNEL, channelOf, type AppEvent, type SelectorApi } from '@shared/ipc'

const api: Record<string, unknown> = {}
for (const [namespace, methods] of Object.entries(API_SHAPE)) {
  const group: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const method of methods) {
    group[method] = (...args: unknown[]) => ipcRenderer.invoke(channelOf(namespace, method), ...args)
  }
  api[namespace] = group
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
