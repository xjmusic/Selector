import type { ConnectionProvider, LibrarySnapshot, Playlist, PlaylistProvider, RecordId, SelectorRecord } from './types'

/**
 * What Disconnect takes out of the library. Shared so the question the DJ is
 * asked counts exactly what the store then removes.
 *
 * YouTube's developer policy has an app delete what it read from an account
 * when that account is disconnected. Spotify is only used by people with a
 * developer app of their own, and keeps what it synced; Beatport syncs nothing.
 */
export const forgetsOnDisconnect = (provider: ConnectionProvider): boolean => provider === 'youtube'

export interface LeavingWithProvider {
  playlists: Playlist[]
  /** Records that go: known only from this provider, with no music of the DJ's. */
  removed: SelectorRecord[]
  /** Records that stay, and only lose their link to the provider. */
  kept: SelectorRecord[]
}

/** `purchased`: records with a download waiting to be attached. That is the DJ's music too, so they stay. */
export function leavingWith(
  provider: PlaylistProvider,
  { records, playlists }: Pick<LibrarySnapshot, 'records' | 'playlists'>,
  purchased: ReadonlySet<RecordId>,
): LeavingWithProvider {
  const leaving: LeavingWithProvider = { playlists: playlists.filter((p) => p.provider === provider), removed: [], kept: [] }
  for (const record of records) {
    if (!record.sources.some((source) => source.provider === provider)) continue
    const stays = record.audio !== undefined || purchased.has(record.id) || record.sources.some((source) => source.provider !== provider)
    ;(stays ? leaving.kept : leaving.removed).push(record)
  }
  return leaving
}
