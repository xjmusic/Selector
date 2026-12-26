import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent } from '@shared/ipc'
import type { RemoteTrack, SyncProgress, SyncProvider } from '@shared/types'
import { LibraryStore } from '../store/LibraryStore'
import { ProviderError } from './http'
import { PlaylistSync } from './sync'
import type { RemotePlaylistInfo, SyncSource } from './syncSource'

class FakeSource implements SyncSource {
  connected = true
  playlists: RemotePlaylistInfo[] = []
  tracks = new Map<string, RemoteTrack[]>()
  listCalls = 0
  trackCalls: string[] = []
  /** When set, listTracks waits for it; lets a test overlap two syncs. */
  gate: Promise<void> | null = null
  failTracks: Error | null = null
  /** Who is waiting for listTracks to have been called so many times; see whenTrackCalls. */
  private trackCallWaiters: { count: number; resolve: () => void }[] = []

  constructor(
    readonly provider: SyncProvider,
    readonly label: string,
  ) {}

  async isConnected(): Promise<boolean> {
    return this.connected
  }

  async listPlaylists(): Promise<RemotePlaylistInfo[]> {
    this.listCalls++
    if (!this.connected) throw new ProviderError('not-connected', `${this.label} is not connected.`)
    return this.playlists
  }

  /**
   * Resolves once listTracks has been entered `count` times in all. A test that needs a sync to have reached the
   * network waits on this rather than on the wall clock: how long the library write before it takes is up to the disk
   * (and on Windows, the virus scanner), so any fixed wait is a guess that a slow machine eventually loses.
   */
  whenTrackCalls(count: number): Promise<void> {
    if (this.trackCalls.length >= count) return Promise.resolve()
    return new Promise((resolve) => this.trackCallWaiters.push({ count, resolve }))
  }

  async listTracks(remoteId: string): Promise<RemoteTrack[]> {
    this.trackCalls.push(remoteId)
    this.trackCallWaiters = this.trackCallWaiters.filter((waiter) => (this.trackCalls.length >= waiter.count ? (waiter.resolve(), false) : true))
    if (this.gate) await this.gate
    if (!this.connected) throw new ProviderError('not-connected', `${this.label} is not connected.`)
    if (this.failTracks) throw this.failTracks
    return this.tracks.get(remoteId) ?? []
  }
}

const track = (provider: SyncProvider, trackId: string, title: string, artists: string[], extra: Partial<RemoteTrack> = {}): RemoteTrack => ({
  provider,
  trackId,
  title,
  artists,
  ...extra,
})

let root: string
let library: LibraryStore
let spotify: FakeSource
let youtube: FakeSource
let events: AppEvent[]
let logs: string[]
let sync: PlaylistSync
let clock: number
/** Checked after every broadcast; see whenEvents. */
let eventWaiters: { done: () => boolean; resolve: () => void }[]

/** Resolves once the broadcast events satisfy `done`: the sync's own word that it got there, not a guess at how long it takes. */
const whenEvents = (done: () => boolean): Promise<void> =>
  done() ? Promise.resolve() : new Promise((resolve) => eventWaiters.push({ done, resolve }))

const progress = (): SyncProgress[] => events.flatMap((event) => (event.type === 'sync-progress' ? [event.progress] : []))
const stages = (): string[] => progress().map((p) => p.stage)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'selector-sync-test-'))
  library = await LibraryStore.open(join(root, 'library'))
  spotify = new FakeSource('spotify', 'Spotify')
  youtube = new FakeSource('youtube', 'YouTube')
  events = []
  eventWaiters = []
  logs = []
  clock = Date.parse('2026-12-13T10:00:00Z')
  sync = new PlaylistSync({
    library,
    sources: { spotify, youtube },
    broadcast: (event) => {
      events.push(event)
      eventWaiters = eventWaiters.filter((waiter) => (waiter.done() ? (waiter.resolve(), false) : true))
    },
    log: (m) => void logs.push(m),
    now: () => clock,
  })

  spotify.playlists = [
    { remoteId: 'sp1', name: 'House', owner: 'Nick', trackCount: 3, imageUrl: 'https://img/sp1', url: 'https://open.spotify.com/playlist/sp1' },
    { remoteId: 'sp2', name: 'Techno' },
  ]
  spotify.tracks.set('sp1', [
    track('spotify', 't1', 'Glue', ['Bicep'], { isrc: 'GBCFB1700123', durationMs: 269_000 }),
    track('spotify', 't2', 'Opus', ['Eric Prydz']),
    track('spotify', 't3', 'Cola', ['CamelPhat', 'Elderbrook']),
  ])
  spotify.tracks.set('sp2', [track('spotify', 't2', 'Opus', ['Eric Prydz']), track('spotify', 't4', 'Your Mind', ['Adam Beyer'])])
})

afterEach(async () => {
  vi.useRealTimers()
  sync.cancelStartupSync()
  await library.flush()
  rmSync(root, { recursive: true, force: true })
})

describe('listRemote', () => {
  it('lists the account playlists and marks the ones already synced', async () => {
    expect(await sync.listRemote('spotify')).toEqual([
      { provider: 'spotify', remoteId: 'sp1', name: 'House', owner: 'Nick', trackCount: 3, imageUrl: 'https://img/sp1', url: 'https://open.spotify.com/playlist/sp1', syncEnabled: false },
      { provider: 'spotify', remoteId: 'sp2', name: 'Techno', syncEnabled: false },
    ])
    await sync.setSync('spotify', 'sp1', true)
    const listed = await sync.listRemote('spotify')
    const local = library.findRemotePlaylist('spotify', 'sp1')
    expect(listed[0]).toMatchObject({ remoteId: 'sp1', playlistId: local?.id, syncEnabled: true })
    expect(listed[1]).toMatchObject({ remoteId: 'sp2', syncEnabled: false })
    expect(listed[1]).not.toHaveProperty('playlistId')
  })

  it('rejects with the provider error when not connected', async () => {
    spotify.connected = false
    await expect(sync.listRemote('spotify')).rejects.toThrow('Spotify is not connected.')
  })
})

describe('setSync', () => {
  it('creates the playlist and one wanted record per track (README 7a, 7b)', async () => {
    const snapshot = await sync.setSync('spotify', 'sp1', true)
    expect(snapshot.playlists).toHaveLength(1)
    const playlist = snapshot.playlists[0]!
    expect(playlist).toMatchObject({ provider: 'spotify', remoteId: 'sp1', name: 'House', owner: 'Nick', syncEnabled: true })
    expect(playlist.lastSyncedAt).toBeTypeOf('string')
    expect(playlist.lastSyncError).toBeUndefined()
    expect(snapshot.records.map((r) => r.title)).toEqual(['Glue', 'Opus', 'Cola'])
    expect(playlist.recordIds).toEqual(snapshot.records.map((r) => r.id))
    expect(new Set(snapshot.records.map((r) => r.id)).size).toBe(3)
    for (const record of snapshot.records) {
      expect(record.audio).toBeUndefined()
      expect(record.sources).toEqual([expect.objectContaining({ provider: 'spotify', playlistIds: [playlist.id] })])
    }
    expect(stages()).toEqual(['fetching', 'merging', 'done'])
    expect(progress().at(-1)).toMatchObject({ playlistId: playlist.id, provider: 'spotify', newRecords: 3 })
  })

  it('uses the listing the user just saw instead of fetching it again', async () => {
    await sync.listRemote('spotify')
    await sync.setSync('spotify', 'sp1', true)
    expect(spotify.listCalls).toBe(1)
  })

  it('rejects a playlist that is not on the account', async () => {
    await expect(sync.setSync('spotify', 'nope', true)).rejects.toThrow(/not on the connected Spotify account/)
    expect(library.snapshot().playlists).toEqual([])
  })

  it('disabling keeps the playlist and its records but stops syncing it', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const snapshot = await sync.setSync('spotify', 'sp1', false)
    expect(snapshot.playlists[0]).toMatchObject({ syncEnabled: false })
    expect(snapshot.records).toHaveLength(3)
    spotify.trackCalls.length = 0
    await sync.syncNow()
    expect(spotify.trackCalls).toEqual([])
    // Disabling something never synced is a no-op, not an error.
    await expect(sync.setSync('spotify', 'sp2', false)).resolves.toMatchObject({ playlists: [expect.anything()] })
  })

  it('records the failure of the initial sync on the playlist and rejects', async () => {
    spotify.failTracks = new ProviderError('forbidden', 'Spotify refused the request.', 403)
    await expect(sync.setSync('spotify', 'sp1', true)).rejects.toThrow('Spotify refused the request.')
    const playlist = library.findRemotePlaylist('spotify', 'sp1')
    expect(playlist).toMatchObject({ syncEnabled: true, lastSyncError: 'Spotify refused the request.' })
    expect(playlist?.lastSyncedAt).toBeUndefined()
    expect(stages()).toEqual(['fetching', 'error'])
    expect(progress().at(-1)?.message).toBe('Spotify refused the request.')
  })
})

describe('syncNow', () => {
  it('is idempotent: a re-sync creates nothing new', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const before = library.snapshot()
    events.length = 0
    const after = await sync.syncNow(before.playlists[0]!.id)
    expect(after.records.map((r) => r.id)).toEqual(before.records.map((r) => r.id))
    expect(after.playlists[0]!.recordIds).toEqual(before.playlists[0]!.recordIds)
    expect(progress().at(-1)).toMatchObject({ stage: 'done', newRecords: 0 })
  })

  it('links a track already known from another playlist instead of duplicating it', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const snapshot = await sync.setSync('spotify', 'sp2', true)
    expect(snapshot.records.map((r) => r.title).sort()).toEqual(['Cola', 'Glue', 'Opus', 'Your Mind'])
    const opus = snapshot.records.find((r) => r.title === 'Opus')!
    expect(opus.sources[0]!.playlistIds).toHaveLength(2)
    expect(progress().at(-1)).toMatchObject({ newRecords: 1 })
  })

  it('matches the same song across providers by artist and title', async () => {
    await sync.setSync('spotify', 'sp1', true)
    youtube.playlists = [{ remoteId: 'yt1', name: 'From YouTube' }]
    youtube.tracks.set('yt1', [track('youtube', 'vid1', 'Glue', ['Bicep']), track('youtube', 'vid2', 'Something New', ['Nobody'])])
    const snapshot = await sync.setSync('youtube', 'yt1', true)
    expect(snapshot.records).toHaveLength(4)
    const glue = snapshot.records.find((r) => r.title === 'Glue')!
    expect(glue.sources.map((s) => s.provider).sort()).toEqual(['spotify', 'youtube'])
  })

  it('unlinks tracks that left the playlist, removes orphans without audio, follows remote order', async () => {
    await sync.setSync('spotify', 'sp1', true)
    await sync.setSync('spotify', 'sp2', true)
    const first = library.snapshot()
    const house = first.playlists.find((p) => p.remoteId === 'sp1')!
    const idOf = (title: string): string => first.records.find((r) => r.title === title)!.id

    // Glue gets audio, so it must survive leaving the playlist; Cola has none and is in no other playlist.
    const audio = join(root, 'glue.mp3')
    writeFileSync(audio, Buffer.alloc(32, 1))
    await library.attachAudio(idOf('Glue'), audio)

    spotify.tracks.set('sp1', [track('spotify', 't5', 'Brand New', ['Someone']), track('spotify', 't2', 'Opus', ['Eric Prydz'])])
    const after = await sync.syncNow(house.id)
    const houseAfter = after.playlists.find((p) => p.id === house.id)!
    const brandNew = after.records.find((r) => r.title === 'Brand New')!
    expect(houseAfter.recordIds).toEqual([brandNew.id, idOf('Opus')])
    expect(after.records.find((r) => r.title === 'Cola')).toBeUndefined()
    const glue = after.records.find((r) => r.title === 'Glue')!
    expect(glue.audio).toBeDefined()
    expect(glue.sources.flatMap((s) => s.playlistIds)).not.toContain(house.id)
    // Opus is still in both playlists.
    expect(after.records.find((r) => r.title === 'Opus')!.sources[0]!.playlistIds).toHaveLength(2)
  })

  it('never runs two syncs of one playlist at once', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const id = library.snapshot().playlists[0]!.id
    spotify.trackCalls.length = 0
    let release: () => void = () => undefined
    spotify.gate = new Promise<void>((resolve) => (release = resolve))
    const a = sync.syncNow(id)
    const b = sync.syncNow(id)
    const c = sync.syncPlaylist(id)
    // Held at the gate inside the first fetch; the other two requests have joined it by then or never will.
    await spotify.whenTrackCalls(1)
    expect(spotify.trackCalls).toEqual(['sp1'])
    release()
    await Promise.all([a, b, c])
    expect(spotify.trackCalls).toEqual(['sp1'])
    spotify.gate = null
    // Once it has finished, a new request syncs again.
    await sync.syncNow(id)
    expect(spotify.trackCalls).toEqual(['sp1', 'sp1'])
  })

  it('keeps lastSyncedAt and records the error when a re-sync fails, then clears it on success', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const { id, lastSyncedAt } = library.snapshot().playlists[0]!
    spotify.failTracks = new ProviderError('rate-limited', 'Spotify is rate-limiting XJ Selector.', 429)
    await expect(sync.syncNow(id)).rejects.toThrow(/rate-limiting/)
    expect(library.getPlaylist(id)).toMatchObject({ lastSyncedAt, lastSyncError: 'Spotify is rate-limiting XJ Selector.' })
    expect(library.snapshot().records).toHaveLength(3)
    spotify.failTracks = null
    await sync.syncNow(id)
    expect(library.getPlaylist(id)?.lastSyncError).toBeUndefined()
  })

  it('rejects unknown and local playlists', async () => {
    await expect(sync.syncNow('missing')).rejects.toThrow(/not found/)
    const local = await library.createLocalPlaylist('Mine')
    await expect(sync.syncNow(local.id)).rejects.toThrow(/Local playlists/)
  })

  it('copes with the playlist being deleted while its tracks are fetched', async () => {
    await sync.setSync('spotify', 'sp1', true)
    const id = library.snapshot().playlists[0]!.id
    let release: () => void = () => undefined
    spotify.gate = new Promise<void>((resolve) => (release = resolve))
    const running = sync.syncNow(id)
    // Deleted while the fetch is held at the gate, which is the case this test is about.
    await spotify.whenTrackCalls(1)
    await library.deletePlaylist(id)
    release()
    await expect(running).rejects.toThrow()
    expect(stages().at(-1)).toBe('error')
  })
})

describe('syncing every enabled playlist', () => {
  beforeEach(async () => {
    await sync.setSync('spotify', 'sp1', true)
    await sync.setSync('spotify', 'sp2', true)
    youtube.playlists = [{ remoteId: 'yt1', name: 'Videos' }]
    youtube.tracks.set('yt1', [track('youtube', 'vid9', 'Windowlicker', ['Aphex Twin'])])
    await sync.setSync('youtube', 'yt1', true)
    await sync.setSync('spotify', 'sp2', false)
    events.length = 0
    spotify.trackCalls.length = 0
    youtube.trackCalls.length = 0
  })

  it('syncs enabled playlists only and picks up renames', async () => {
    spotify.playlists[0] = { ...spotify.playlists[0]!, name: 'House (renamed)' }
    const snapshot = await sync.syncNow()
    expect(spotify.trackCalls).toEqual(['sp1'])
    expect(youtube.trackCalls).toEqual(['yt1'])
    expect(snapshot.playlists.find((p) => p.remoteId === 'sp1')?.name).toBe('House (renamed)')
    expect(stages().filter((s) => s === 'done')).toHaveLength(2)
  })

  it('resolves even when one provider fails, recording the error per playlist', async () => {
    youtube.failTracks = new ProviderError('forbidden', 'Quota used up.', 403)
    const result = await sync.syncAllEnabled({ skipDisconnected: false })
    expect(result).toEqual({ synced: 1, failed: 1 })
    expect(library.findRemotePlaylist('youtube', 'yt1')?.lastSyncError).toBe('Quota used up.')
    expect(library.findRemotePlaylist('spotify', 'sp1')?.lastSyncError).toBeUndefined()
    expect(logs).toEqual(['sync of youtube playlist "Videos" failed: Quota used up.'])
    await expect(sync.syncNow()).resolves.toBeDefined()
  })

  it('at startup skips providers that are not connected, without marking errors', async () => {
    youtube.connected = false
    const result = await sync.syncAllEnabled({ skipDisconnected: true })
    expect(result).toEqual({ synced: 1, failed: 0 })
    expect(youtube.trackCalls).toEqual([])
    expect(library.findRemotePlaylist('youtube', 'yt1')?.lastSyncError).toBeUndefined()
  })

  it('an explicit sync-all reports disconnected providers on their playlists', async () => {
    youtube.connected = false
    await sync.syncNow()
    expect(library.findRemotePlaylist('youtube', 'yt1')?.lastSyncError).toBe('YouTube is not connected.')
  })

  it('runs the scheduled startup sync in the background', async () => {
    // Only the timer is faked: the sync itself writes library.json through real file I/O, which fake timers must not stall.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    sync.scheduleStartupSync(5000)
    vi.advanceTimersByTime(4999)
    expect(spotify.trackCalls).toEqual([])
    expect(stages()).toEqual([])
    // Both enabled playlists finished (sp2 is disabled): the sync says so itself, however long the disk takes.
    const finished = whenEvents(() => stages().filter((s) => s === 'done' || s === 'error').length >= 2)
    vi.advanceTimersByTime(1)
    // The startup timer has fired, so the sync is under way: give the real clock back before waiting on it. The library
    // write retries a rename Windows refused (antivirus, indexer) after a setTimeout, which a still-faked clock would never run.
    vi.useRealTimers()
    await finished
    expect(stages().filter((s) => s === 'done')).toHaveLength(2)
    expect(spotify.trackCalls).toEqual(['sp1'])
    expect(youtube.trackCalls).toEqual(['yt1'])
    expect(logs).toEqual([])
  })

  it('stops asking a provider that says rate-limited and marks the playlists it did not reach', async () => {
    await sync.setSync('spotify', 'sp2', true)
    const message = 'Spotify says the request quota of this app is used up. Try again in about 12 hours.'
    spotify.failTracks = new ProviderError('rate-limited', message, 429, 12 * 3_600_000)
    spotify.trackCalls.length = 0
    events.length = 0

    const result = await sync.syncAllEnabled({ skipDisconnected: false })
    // One request found out; the second Spotify playlist was not fetched. YouTube is unaffected.
    expect(spotify.trackCalls).toHaveLength(1)
    expect(youtube.trackCalls).toEqual(['yt1'])
    expect(result).toEqual({ synced: 1, failed: 2 })
    expect(library.findRemotePlaylist('spotify', 'sp1')?.lastSyncError).toBe(message)
    expect(library.findRemotePlaylist('spotify', 'sp2')?.lastSyncError).toBe(message)
    const errors = progress().filter((p) => p.stage === 'error')
    expect(errors.map((p) => p.provider)).toEqual(['spotify', 'spotify'])
    expect(errors.every((p) => p.message === message)).toBe(true)

    // Later runs in the same session leave the provider alone until the time it named, listing included.
    spotify.failTracks = null
    spotify.trackCalls.length = 0
    const listCalls = spotify.listCalls
    expect(await sync.syncAllEnabled({ skipDisconnected: false })).toEqual({ synced: 1, failed: 2 })
    expect(spotify.trackCalls).toEqual([])
    expect(spotify.listCalls).toBe(listCalls)

    clock += 12 * 3_600_000 + 1
    expect(await sync.syncAllEnabled({ skipDisconnected: false })).toEqual({ synced: 3, failed: 0 })
    expect(library.findRemotePlaylist('spotify', 'sp2')?.lastSyncError).toBeUndefined()
  })

  it('a rate limit without a Retry-After only ends the current run for that provider', async () => {
    await sync.setSync('spotify', 'sp2', true)
    spotify.failTracks = new ProviderError('rate-limited', 'Spotify is rate-limiting XJ Selector. Try again later.', 429)
    spotify.trackCalls.length = 0
    await sync.syncAllEnabled({ skipDisconnected: false })
    expect(spotify.trackCalls).toHaveLength(1)
    spotify.failTracks = null
    expect(await sync.syncAllEnabled({ skipDisconnected: false })).toEqual({ synced: 3, failed: 0 })
  })
})

describe('forgetData', () => {
  beforeEach(() => {
    youtube.playlists = [{ remoteId: 'yt1', name: 'Mix' }]
    youtube.tracks.set('yt1', [track('youtube', 'v1', 'Glue', ['Bicep'])])
  })

  it('takes out what was synced, and only from that provider', async () => {
    await sync.setSync('youtube', 'yt1', true)
    await sync.setSync('spotify', 'sp2', true)
    await sync.forgetData('youtube')
    expect(library.snapshot().playlists.map((p) => p.provider)).toEqual(['spotify'])
    expect(library.snapshot().records.map((r) => r.title).sort()).toEqual(['Opus', 'Your Mind'])
  })

  it('a sync that was running puts nothing back and reports no failure', async () => {
    await sync.setSync('youtube', 'yt1', true)
    youtube.playlists = [{ remoteId: 'yt1', name: 'Renamed' }]
    let open = (): void => undefined
    youtube.gate = new Promise((resolve) => (open = resolve))
    const running = sync.syncNow()
    await youtube.whenTrackCalls(2)
    await sync.forgetData('youtube')
    open()
    await running
    expect(library.snapshot().playlists).toEqual([])
    expect(library.snapshot().records).toEqual([])
    expect(stages()).not.toContain('error')
  })

  it('a listing that was running does not bring the playlist back', async () => {
    await sync.setSync('youtube', 'yt1', true)
    let open = (): void => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    youtube.listPlaylists = async () => {
      await gate
      return [{ remoteId: 'yt1', name: 'Renamed' }]
    }
    const running = sync.syncNow()
    const enabling = sync.setSync('youtube', 'yt9', true)
    await sync.forgetData('youtube')
    open()
    await running
    await expect(enabling).rejects.toThrow()
    expect(library.snapshot().playlists).toEqual([])
  })
})
