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

/** The videos resource's category for music, the same in every region. */
const MUSIC_CATEGORY = '10'
/** How many videos of a playlist decide whether it is a music playlist. */
const SAMPLE_SIZE = 10
/** A playlist counts as music when at least one in this many sampled videos is. */
const MUSIC_SHARE_DIVISOR = 3
const SAMPLE_CONCURRENCY = 6

export const LIKED_SONGS_NAME = 'Liked songs'

/** The likes playlist is "LL" (older accounts: "LL" + the channel id's tail); playlists the user made start with "PL". */
const isLikesId = (remoteId: string): boolean => remoteId.startsWith('LL')

const isDeadGrant = (error: unknown): boolean =>
  error instanceof ProviderError && (error.kind === 'auth-expired' || error.kind === 'not-connected')

interface VideoDetails {
  durationMs?: number
  categoryId?: string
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
  /** Whether each playlist is music, remembered until its item count changes, so relisting costs no quota. */
  private readonly judged = new Map<string, { trackCount: number | undefined; music: boolean }>()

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
    const playlists = raw.map(mapYoutubePlaylist).filter((playlist): playlist is RemotePlaylistInfo => playlist !== undefined)
    const liked = await this.likedSongs()
    const music = await this.onlyMusic(playlists)
    return liked ? [liked, ...music] : music
  }

  /**
   * The account's likes, offered as one more playlist. The API has no "liked
   * songs" list (YouTube Music's own is not exposed); it has every liked
   * video, which listTracks narrows to the Music category.
   */
  private async likedSongs(): Promise<RemotePlaylistInfo | undefined> {
    try {
      const body = await this.api.getJson(this.url('channels', { part: 'snippet,contentDetails', mine: 'true' }))
      const channel: unknown = isObject(body) ? listOf(body.items)[0] : undefined
      if (!isObject(channel) || !isObject(channel.contentDetails)) return undefined
      const related = channel.contentDetails.relatedPlaylists
      const remoteId = isObject(related) ? textOf(related.likes) : undefined
      if (!remoteId || !isLikesId(remoteId)) return undefined
      const owner = isObject(channel.snippet) ? textOf(channel.snippet.title) : undefined
      return { remoteId, name: LIKED_SONGS_NAME, ...(owner ? { owner } : {}), url: 'https://music.youtube.com/playlist?list=LM' }
    } catch (error) {
      if (isDeadGrant(error)) throw error
      return undefined
    }
  }

  /**
   * Drops the playlists that are not music (tutorials, talks, gaming), judged
   * by the Music category of the first few videos of each. Costs one
   * playlistItems call per playlist not judged before, plus one videos call per
   * five of them. A playlist that cannot be judged (empty, or the lookup
   * failed) stays: hiding a music playlist is worse than showing a video one.
   */
  private async onlyMusic(playlists: RemotePlaylistInfo[]): Promise<RemotePlaylistInfo[]> {
    const samples = new Map<string, string[]>()
    const unjudged = playlists.filter((playlist) => {
      const known = this.judged.get(playlist.remoteId)
      return !(known && known.trackCount === playlist.trackCount)
    })
    try {
      for (let start = 0; start < unjudged.length; start += SAMPLE_CONCURRENCY) {
        await Promise.all(
          unjudged.slice(start, start + SAMPLE_CONCURRENCY).map(async (playlist) => {
            if (playlist.trackCount === 0) return
            try {
              const body = await this.api.getJson(
                this.url('playlistItems', { part: 'snippet,contentDetails,status', playlistId: playlist.remoteId, maxResults: String(PAGE) }),
              )
              const tracks = (isObject(body) ? listOf(body.items) : []).map(mapYoutubeItem).filter((track) => track !== undefined)
              samples.set(playlist.remoteId, [...new Set(tracks.map((track) => track.trackId))].slice(0, SAMPLE_SIZE))
            } catch (error) {
              if (isDeadGrant(error)) throw error
            }
          }),
        )
      }
      const details = await this.videoDetails([...new Set([...samples.values()].flat())], 'snippet')
      for (const playlist of unjudged) {
        const categories = (samples.get(playlist.remoteId) ?? []).map((id) => details.get(id)?.categoryId).filter((category) => category !== undefined)
        if (categories.length === 0) continue
        const musicCount = categories.filter((category) => category === MUSIC_CATEGORY).length
        this.judged.set(playlist.remoteId, { trackCount: playlist.trackCount, music: musicCount * MUSIC_SHARE_DIVISOR >= categories.length })
      }
    } catch (error) {
      if (isDeadGrant(error)) throw error
    }
    return playlists.filter((playlist) => this.judged.get(playlist.remoteId)?.music !== false)
  }

  async listTracks(remoteId: string): Promise<RemoteTrack[]> {
    const raw = await this.pages('playlistItems', { part: 'snippet,contentDetails,status', playlistId: remoteId })
    const tracks = raw.map(mapYoutubeItem).filter((track): track is RemoteTrack => track !== undefined)
    if (isLikesId(remoteId)) {
      // Likes hold every liked video; without the categories there is no telling the songs apart, so a failure here fails the sync.
      const details = await this.videoDetails([...new Set(tracks.map((track) => track.trackId))], 'snippet,contentDetails')
      const songs = tracks.filter((track) => details.get(track.trackId)?.categoryId === MUSIC_CATEGORY)
      for (const track of songs) {
        const durationMs = details.get(track.trackId)?.durationMs
        if (durationMs !== undefined) track.durationMs = durationMs
      }
      return songs
    }
    await this.addDurations(tracks)
    return tracks
  }

  /** videos.list, 50 ids per call for one quota unit: the duration (part contentDetails) and category (part snippet) of each video. */
  private async videoDetails(ids: string[], part: string): Promise<Map<string, VideoDetails>> {
    const details = new Map<string, VideoDetails>()
    for (let start = 0; start < ids.length; start += PAGE) {
      const body = await this.api.getJson(this.url('videos', { part, id: ids.slice(start, start + PAGE).join(','), maxResults: String(PAGE) }))
      for (const video of isObject(body) ? listOf(body.items) : []) {
        if (!isObject(video) || typeof video.id !== 'string') continue
        const durationMs = isObject(video.contentDetails) ? parseIsoDurationMs(video.contentDetails.duration) : undefined
        const categoryId = isObject(video.snippet) ? textOf(video.snippet.categoryId) : undefined
        details.set(video.id, { ...(durationMs !== undefined ? { durationMs } : {}), ...(categoryId ? { categoryId } : {}) })
      }
    }
    return details
  }

  /**
   * playlistItems carries no duration; videos.list does. The duration only
   * helps the human recognise the right Beatport result, so a failure here
   * must not fail the sync.
   */
  private async addDurations(tracks: RemoteTrack[]): Promise<void> {
    try {
      const details = await this.videoDetails([...new Set(tracks.map((track) => track.trackId))], 'contentDetails')
      for (const track of tracks) {
        const durationMs = details.get(track.trackId)?.durationMs
        if (durationMs !== undefined) track.durationMs = durationMs
      }
    } catch (error) {
      // A dead grant must still surface; anything else just leaves durations blank.
      if (isDeadGrant(error)) throw error
    }
  }
}
