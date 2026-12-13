import { describe, expect, it } from 'vitest'
import { ProviderError } from './http'
import { SpotifyClient, mapSpotifyPlaylist, mapSpotifyTrack } from './spotify'
import { bearerOf, fakeFetch, jsonResponse, type Route } from './testSupport'

/** Shapes follow the Web API reference as of the February 2026 migration (`items` / `item`). */
const trackObject = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  type: 'track',
  id,
  name,
  duration_ms: 215_000,
  is_local: false,
  artists: [{ id: 'a1', name: 'Artist One' }, { id: 'a2', name: 'Artist Two' }],
  album: {
    name: 'The Album',
    images: [
      { url: 'https://i.scdn.co/image/large', height: 640, width: 640 },
      { url: 'https://i.scdn.co/image/small', height: 64, width: 64 },
    ],
  },
  external_ids: { isrc: 'GBUM71029604' },
  external_urls: { spotify: `https://open.spotify.com/track/${id}` },
  ...extra,
})

const entry = (item: unknown, extra: Record<string, unknown> = {}) => ({ added_at: '2026-01-01T00:00:00Z', is_local: false, item, ...extra })

interface Harness {
  client: SpotifyClient
  calls: ReturnType<typeof fakeFetch>['calls']
  sleeps: number[]
  refreshes: { count: number }
}

function harness(route: Route, now = 0): Harness {
  const { fetch, calls } = fakeFetch(route)
  const sleeps: number[] = []
  const refreshes = { count: 0 }
  let token = 'token-1'
  const client = new SpotifyClient({
    fetch,
    isConnected: async () => true,
    accessToken: async (force) => {
      if (force) {
        refreshes.count++
        token = `token-${refreshes.count + 1}`
      }
      return token
    },
    sleep: async (ms) => void sleeps.push(ms),
    now: () => now,
  })
  return { client, calls, sleeps, refreshes }
}

describe('mapSpotifyTrack', () => {
  it('maps a track with ISRC, artists, album art, duration and URL', () => {
    expect(mapSpotifyTrack(entry(trackObject('t1', 'Song')))).toEqual({
      provider: 'spotify',
      trackId: 't1',
      title: 'Song',
      artists: ['Artist One', 'Artist Two'],
      album: 'The Album',
      durationMs: 215_000,
      isrc: 'GBUM71029604',
      artworkUrl: 'https://i.scdn.co/image/large',
      url: 'https://open.spotify.com/track/t1',
    })
  })

  it('reads the deprecated `track` field when `item` is absent', () => {
    expect(mapSpotifyTrack({ is_local: false, track: trackObject('t2', 'Old Shape') })?.trackId).toBe('t2')
  })

  it('skips removed tracks, local files, episodes and entries without an id', () => {
    expect(mapSpotifyTrack(entry(null))).toBeUndefined()
    expect(mapSpotifyTrack(entry(trackObject('t', 'Local'), { is_local: true }))).toBeUndefined()
    expect(mapSpotifyTrack(entry(trackObject('t', 'Local', { is_local: true })))).toBeUndefined()
    expect(mapSpotifyTrack(entry({ type: 'episode', id: 'e1', name: 'Podcast' }))).toBeUndefined()
    expect(mapSpotifyTrack(entry(trackObject('', 'No id', { id: null })))).toBeUndefined()
    expect(mapSpotifyTrack(entry(trackObject('t', '   ')))).toBeUndefined()
    expect(mapSpotifyTrack(null)).toBeUndefined()
    expect(mapSpotifyTrack('junk')).toBeUndefined()
  })

  it('tolerates missing optional parts', () => {
    const bare = mapSpotifyTrack(entry({ type: 'track', id: 't3', name: 'Bare', artists: [{ name: '' }, null], album: null }))
    expect(bare).toEqual({ provider: 'spotify', trackId: 't3', title: 'Bare', artists: [], url: 'https://open.spotify.com/track/t3' })
  })
})

describe('mapSpotifyPlaylist', () => {
  it('prefers items.total and falls back to the deprecated tracks.total', () => {
    const base = { id: 'p1', name: 'Mix', owner: { id: 'user1', display_name: 'Nick' }, images: [{ url: 'https://img/p1' }], external_urls: { spotify: 'https://open.spotify.com/playlist/p1' } }
    expect(mapSpotifyPlaylist({ ...base, items: { total: 12 }, tracks: { total: 99 } })).toEqual({
      remoteId: 'p1',
      name: 'Mix',
      owner: 'Nick',
      trackCount: 12,
      imageUrl: 'https://img/p1',
      url: 'https://open.spotify.com/playlist/p1',
    })
    expect(mapSpotifyPlaylist({ ...base, tracks: { total: 7 } })?.trackCount).toBe(7)
  })

  it('copes with null images, a nameless owner and junk', () => {
    expect(mapSpotifyPlaylist({ id: 'p2', name: '', images: null, owner: { id: 'user2', display_name: null } })).toEqual({
      remoteId: 'p2',
      name: 'Untitled playlist',
      owner: 'user2',
    })
    expect(mapSpotifyPlaylist(null)).toBeUndefined()
    expect(mapSpotifyPlaylist({ name: 'no id' })).toBeUndefined()
  })
})

describe('SpotifyClient', () => {
  it('reads the account name, preferring the display name', async () => {
    const named = harness(() => jsonResponse(200, { id: 'user1', display_name: 'Nick' }))
    expect(await named.client.fetchAccountName()).toBe('Nick')
    expect(named.calls[0]!.url).toBe('https://api.spotify.com/v1/me')
    expect(bearerOf(named.calls[0]!)).toBe('Bearer token-1')
    const unnamed = harness(() => jsonResponse(200, { id: 'user1', display_name: null }))
    expect(await unnamed.client.fetchAccountName()).toBe('user1')
  })

  it('pages through the user playlists 50 at a time', async () => {
    const all = Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, name: `Playlist ${i}`, items: { total: i } }))
    const h = harness((url) => {
      expect(url.pathname).toBe('/v1/me/playlists')
      const offset = Number(url.searchParams.get('offset'))
      const limit = Number(url.searchParams.get('limit'))
      const page = all.slice(offset, offset + limit)
      return jsonResponse(200, { items: page, total: all.length, next: offset + limit < all.length ? 'https://api.spotify.com/v1/next' : null })
    })
    const playlists = await h.client.listPlaylists()
    expect(playlists.map((p) => p.remoteId)).toEqual(all.map((p) => p.id))
    expect(h.calls.map((c) => new URL(c.url).search)).toEqual(['?limit=50&offset=0', '?limit=50&offset=50', '?limit=50&offset=100'])
  })

  it('pages through playlist items from /items and skips unusable entries', async () => {
    const entries = [
      entry(trackObject('t1', 'One')),
      entry(null),
      entry({ type: 'episode', id: 'e1', name: 'Episode' }),
      entry(trackObject('local', 'Local file'), { is_local: true }),
      ...Array.from({ length: 150 }, (_, i) => entry(trackObject(`n${i}`, `Track ${i}`))),
    ]
    const h = harness((url) => {
      expect(url.pathname).toBe('/v1/playlists/my%20list/items')
      expect(url.searchParams.get('additional_types')).toBe('track')
      expect(url.searchParams.get('limit')).toBe('100')
      const offset = Number(url.searchParams.get('offset'))
      const page = entries.slice(offset, offset + 100)
      return jsonResponse(200, { items: page, next: offset + 100 < entries.length ? 'more' : null })
    })
    const tracks = await h.client.listTracks('my list')
    expect(tracks).toHaveLength(151)
    expect(tracks[0]!.trackId).toBe('t1')
    expect(tracks[1]!.trackId).toBe('n0')
    expect(h.calls).toHaveLength(2)
  })

  it('returns an empty list for an empty playlist', async () => {
    const h = harness(() => jsonResponse(200, { items: [], next: null, total: 0 }))
    expect(await h.client.listTracks('p')).toEqual([])
  })

  it('refreshes the token once on 401 and retries with the new one', async () => {
    const h = harness((_url, init) =>
      init?.headers?.Authorization === 'Bearer token-1'
        ? jsonResponse(401, { error: { status: 401, message: 'The access token expired' } })
        : jsonResponse(200, { items: [entry(trackObject('t1', 'One'))], next: null }),
    )
    expect(await h.client.listTracks('p')).toHaveLength(1)
    expect(h.refreshes.count).toBe(1)
    expect(h.calls.map(bearerOf)).toEqual(['Bearer token-1', 'Bearer token-2'])
    expect(h.sleeps).toEqual([])
  })

  it('gives up with a reconnect message when the refreshed token is rejected too', async () => {
    const h = harness(() => jsonResponse(401, { error: { status: 401, message: 'Invalid access token' } }))
    await expect(h.client.listPlaylists()).rejects.toMatchObject({ kind: 'auth-expired', message: expect.stringContaining('Connect Spotify again') })
    expect(h.refreshes.count).toBe(1)
    expect(h.calls).toHaveLength(2)
  })

  it('waits for Retry-After on 429 and then succeeds', async () => {
    const h = harness((_url, _init, index) =>
      index < 2 ? jsonResponse(429, { error: { status: 429, message: 'API rate limit exceeded' } }, { 'Retry-After': '3' }) : jsonResponse(200, { items: [], next: null }),
    )
    expect(await h.client.listPlaylists()).toEqual([])
    expect(h.sleeps).toEqual([3000, 3000])
    expect(h.calls).toHaveLength(3)
  })

  it('backs off exponentially on 429 without Retry-After, then reports rate limiting', async () => {
    const h = harness(() => jsonResponse(429, undefined))
    await expect(h.client.listPlaylists()).rejects.toMatchObject({ kind: 'rate-limited', status: 429 })
    expect(h.sleeps).toEqual([1000, 2000, 4000])
    expect(h.calls).toHaveLength(4)
  })

  it('does not sit through a very long Retry-After', async () => {
    const h = harness(() => jsonResponse(429, undefined, { 'retry-after': '3600' }))
    await expect(h.client.listPlaylists()).rejects.toMatchObject({
      kind: 'rate-limited',
      retryAfterMs: 3_600_000,
      message: 'Spotify is rate-limiting XJ Selector. Try again in about 60 minutes.',
    })
    expect(h.calls).toHaveLength(1)
    expect(h.sleeps).toEqual([])
  })

  it('understands an HTTP-date Retry-After', async () => {
    const now = Date.parse('2026-12-13T10:00:00Z')
    const h = harness(
      (_url, _init, index) =>
        index === 0 ? jsonResponse(429, undefined, { 'Retry-After': 'Sun, 13 Dec 2026 10:00:05 GMT' }) : jsonResponse(200, { items: [] }),
      now,
    )
    await h.client.listPlaylists()
    expect(h.sleeps).toEqual([5000])
  })

  it('retries server errors and network failures', async () => {
    const flaky = harness((_url, _init, index) => {
      if (index === 0) throw new Error('socket hang up')
      if (index === 1) return jsonResponse(502, '<html>Bad Gateway</html>')
      return jsonResponse(200, { items: [], next: null })
    })
    expect(await flaky.client.listPlaylists()).toEqual([])
    expect(flaky.sleeps).toEqual([1000, 2000])

    const down = harness(() => {
      throw new Error('getaddrinfo ENOTFOUND api.spotify.com')
    })
    await expect(down.client.listPlaylists()).rejects.toMatchObject({ kind: 'network', message: expect.stringContaining('Could not reach Spotify') })
    expect(down.calls).toHaveLength(4)
  })

  it('maps 403 to Premium / Personal-tier advice and 404 to not-found, without retrying', async () => {
    const forbidden = harness(() => jsonResponse(403, { error: { status: 403, message: 'Forbidden' } }))
    const error = await forbidden.client.listTracks('p').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ kind: 'forbidden', status: 403, message: expect.stringMatching(/Premium subscription[\s\S]*Personal tier[\s\S]*User Management/) })
    expect(forbidden.calls).toHaveLength(1)

    const missing = harness(() => jsonResponse(404, { error: { status: 404, message: 'Resource not found' } }))
    await expect(missing.client.listTracks('p')).rejects.toMatchObject({ kind: 'not-found', message: expect.stringContaining('Resource not found') })
  })

  it('never puts the token in an error message', async () => {
    const h = harness(() => jsonResponse(400, { error: { status: 400, message: 'Bad request' } }))
    const error = (await h.client.listPlaylists().catch((e: unknown) => e)) as Error
    expect(error.message).toContain('HTTP 400')
    expect(error.message).not.toContain('token-1')
  })

  it('never takes a page whose body cannot be read for the end of the listing', async () => {
    const page = (offset: number) => ({ items: Array.from({ length: 100 }, (_, i) => entry(trackObject(`t${offset + i}`, `Song ${offset + i}`))), next: 'more' })
    // Page 2 answers 200, then the connection drops while the body is read; the retry gets it whole.
    const flaky = harness((url, _init, index) => {
      const offset = Number(url.searchParams.get('offset'))
      if (offset === 0) return jsonResponse(200, page(0))
      if (index === 1) return { ...jsonResponse(200, {}), text: () => Promise.reject(new Error('socket hang up')) }
      return jsonResponse(200, { items: [entry(trackObject('last', 'Last'))], next: null })
    })
    expect(await flaky.client.listTracks('p')).toHaveLength(101)
    expect(flaky.calls).toHaveLength(3)
    expect(flaky.sleeps).toEqual([1000])

    // It never arrives: the call fails. Resolving with the first hundred would make the sync drop the rest.
    const broken = harness((url) =>
      Number(url.searchParams.get('offset')) === 0 ? jsonResponse(200, page(0)) : { ...jsonResponse(200, {}), text: () => Promise.reject(new Error('socket hang up')) },
    )
    await expect(broken.client.listTracks('p')).rejects.toMatchObject({ kind: 'network', message: expect.stringContaining('could not be read') })
    expect(broken.calls).toHaveLength(5)
  })

  it('fails on a 200 that is empty, not JSON, or not a listing', async () => {
    // An intercepting proxy answering the first page with its own HTML must not empty the playlist.
    const html = harness(() => jsonResponse(200, '<html>Sign in to the hotel Wi-Fi</html>'))
    await expect(html.client.listTracks('p')).rejects.toMatchObject({ kind: 'network' })
    expect(html.calls).toHaveLength(4)
    const empty = harness(() => jsonResponse(200, undefined))
    await expect(empty.client.listPlaylists()).rejects.toMatchObject({ kind: 'network' })
    const notListing = harness(() => jsonResponse(200, '"ok"'))
    await expect(notListing.client.listTracks('p')).rejects.toMatchObject({ kind: 'http', message: expect.stringContaining('not a listing') })
    expect(notListing.calls).toHaveLength(1)
  })

  it('stops at once on an exhausted quota, whatever the Retry-After, and says how long in words', async () => {
    const quota = harness(() => jsonResponse(429, { error: { status: 429, message: 'Quota exceeded', reason: 'QUOTA_EXCEEDED' } }, { 'Retry-After': '43200' }))
    const error = await quota.client.listPlaylists().catch((e: unknown) => e)
    expect(error).toMatchObject({ kind: 'rate-limited', status: 429, retryAfterMs: 43_200_000 })
    expect((error as Error).message).toBe('Spotify says the request quota of this app is used up. Try again in about 12 hours.')
    expect(quota.calls).toHaveLength(1)

    // Even a short Retry-After is not waited out and retried when the reason is the quota.
    const short = harness(() => jsonResponse(429, { error: { reason: 'QUOTA_EXCEEDED' } }, { 'Retry-After': '2' }))
    await expect(short.client.listPlaylists()).rejects.toMatchObject({ kind: 'rate-limited', retryAfterMs: 2000 })
    expect(short.calls).toHaveLength(1)
    expect(short.sleeps).toEqual([])
  })
})
