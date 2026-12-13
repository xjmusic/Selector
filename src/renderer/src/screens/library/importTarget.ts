import { AUDIO_EXTENSIONS, type Playlist, type PlaylistId } from '@shared/types'

export const DEFAULT_IMPORT_PLAYLIST_NAME = 'Imports'

export type ImportTarget = { kind: 'existing'; playlistId: PlaylistId } | { kind: 'create'; name: string }

/**
 * Audio can only be imported into a local playlist (ipc: importFiles). Use the
 * selected playlist when it is local, otherwise the conventional "Imports"
 * playlist, otherwise the first local one, otherwise ask for "Imports" to be created.
 */
export function resolveImportTarget(playlists: readonly Playlist[], selectedId: PlaylistId | undefined): ImportTarget {
  const locals = playlists.filter((p) => p.provider === 'local')
  const selected = locals.find((p) => p.id === selectedId)
  const target = selected ?? locals.find((p) => p.name === DEFAULT_IMPORT_PLAYLIST_NAME) ?? locals[0]
  return target ? { kind: 'existing', playlistId: target.id } : { kind: 'create', name: DEFAULT_IMPORT_PLAYLIST_NAME }
}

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
  /** Absolute paths of dropped audio files, ready for importFiles/attachAudio. */
  paths: string[]
  /** Audio files without a path on disk; the picker is the fallback. */
  audioWithoutPath: number
  /** Dropped files that are not audio. */
  ignored: number
}

export function planDrop(files: readonly DroppedFile[]): DropPlan {
  const plan: DropPlan = { paths: [], audioWithoutPath: 0, ignored: 0 }
  for (const file of files) {
    if (!isAudioFileName(file.name)) plan.ignored++
    else if (file.path) plan.paths.push(file.path)
    else plan.audioWithoutPath++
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
  /** No path could be resolved for any audio file: the picker is the only way left. */
  | { action: 'picker'; notice: string }
  | { action: 'reject'; error: string }

const files = (count: number): string => `${count} file${count === 1 ? '' : 's'}`

export function outcomeOfDrop(plan: DropPlan): DropOutcome {
  if (plan.paths.length > 0) {
    const skipped: string[] = []
    if (plan.ignored > 0) skipped.push(`${files(plan.ignored)} that ${plan.ignored === 1 ? 'is' : 'are'} not audio`)
    if (plan.audioWithoutPath > 0) skipped.push(`${files(plan.audioWithoutPath)} that ${plan.audioWithoutPath === 1 ? 'is' : 'are'} not on this computer's disk`)
    return skipped.length > 0 ? { action: 'import', paths: plan.paths, notice: `Skipped ${skipped.join(' and ')}` } : { action: 'import', paths: plan.paths }
  }
  if (plan.audioWithoutPath > 0) {
    return { action: 'picker', notice: 'The dropped audio is not a file on this computer\'s disk. Choose the files in the picker instead.' }
  }
  return { action: 'reject', error: `None of the dropped files are audio (${AUDIO_EXTENSIONS.join(', ')})` }
}
