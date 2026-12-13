import type { Playlist, RecordId } from '@shared/types'

/** A local playlist as a target for "Add to playlist", with how many of the chosen records it would actually gain. */
export interface AddTarget {
  playlist: Playlist
  /** Chosen records not yet in the playlist. Zero means there is nothing to add. */
  missing: number
}

/**
 * Where the chosen records can be added: every local playlist (a synced one
 * mirrors its remote listing and is not edited by hand), in library order.
 */
export function addTargets(playlists: readonly Playlist[], recordIds: readonly RecordId[]): AddTarget[] {
  return playlists
    .filter((playlist) => playlist.provider === 'local')
    .map((playlist) => {
      const present = new Set(playlist.recordIds)
      return { playlist, missing: recordIds.filter((id) => !present.has(id)).length }
    })
}

/** The playlist records can be taken out of by hand: the one being shown, if it is a local one. */
export const removablePlaylist = (playlist: Playlist | undefined): Playlist | undefined => (playlist?.provider === 'local' ? playlist : undefined)

/**
 * The selection after a click on a row's checkbox. With shift, everything
 * between the row clicked before (`anchor`) and this one, in the order shown,
 * takes the state the clicked row gets.
 */
export function toggleSelection(
  selection: ReadonlySet<RecordId>,
  visible: readonly RecordId[],
  recordId: RecordId,
  anchor: RecordId | null,
  range: boolean,
): Set<RecordId> {
  const next = new Set(selection)
  const select = !selection.has(recordId)
  const from = range && anchor !== null ? visible.indexOf(anchor) : -1
  const to = visible.indexOf(recordId)
  const ids = from >= 0 && to >= 0 ? visible.slice(Math.min(from, to), Math.max(from, to) + 1) : [recordId]
  for (const id of ids) {
    if (select) next.add(id)
    else next.delete(id)
  }
  return next
}

/** The selection limited to what can be seen: a hidden row must never be acted on by a button that says "3 selected". */
export function visibleSelection(selection: ReadonlySet<RecordId>, visible: readonly RecordId[]): RecordId[] {
  return visible.filter((id) => selection.has(id))
}

/** What to tell the human after records were added: how many were new, how many were there already. */
export function describeAdded(playlistName: string, asked: number, added: number): string {
  const already = asked - added
  if (added === 0) return asked === 1 ? `Already in "${playlistName}"` : `All ${asked} records are already in "${playlistName}"`
  const base = `Added ${added} record${added === 1 ? '' : 's'} to "${playlistName}"`
  return already > 0 ? `${base} (${already} already there)` : base
}
