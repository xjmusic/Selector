import { describe, expect, it } from 'vitest'
import { fakeFetch, jsonResponse, type Route } from './testSupport'
import { YoutubeClient, mapYoutubeItem, mapYoutubePlaylist, parseIsoDurationMs } from './youtube'

/** Shapes follow the YouTube Data API v3 playlistItem / playlist / video resources. */
const item = (videoId: string, title: string, channel: string | undefined, extra: Record<string, unknown> = {}) => ({
  kind: 'youtube#playlistItem',
  id: `item-${videoId}`,
  snippet: {
    title,
    channelTitle: 'Playlist Owner',
    ...(channel ? { videoOwnerChannelTitle: channel, videoOwnerChannelId: 'UCx' } : {}),
    resourceId: { kind: 'youtube#video', videoId },
    thumbnails: {
      default: { url: `https://i.ytimg.com/vi/${videoId}/default.jpg` },
      high: { url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` },
    },
  },
  contentDetails: { videoId },
  status: { privacyStatus: 'public' },
  ...extra,
})

function harness(route: Route) {
  const { fetch, calls } = fakeFetch(route)
  const sleeps: number[] = []
  const refreshes = { count: 0 }
  const client = new YoutubeClient({
    fetch,
    isConnected: async () => true,
    accessToken: async (force) => {
      if (force) refreshes.count++
      return `token-${refreshes.count + 1}`
    },
    sleep: async (ms) => void sleeps.push(ms),
  })
  return { client, calls, sleeps, refreshes }
}

describe('mapYoutubeItem', () => {
  it('parses "Artist - Title" and keeps the best thumbnail and watch URL', () => {
    expect(mapYoutubeItem(item('abc123', 'Bicep - Glue (Official Video)', 'BICEP'))).toEqual({
      provider: 'youtube',
      trackId: 'abc123',
      title: 'Glue',
      artists: ['Bicep'],
      artworkUrl: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
      url: 'https://www.youtube.com/watch?v=abc123',
    })
  })

  it('falls back to the owner channel, minus " - Topic"', () => {
    expect(mapYoutubeItem(item('v1', 'Xtal', 'Aphex Twin - Topic'))).toMatchObject({ title: 'Xtal', artists: ['Aphex Twin'] })
  })

  it('keeps unlisted videos', () => {
    expect(mapYoutubeItem(item('v2', 'A - B', 'A', { status: { privacyStatus: 'unlisted' } }))?.trackId).toBe('v2')
  })

  it('skips private and deleted videos and non-video entries', () => {
    expect(mapYoutubeItem(item('p1', 'Private video', undefined, { status: { privacyStatus: 'private' } }))).toBeUndefined()
    expect(mapYoutubeItem(item('d1', 'Deleted video', undefined, { status: { privacyStatus: 'privacyStatusUnspecified' } }))).toBeUndefined()
    // Some responses omit `status`; the placeholder title without an owner channel is the remaining signal.
    expect(mapYoutubeItem(item('d2', 'Deleted video', undefined, { status: undefined }))).toBeUndefined()
    expect(mapYoutubeItem(item('p2', 'Private video', undefined, { status: undefined }))).toBeUndefined()
    const channelEntry = item('c1', 'A channel', 'X')
    channelEntry.snippet.resourceId = { kind: 'youtube#channel', videoId: 'c1' }
    expect(mapYoutubeItem(channelEntry)).toBeUndefined()
    expect(mapYoutubeItem({ snippet: { title: 'no id' } })).toBeUndefined()
    expect(mapYoutubeItem(null)).toBeUndefined()
  })

  it('does not mistake a real video called "Deleted video" for a deleted one', () => {
    expect(mapYoutubeItem(item('r1', 'Deleted video', 'Some Band'))?.title).toBe('Deleted video')
  })
})

describe('mapYoutubePlaylist', () => {
  it('maps title, owner, count, thumbnail and URL', () => {
    expect(
      mapYoutubePlaylist({
        id: 'PL123',
        snippet: { title: 'Techno', channelTitle: 'Nick', thumbnails: { medium: { url: 'https://i.ytimg.com/m.jpg' }, maxres: { url: 'https://i.ytimg.com/max.jpg' } } },
        contentDetails: { itemCount: 42 },
      }),
    ).toEqual({
      remoteId: 'PL123',
      name: 'Techno',
      owner: 'Nick',
      trackCount: 42,
      imageUrl: 'https://i.ytimg.com/max.jpg',
      url: 'https://www.youtube.com/playlist?list=PL123',
    })
    expect(mapYoutubePlaylist({ id: 'PL9' })).toEqual({ remoteId: 'PL9', name: 'Untitled playlist', url: 'https://www.youtube.com/playlist?list=PL9' })
    expect(mapYoutubePlaylist({})).toBeUndefined()
  })
})

describe('parseIsoDurationMs', () => {
  it.each([
    ['PT3M35S', 215_000],
    ['PT1H2M3S', 3_723_000],
    ['PT45S', 45_000],
    ['PT10M', 600_000],
    ['P1DT1S', 86_401_000],
  ])('%s', (text, ms) => expect(parseIsoDurationMs(text)).toBe(ms))

  it('rejects live streams and junk', () => {
    expect(parseIsoDurationMs('P0D')).toBeUndefined()
    expect(parseIsoDurationMs('PT0S')).toBeUndefined()
    expect(parseIsoDurationMs('')).toBeUndefined()
    expect(parseIsoDurationMs('3:35')).toBeUndefined()
    expect(parseIsoDurationMs(undefined)).toBeUndefined()
  })
})

describe('YoutubeClient', () => {
  it('reads the channel title as the account name', async () => {
    const h = harness(() => jsonResponse(200, { items: [{ id: 'UC1', snippet: { title: 'Nick’s Channel' } }] }))
    expect(await h.client.fetchAccountName()).toBe('Nick’s Channel')
    const url = new URL(h.calls[0]!.url)
    expect(url.origin + url.pathname).toBe('https://www.googleapis.com/youtube/v3/channels')
    expect(Object.fromEntries(url.searchParams)).toEqual({ part: 'snippet', mine: 'true' })
    expect(h.calls[0]!.init?.headers?.Authorization).toBe('Bearer token-1')

    const none = harness(() => jsonResponse(200, { items: [] }))
    expect(await none.client.fetchAccountName()).toBeUndefined()
  })

  it('pages through my playlists with page tokens', async () => {
    const h = harness((url) => {
      if (url.pathname !== '/youtube/v3/playlists') return jsonResponse(200, { items: [] })
      expect(url.searchParams.get('mine')).toBe('true')
      expect(url.searchParams.get('maxResults')).toBe('50')
      const token = url.searchParams.get('pageToken')
      if (token === null) return jsonResponse(200, { items: [{ id: 'PL1', snippet: { title: 'One' } }], nextPageToken: 'T2' })
      if (token === 'T2') return jsonResponse(200, { items: [{ id: 'PL2', snippet: { title: 'Two' } }], nextPageToken: 'T3' })
      return jsonResponse(200, { items: [{ id: 'PL3', snippet: { title: 'Three' } }] })
    })
    expect((await h.client.listPlaylists()).map((p) => p.remoteId)).toEqual(['PL1', 'PL2', 'PL3'])
    expect(h.calls.filter((call) => new URL(call.url).pathname.endsWith('/playlists'))).toHaveLength(3)
  })

  /** An account with a music playlist, a tutorials playlist, a mixed one, an empty one, and likes. */
  const account = (overrides: { videos?: () => ReturnType<typeof jsonResponse> } = {}) =>
    harness((url) => {
      const resource = url.pathname.split('/').pop()
      if (resource === 'channels') {
        return jsonResponse(200, { items: [{ id: 'UC1', snippet: { title: 'Nick' }, contentDetails: { relatedPlaylists: { likes: 'LL' } } }] })
      }
      if (resource === 'playlists') {
        return jsonResponse(200, {
          items: [
            { id: 'PLmusic', snippet: { title: 'Warm up' }, contentDetails: { itemCount: 2 } },
            { id: 'PLtalks', snippet: { title: 'Tutorials' }, contentDetails: { itemCount: 3 } },
            { id: 'PLmixed', snippet: { title: 'Mixed' }, contentDetails: { itemCount: 3 } },
            { id: 'PLempty', snippet: { title: 'New' }, contentDetails: { itemCount: 0 } },
          ],
        })
      }
      if (resource === 'playlistItems') {
        const ids = { PLmusic: ['m1', 'm2'], PLtalks: ['t1', 't2', 't3'], PLmixed: ['m1', 't1', 't2'], LL: ['t1', 'm1', 'm2'] }[url.searchParams.get('playlistId') ?? ''] ?? []
        return jsonResponse(200, { items: ids.map((id) => item(id, `A - ${id}`, 'A')) })
      }
      if (overrides.videos) return overrides.videos()
      return jsonResponse(200, {
        items: (url.searchParams.get('id') ?? '').split(',').map((id) => ({
          id,
          snippet: { categoryId: id.startsWith('m') ? '10' : '27' },
          contentDetails: { duration: 'PT3M' },
        })),
      })
    })

  it('lists liked songs first and leaves out playlists that are not music', async () => {
    const h = account()
    const playlists = await h.client.listPlaylists()
    expect(playlists.map((p) => [p.remoteId, p.name])).toEqual([
      ['LL', 'Liked songs'],
      ['PLmusic', 'Warm up'],
      ['PLmixed', 'Mixed'],
      ['PLempty', 'New'],
    ])
    expect(playlists[0]).toMatchObject({ owner: 'Nick', url: 'https://music.youtube.com/playlist?list=LM' })
    // The empty playlist is not sampled, and the three sampled ones share one videos call.
    const paths = h.calls.map((call) => new URL(call.url).pathname.split('/').pop())
    expect(paths.filter((path) => path === 'playlistItems')).toHaveLength(3)
    expect(paths.filter((path) => path === 'videos')).toHaveLength(1)
  })

  it('does not judge a playlist again until its item count changes', async () => {
    const h = account()
    await h.client.listPlaylists()
    const before = h.calls.length
    await h.client.listPlaylists()
    expect(h.calls.slice(before).map((call) => new URL(call.url).pathname.split('/').pop())).toEqual(['playlists', 'channels'])
  })

  it('shows every playlist when the categories cannot be read', async () => {
    const h = account({ videos: () => jsonResponse(400, { error: { code: 400, message: 'Bad Request' } }) })
    expect((await h.client.listPlaylists()).map((p) => p.remoteId)).toEqual(['LL', 'PLmusic', 'PLtalks', 'PLmixed', 'PLempty'])
  })

  it('keeps only the songs among the liked videos', async () => {
    const h = account()
    const tracks = await h.client.listTracks('LL')
    expect(tracks.map((t) => [t.trackId, t.durationMs])).toEqual([
      ['m1', 180_000],
      ['m2', 180_000],
    ])
  })

  it('fails the liked songs sync when the categories cannot be read, instead of syncing every liked video', async () => {
    const h = account({ videos: () => jsonResponse(400, { error: { code: 400, message: 'Bad Request' } }) })
    await expect(h.client.listTracks('LL')).rejects.toMatchObject({ kind: 'http' })
  })

  it('pages through playlist items, skips dead videos and fills in durations', async () => {
    const h = harness((url) => {
      if (url.pathname.endsWith('/playlistItems')) {
        expect(url.searchParams.get('playlistId')).toBe('PL1')
        expect(url.searchParams.get('part')).toBe('snippet,contentDetails,status')
        return url.searchParams.get('pageToken') === null
          ? jsonResponse(200, {
              items: [item('v1', 'Bicep - Glue', 'BICEP'), item('gone', 'Deleted video', undefined, { status: { privacyStatus: 'privacyStatusUnspecified' } })],
              nextPageToken: 'NEXT',
            })
          : jsonResponse(200, { items: [item('v2', 'Opus', 'Eric Prydz - Topic'), item('v1', 'Bicep - Glue', 'BICEP')] })
      }
      expect(url.pathname).toBe('/youtube/v3/videos')
      expect(url.searchParams.get('id')).toBe('v1,v2')
      return jsonResponse(200, {
        items: [
          { id: 'v1', contentDetails: { duration: 'PT4M29S' } },
          { id: 'v2', contentDetails: { duration: 'PT9M3S' } },
        ],
      })
    })
    const tracks = await h.client.listTracks('PL1')
    expect(tracks.map((t) => [t.trackId, t.title, t.artists, t.durationMs])).toEqual([
      ['v1', 'Glue', ['Bicep'], 269_000],
      ['v2', 'Opus', ['Eric Prydz'], 543_000],
      ['v1', 'Glue', ['Bicep'], 269_000],
    ])
    expect(h.calls).toHaveLength(3)
  })

  it('asks for durations 50 ids at a time', async () => {
    const items = Array.from({ length: 70 }, (_, i) => item(`v${i}`, `A - T${i}`, 'A'))
    const idBatches: number[] = []
    const h = harness((url) => {
      if (url.pathname.endsWith('/playlistItems')) return jsonResponse(200, { items })
      idBatches.push((url.searchParams.get('id') ?? '').split(',').length)
      return jsonResponse(200, { items: [] })
    })
    expect(await h.client.listTracks('PL')).toHaveLength(70)
    expect(idBatches).toEqual([50, 20])
  })

  it('still returns the tracks when the duration lookup fails', async () => {
    const h = harness((url) =>
      url.pathname.endsWith('/playlistItems')
        ? jsonResponse(200, { items: [item('v1', 'A - B', 'A')] })
        : jsonResponse(400, { error: { code: 400, message: 'Bad Request' } }),
    )
    const tracks = await h.client.listTracks('PL1')
    expect(tracks).toHaveLength(1)
    expect(tracks[0]!.durationMs).toBeUndefined()
  })

  it('refreshes once on 401', async () => {
    const h = harness((_url, init) =>
      init?.headers?.Authorization === 'Bearer token-1'
        ? jsonResponse(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } })
        : jsonResponse(200, { items: [{ id: 'PL1', snippet: { title: 'One' } }] }),
    )
    expect(await h.client.listPlaylists()).toHaveLength(1)
    expect(h.refreshes.count).toBe(1)
  })

  it('backs off on 429', async () => {
    const h = harness((_url, _init, index) => (index === 0 ? jsonResponse(429, undefined, { 'Retry-After': '2' }) : jsonResponse(200, { items: [] })))
    await h.client.listPlaylists()
    expect(h.sleeps).toEqual([2000])
  })

  it('explains an exhausted quota, a disabled API and a missing playlist', async () => {
    const quota = harness(() =>
      jsonResponse(403, { error: { code: 403, message: 'The request cannot be completed because you have exceeded your quota.', errors: [{ reason: 'quotaExceeded' }] } }),
    )
    await expect(quota.client.listPlaylists()).rejects.toMatchObject({ kind: 'forbidden', message: expect.stringContaining('quota') })
    expect(quota.calls).toHaveLength(1)

    const disabled = harness(() => jsonResponse(403, { error: { code: 403, message: 'API not enabled', errors: [{ reason: 'accessNotConfigured' }] } }))
    await expect(disabled.client.listPlaylists()).rejects.toThrow(/not enabled/)

    const other = harness(() => jsonResponse(403, { error: { code: 403, message: 'Forbidden for some reason', errors: [{ reason: 'forbidden' }] } }))
    await expect(other.client.listPlaylists()).rejects.toThrow('YouTube refused the request: Forbidden for some reason')

    const missing = harness(() => jsonResponse(404, { error: { code: 404, message: 'The playlist cannot be found.', errors: [{ reason: 'playlistNotFound' }] } }))
    await expect(missing.client.listTracks('PLx')).rejects.toMatchObject({ kind: 'not-found' })
  })

  it('fails the listing when a later page cannot be read, instead of returning the pages so far', async () => {
    const h = harness((url) => {
      if (url.searchParams.get('pageToken') === null) return jsonResponse(200, { items: [{ id: 'PL1', snippet: { title: 'One' } }], nextPageToken: 'T2' })
      return { ...jsonResponse(200, {}), text: () => Promise.reject(new Error('connection reset')) }
    })
    await expect(h.client.listPlaylists()).rejects.toMatchObject({ kind: 'network' })

    const notListing = harness(() => jsonResponse(200, 'null'))
    await expect(notListing.client.listPlaylists()).rejects.toMatchObject({ kind: 'http', message: expect.stringContaining('not a listing') })
  })
})
