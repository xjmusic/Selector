import type { RemoteTrack, SyncProvider } from '@shared/types'

/** A playlist as listed by a provider, before Selector knows whether it is synced. */
export interface RemotePlaylistInfo {
  remoteId: string
  name: string
  owner?: string
  trackCount?: number
  imageUrl?: string
  url?: string
}

/** What sync.ts needs from Spotify or YouTube; tests substitute fakes. */
export interface SyncSource {
  provider: SyncProvider
  label: string
  isConnected(): Promise<boolean>
  /** Every playlist on the connected account. */
  listPlaylists(): Promise<RemotePlaylistInfo[]>
  /** The complete, ordered track listing of one playlist. */
  listTracks(remoteId: string): Promise<RemoteTrack[]>
}

/** Also what connections.ts needs: the account name shown next to "connected". */
export interface AccountSource extends SyncSource {
  fetchAccountName(): Promise<string | undefined>
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

export const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
