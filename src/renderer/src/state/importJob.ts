/**
 * The import of the user's own music: one job at a time, shared by everything
 * that can start one (a drop on any screen, the Library's buttons, the File
 * menu). Its state lives outside the components because an import of a few
 * hundred files outlives the screen it was started from.
 */
import { create } from 'zustand'
import type { ImportMode, ImportProgress, ImportResult, PlaylistId } from '@shared/types'
import { errorMessage, toast } from './toasts'

interface ImportJobState {
  /** Set while the picker is open or an import is running. */
  importId: string | null
  /** Latest progress of the running import; null until the first event, and while the picker is open. */
  progress: ImportProgress | null
  /** True from the moment Cancel is pressed until the import winds down. */
  cancelling: boolean
  /** The outcome of the last import, kept until dismissed or until the next one starts. */
  result: ImportResult | null
}

export const useImportJob = create<ImportJobState>(() => ({ importId: null, progress: null, cancelling: false, result: null }))

let listening = false
function listen(): void {
  if (listening) return
  listening = true
  window.selector.onEvent((event) => {
    if (event.type !== 'import-progress') return
    // Progress of an import this window did not start (or one already over) is not ours to show.
    if (event.progress.importId === useImportJob.getState().importId) useImportJob.setState({ progress: event.progress })
  })
}

export interface StartImportOptions {
  /** A local playlist to import into; without one the main process files by folder name, loose files into "Imports". */
  playlistId?: PlaylistId
  /** Which picker to show when no paths are given. */
  pick?: 'files' | 'folder'
  /** Leave the files where they are, or copy them into the library. Without it the main process uses the setting. */
  mode?: ImportMode
}

/**
 * Imports the given absolute paths (files and folders), or shows a picker when
 * `paths` is null. Resolves to the result; null when the picker was cancelled,
 * when another import is running, or when it failed (shown as a toast).
 */
export async function startImport(paths: string[] | null, options: StartImportOptions = {}): Promise<ImportResult | null> {
  if (useImportJob.getState().importId) {
    toast.info('An import is already running. Wait for it to finish, or cancel it.')
    return null
  }
  listen()
  const importId = `import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  useImportJob.setState({ importId, progress: null, cancelling: false })
  try {
    const result = await window.selector.library.importPaths(paths, { importId, ...options })
    // A cancelled picker leaves the previous summary where it was.
    if (result) useImportJob.setState({ result })
    return result
  } catch (error) {
    toast.error(`Import failed: ${errorMessage(error)}`)
    return null
  } finally {
    useImportJob.setState({ importId: null, progress: null, cancelling: false })
  }
}

/** Stops the running import after the files in hand; what was imported so far stays. */
export function cancelImport(): void {
  const { importId, cancelling } = useImportJob.getState()
  if (!importId || cancelling) return
  useImportJob.setState({ cancelling: true })
  void window.selector.library.cancelImport(importId).catch((error: unknown) => {
    useImportJob.setState({ cancelling: false })
    toast.error(`Could not cancel the import: ${errorMessage(error)}`)
  })
}

export function dismissImportResult(): void {
  useImportJob.setState({ result: null })
}
