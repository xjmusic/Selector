/**
 * Starting an import from anywhere in the app, and what happens on screen
 * around it. The job itself is `state/importJob`; this is the part that knows
 * about screens.
 */
import type { ImportResult, PlaylistId } from '@shared/types'
import { useLibrary } from '@renderer/state/library'
import { useNav } from '@renderer/state/nav'
import { toast } from '@renderer/state/toasts'
import { startImport } from '@renderer/state/importJob'
import { summariseImport } from './importSummary'

export interface ImportRequest {
  /** Absolute paths of files and folders; null shows a picker. */
  paths: string[] | null
  pick?: 'files' | 'folder'
  /** Import into this local playlist. Without it: the selected one if the Library shows a local playlist, else by folder. */
  playlistId?: PlaylistId
  /**
   * Leave the human on the screen they are on. For a drop while a record is
   * open in Prepare or a session is playing: the music arrives in the
   * background and a toast says so, instead of the screen changing under their hands.
   */
  stay?: boolean
}

/** The local playlist the Library is showing, if any: the one obvious place for what is being added. */
function selectedLocalPlaylist(): PlaylistId | undefined {
  const nav = useNav.getState()
  if (nav.screen !== 'library' || !nav.playlistId) return undefined
  const playlist = useLibrary.getState().library.playlists.find((p) => p.id === nav.playlistId)
  return playlist?.provider === 'local' ? playlist.id : undefined
}

export async function runImport(request: ImportRequest): Promise<ImportResult | null> {
  const playlistId = request.playlistId ?? selectedLocalPlaylist()
  // The Library is where the progress and the summary are shown.
  if (!request.stay && useNav.getState().screen !== 'library') useNav.getState().go('library')
  const result = await startImport(request.paths, { ...(playlistId ? { playlistId } : {}), ...(request.pick ? { pick: request.pick } : {}) })
  if (!result) return null

  if (useNav.getState().screen === 'library') {
    // Show what just arrived. Several folders at once land in several playlists: then "All records" is the honest view.
    if (result.imported.length + result.alreadyInLibrary.length > 0) {
      useNav.getState().go('library', { playlistId: result.playlistIds.length === 1 ? result.playlistIds[0] : undefined })
    }
  } else {
    const summary = summariseImport(result)
    const message = [summary.headline, summary.skippedLine, 'Details are in the Library.'].filter(Boolean).join(' ')
    if (summary.tone === 'ok') toast.success(message)
    else toast.info(message)
  }
  return result
}
