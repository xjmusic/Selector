import type { RemoteTrack } from '@shared/types'
import { ApiClient, ProviderError, errorDetailOf, type FetchLike, type Sleep } from './http'
import type { OAuthSpec } from './oauth/account'
import { LOOPBACK_PATH, LOOPBACK_PORTS } from './oauth/loopback'
import { isObject, listOf, textOf, type AccountSource, type RemotePlaylistInfo } from './syncSource'

/**
 * Spotify Web API, as documented in December 2026:
 * - Authorization Code with PKCE, no client secret; the redirect URI must be
 *   a loopback *IP literal* with a port (`localhost` is refused).
 * - Since the February 2026 migration playlist contents are read from
 *   `GET /playlists/{id}/items` (`/tracks` was removed) and each entry carries
 *   the track under `item` (`track` is a deprecated alias); playlist objects
 *   report their size as `items.total` (`tracks.total` deprecated).
 * - Development-mode apps may only read playlists the signed-in user owns or
 *   collaborates on, and only for accounts on the app's user list.
 */
export const SPOTIFY_SPEC: OAuthSpec = {
  provider: 'spotify',
  label: 'Spotify',
  authorizeEndpoint: 'https://accounts.spotify.com/authorize',
  tokenEndpoint: 'https://accounts.spotify.com/api/token',
  scopes: ['playlist-read-private', 'playlist-read-collaborative'],
  port: LOOPBACK_PORTS.spotify,
  path: LOOPBACK_PATH,
}

const API = 'https://api.spotify.com/v1'
const PLAYLIST_PAGE = 50
const ITEM_PAGE = 100
/** Guards against a server that never stops reporting a next page. */
const MAX_PAGES = 1000

/** Spotify lists images widest first. */
const firstImageUrl = (images: unknown): string | undefined => {
  for (const image of listOf(images)) {
    const url = isObject(image) ? textOf(image.url) : undefined
    if (url) return url
  }
  return undefined
}

const spotifyUrlOf = (value: unknown): string | undefined =>
  isObject(value) && isObject(value.external_urls) ? textOf(value.external_urls.spotify) : undefined

const totalOf = (value: unknown): number | undefined =>
  isObject(value) && typeof value.total === 'number' && Number.isFinite(value.total) ? value.total : undefined

export function mapSpotifyPlaylist(raw: unknown): RemotePlaylistInfo | undefined {
  if (!isObject(raw)) return undefined
  const remoteId = textOf(raw.id)
  if (!remoteId) return undefined
  const owner = isObject(raw.owner) ? (textOf(raw.owner.display_name) ?? textOf(raw.owner.id)) : undefined
  const trackCount = totalOf(raw.items) ?? totalOf(raw.tracks)
  const imageUrl = firstImageUrl(raw.images)
  const url = spotifyUrlOf(raw)
  return {
    remoteId,
    name: textOf(raw.name)?.trim() ?? 'Untitled playlist',
    ...(owner ? { owner } : {}),
    ...(trackCount !== undefined ? { trackCount } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(url ? { url } : {}),
  }
}

/**
 * One playlist entry → RemoteTrack, or undefined for entries that can never
 * become a record: removed tracks (null), local files (no catalogue id, no
 * ISRC, different on every machine) and podcast episodes.
 */
export function mapSpotifyTrack(entry: unknown): RemoteTrack | undefined {
  if (!isObject(entry) || entry.is_local === true) return undefined
  const item = isObject(entry.item) ? entry.item : isObject(entry.track) ? entry.track : undefined
  if (!item || item.is_local === true) return undefined
  // Episodes carry type 'episode'; an absent type is tolerated because a `fields` filter may drop it.
  if (item.type !== undefined && item.type !== 'track') return undefined
  const trackId = textOf(item.id)
  const title = textOf(item.name)?.trim()
  if (!trackId || !title) return undefined

  const artists = listOf(item.artists)
    .map((artist) => (isObject(artist) ? textOf(artist.name)?.trim() : undefined))
    .filter((name): name is string => name !== undefined && name !== '')
  const album = isObject(item.album) ? item.album : undefined
  const albumName = album ? textOf(album.name)?.trim() : undefined
  const artworkUrl = album ? firstImageUrl(album.images) : undefined
  const isrc = isObject(item.external_ids) ? textOf(item.external_ids.isrc)?.trim() : undefined
  const url = spotifyUrlOf(item) ?? `https://open.spotify.com/track/${encodeURIComponent(trackId)}`
  const durationMs =
    typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms > 0 ? item.duration_ms : undefined

  return {
    provider: 'spotify',
    trackId,
    title,
    artists,
    ...(albumName ? { album: albumName } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(isrc ? { isrc } : {}),
    ...(artworkUrl ? { artworkUrl } : {}),
    url,
  }
}

export interface SpotifyDeps {
  fetch: FetchLike
  accessToken(forceRefresh: boolean): Promise<string>
  isConnected(): Promise<boolean>
  sleep?: Sleep
  now?: () => number
}

export class SpotifyClient implements AccountSource {
  readonly provider = 'spotify' as const
  readonly label = 'Spotify'
  private readonly api: ApiClient

  constructor(private readonly deps: SpotifyDeps) {
    this.api = new ApiClient({
      label: this.label,
      fetch: deps.fetch,
      accessToken: deps.accessToken,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      describeForbidden: (body) => {
        const detail = errorDetailOf(body)
        // Spotify's 403 never names its cause. The three that apply to a personal developer app are listed,
        // the owner's subscription first because it is the one nothing in the dashboard points at.
        return `Spotify refused the request${detail ? ` (${detail})` : ''}. The account that owns your Spotify developer app needs an active Premium subscription. An app on the Personal tier can only read playlists you own or collaborate on, and if you sign in with a different account than the app's owner, that account must be listed under "User Management" in the Spotify developer dashboard.`
      },
    })
  }

  isConnected(): Promise<boolean> {
    return this.deps.isConnected()
  }

  async fetchAccountName(): Promise<string | undefined> {
    const me = await this.api.getJson(`${API}/me`)
    return isObject(me) ? (textOf(me.display_name) ?? textOf(me.id)) : undefined
  }

  /**
   * Walks an offset-paged collection. Paging is driven by our own offset, not
   * by following `next`: the bearer token is only ever sent to URLs built here.
   */
  private async pages(path: string, pageSize: number, extraQuery = ''): Promise<unknown[]> {
    const items: unknown[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.api.getJson(`${API}${path}?limit=${pageSize}&offset=${page * pageSize}${extraQuery}`)
      // Never `break` here: a page that is not a listing must fail the call, or the pages so far would pass for all of it.
      if (!isObject(body)) throw new ProviderError('http', 'Spotify answered a listing request with something that is not a listing.')
      const batch = listOf(body.items)
      items.push(...batch)
      if (batch.length === 0 || textOf(body.next) === undefined) break
    }
    return items
  }

  async listPlaylists(): Promise<RemotePlaylistInfo[]> {
    const raw = await this.pages('/me/playlists', PLAYLIST_PAGE)
    return raw.map(mapSpotifyPlaylist).filter((playlist): playlist is RemotePlaylistInfo => playlist !== undefined)
  }

  async listTracks(remoteId: string): Promise<RemoteTrack[]> {
    const raw = await this.pages(`/playlists/${encodeURIComponent(remoteId)}/items`, ITEM_PAGE, '&additional_types=track')
    return raw.map(mapSpotifyTrack).filter((track): track is RemoteTrack => track !== undefined)
  }
}
