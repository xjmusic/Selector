import type { RemoteTrack } from '@shared/types'
import { ApiClient, ProviderError, errorDetailOf, errorReasonOf, type FetchLike, type Sleep } from './http'
import type { OAuthSpec } from './oauth/account'
import { LOOPBACK_PATH, LOOPBACK_PORTS } from './oauth/loopback'
import { isObject, listOf, textOf, type AccountSource, type RemotePlaylistInfo } from './syncSource'
import { parseVideoTitle } from './youtubeTitle'

/**
 * Google OAuth 2.0 for installed apps (loopback redirect + PKCE) and the
 * YouTube Data API v3.
 * - `access_type=offline` asks for a refresh token; `prompt=consent` makes
 *   Google issue one even when the user has granted this client before
 *   (otherwise a reconnect returns an access token only).
 * - Desktop clients are public clients, but Google still issues them a client
 *   secret and most still require it at the token endpoint, so it is sent
 *   whenever the user configured one.
 */
export const YOUTUBE_SPEC: OAuthSpec = {
  provider: 'youtube',
  label: 'YouTube',
  authorizeEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revokeEndpoint: 'https://oauth2.googleapis.com/revoke',
  scopes: ['https://www.googleapis.com/auth/youtube.readonly'],
  extraAuthParams: { access_type: 'offline', prompt: 'consent' },
  port: LOOPBACK_PORTS.youtube,
  path: LOOPBACK_PATH,
}

const API = 'https://www.googleapis.com/youtube/v3'
/** The API's maximum for playlists.list, playlistItems.list and ids per videos.list call. */
const PAGE = 50
const MAX_PAGES = 1000

const THUMBNAIL_PREFERENCE = ['maxres', 'standard', 'high', 'medium', 'default'] as const

const bestThumbnail = (thumbnails: unknown): string | undefined => {
  if (!isObject(thumbnails)) return undefined
  for (const size of THUMBNAIL_PREFERENCE) {
    const thumbnail = thumbnails[size]
    const url = isObject(thumbnail) ? textOf(thumbnail.url) : undefined
    if (url) return url
  }
  return undefined
}

export function mapYoutubePlaylist(raw: unknown): RemotePlaylistInfo | undefined {
  if (!isObject(raw)) return undefined
  const remoteId = textOf(raw.id)
  if (!remoteId) return undefined
  const snippet = isObject(raw.snippet) ? raw.snippet : {}
  const owner = textOf(snippet.channelTitle)
  const imageUrl = bestThumbnail(snippet.thumbnails)
  const count = isObject(raw.contentDetails) ? raw.contentDetails.itemCount : undefined
  return {
    remoteId,
    name: textOf(snippet.title)?.trim() ?? 'Untitled playlist',
    ...(owner ? { owner } : {}),
    ...(typeof count === 'number' && Number.isFinite(count) ? { trackCount: count } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    url: `https://www.youtube.com/playlist?list=${encodeURIComponent(remoteId)}`,
  }
}

/**
 * One playlist item → RemoteTrack, or undefined when the video can no longer
 * be identified. A deleted or private video keeps its slot in the playlist
 * but loses everything else: the title becomes the literal "Deleted video" /
 * "Private video", there is no owner channel, and the privacy status is
 * `private` or `privacyStatusUnspecified`. Unlisted videos are fine.
 */
export function mapYoutubeItem(raw: unknown): RemoteTrack | undefined {
  if (!isObject(raw)) return undefined
  const snippet = isObject(raw.snippet) ? raw.snippet : {}
  const resource = isObject(snippet.resourceId) ? snippet.resourceId : {}
  if (resource.kind !== undefined && resource.kind !== 'youtube#video') return undefined
  const videoId = textOf(resource.videoId) ?? (isObject(raw.contentDetails) ? textOf(raw.contentDetails.videoId) : undefined)
  const videoTitle = textOf(snippet.title)?.trim()
  if (!videoId || !videoTitle) return undefined

  const privacy = isObject(raw.status) ? raw.status.privacyStatus : undefined
  if (privacy === 'private' || privacy === 'privacyStatusUnspecified') return undefined
  const ownerChannel = textOf(snippet.videoOwnerChannelTitle)
  if (!ownerChannel && /^(deleted|private) video$/i.test(videoTitle)) return undefined

  const { title, artists } = parseVideoTitle(videoTitle, ownerChannel)
  const artworkUrl = bestThumbnail(snippet.thumbnails)
  return {
    provider: 'youtube',
    trackId: videoId,
    title,
    artists,
    ...(artworkUrl ? { artworkUrl } : {}),
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
  }
}

/** ISO 8601 duration as used by videos.contentDetails.duration ("PT1H2M3S", "P1DT2H") → ms. */
export function parseIsoDurationMs(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined
  const match = text.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/)
  if (!match || text === 'P' || text === 'PT') return undefined
  const [, weeks, days, hours, minutes, seconds] = match
  const total =
    Number(weeks ?? 0) * 604_800 + Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)
  return total > 0 ? Math.round(total * 1000) : undefined
}

export interface YoutubeDeps {
  fetch: FetchLike
  accessToken(forceRefresh: boolean): Promise<string>
  isConnected(): Promise<boolean>
  sleep?: Sleep
  now?: () => number
}

export class YoutubeClient implements AccountSource {
  readonly provider = 'youtube' as const
  readonly label = 'YouTube'
  private readonly api: ApiClient

  constructor(private readonly deps: YoutubeDeps) {
    this.api = new ApiClient({
      label: this.label,
      fetch: deps.fetch,
      accessToken: deps.accessToken,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      describeForbidden: (body) => {
        const reason = errorReasonOf(body)
        if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' || reason === 'rateLimitExceeded') {
          return "Your Google Cloud project has used up its YouTube Data API quota for today. Syncing will work again after the quota resets (midnight Pacific Time)."
        }
        if (reason === 'accessNotConfigured') {
          return 'The YouTube Data API v3 is not enabled for your Google Cloud project. Enable it in the Google Cloud console, then try again.'
        }
        const detail = errorDetailOf(body)
        return `YouTube refused the request${detail ? `: ${detail}` : '.'}`
      },
    })
  }

  isConnected(): Promise<boolean> {
    return this.deps.isConnected()
  }

  private url(resource: string, params: Record<string, string>): string {
    return `${API}/${resource}?${new URLSearchParams(params).toString()}`
  }

  async fetchAccountName(): Promise<string | undefined> {
    const body = await this.api.getJson(this.url('channels', { part: 'snippet', mine: 'true' }))
    const channel: unknown = isObject(body) ? listOf(body.items)[0] : undefined
    return isObject(channel) && isObject(channel.snippet) ? textOf(channel.snippet.title) : undefined
  }

  private async pages(resource: string, params: Record<string, string>): Promise<unknown[]> {
    const items: unknown[] = []
    let pageToken: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.api.getJson(
        this.url(resource, { ...params, maxResults: String(PAGE), ...(pageToken ? { pageToken } : {}) }),
      )
      // Never `break` here: a page that is not a listing must fail the call, or the pages so far would pass for all of it.
      if (!isObject(body)) throw new ProviderError('http', 'YouTube answered a listing request with something that is not a listing.')
      items.push(...listOf(body.items))
      pageToken = textOf(body.nextPageToken)
      if (!pageToken) break
    }
    return items
  }

  async listPlaylists(): Promise<RemotePlaylistInfo[]> {
    const raw = await this.pages('playlists', { part: 'snippet,contentDetails', mine: 'true' })
    return raw.map(mapYoutubePlaylist).filter((playlist): playlist is RemotePlaylistInfo => playlist !== undefined)
  }

  async listTracks(remoteId: string): Promise<RemoteTrack[]> {
    const raw = await this.pages('playlistItems', { part: 'snippet,contentDetails,status', playlistId: remoteId })
    const tracks = raw.map(mapYoutubeItem).filter((track): track is RemoteTrack => track !== undefined)
    await this.addDurations(tracks)
    return tracks
  }

  /**
   * playlistItems carries no duration; videos.list does, 50 ids per call for
   * one quota unit. The duration only helps the human recognise the right
   * Beatport result, so a failure here must not fail the sync.
   */
  private async addDurations(tracks: RemoteTrack[]): Promise<void> {
    const byId = new Map<string, RemoteTrack[]>()
    for (const track of tracks) byId.set(track.trackId, [...(byId.get(track.trackId) ?? []), track])
    const ids = [...byId.keys()]
    try {
      for (let start = 0; start < ids.length; start += PAGE) {
        const body = await this.api.getJson(
          this.url('videos', { part: 'contentDetails', id: ids.slice(start, start + PAGE).join(','), maxResults: String(PAGE) }),
        )
        for (const video of isObject(body) ? listOf(body.items) : []) {
          if (!isObject(video) || typeof video.id !== 'string' || !isObject(video.contentDetails)) continue
          const durationMs = parseIsoDurationMs(video.contentDetails.duration)
          if (durationMs === undefined) continue
          for (const track of byId.get(video.id) ?? []) track.durationMs = durationMs
        }
      }
    } catch (error) {
      // A dead grant must still surface; anything else just leaves durations blank.
      if (error instanceof ProviderError && (error.kind === 'auth-expired' || error.kind === 'not-connected')) throw error
    }
  }
}
