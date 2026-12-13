import { AUDIO_EXTENSIONS } from '@shared/types'

export function isAudioFileName(name: string): boolean {
  const dot = name.lastIndexOf('.')
  return dot > 0 && AUDIO_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase())
}

export interface DroppedFile {
  name: string
  /** Absolute path on disk; absent for files that have none (e.g. dragged out of a web page). */
  path?: string
}

export interface DropPlan {
  /**
   * Absolute paths of everything dropped that is on disk: files and folders alike. Nothing is filtered by name here,
   * because a folder has no extension and only the main process can look inside one; it reports what it leaves out.
   */
  paths: string[]
  /** Dropped items without a path on disk (dragged out of a web page, say); the picker is the fallback. */
  withoutPath: number
}

export function planDrop(files: readonly DroppedFile[]): DropPlan {
  const plan: DropPlan = { paths: [], withoutPath: 0 }
  for (const file of files) {
    if (file.path) plan.paths.push(file.path)
    else plan.withoutPath++
  }
  return plan
}

/**
 * The files of a drop with their paths on disk. The renderer cannot read a
 * File's path itself; `pathOf` is the preload's `app.getPathForFile`, passed in
 * so this stays testable. A resolver that throws or returns '' leaves the file pathless.
 */
export function droppedFiles(transfer: Pick<DataTransfer, 'files'> | null, pathOf: (file: File) => string): DroppedFile[] {
  if (!transfer) return []
  return Array.from(transfer.files, (file) => {
    let path = ''
    try {
      path = pathOf(file)
    } catch {
      // Treated like a file without a path.
    }
    return typeof path === 'string' && path !== '' ? { name: file.name, path } : { name: file.name }
  })
}

/** What to tell the human about a drop, and what to do with it. */
export type DropOutcome =
  | { action: 'import'; paths: string[]; notice?: string }
  /** No path could be resolved for anything dropped: the picker is the only way left. */
  | { action: 'picker'; notice: string }
  | { action: 'reject'; error: string }

export function outcomeOfDrop(plan: DropPlan): DropOutcome {
  if (plan.paths.length > 0) {
    if (plan.withoutPath === 0) return { action: 'import', paths: plan.paths }
    const n = plan.withoutPath
    return { action: 'import', paths: plan.paths, notice: `Left out ${n} item${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} not on this computer's disk` }
  }
  if (plan.withoutPath > 0) {
    return { action: 'picker', notice: "What you dropped is not a file on this computer's disk. Choose the files in the picker instead." }
  }
  return { action: 'reject', error: 'Nothing that was dropped can be imported. Drop audio files or a folder of them.' }
}
