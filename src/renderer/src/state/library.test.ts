import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type LibrarySnapshot, type SelectorRecord } from '@shared/types'
import { applyEvent, isProviderSyncing, isSyncActive, syncKey, type LibraryData } from './library'

const base: LibraryData = {
  library: { libraryDir: '/lib', records: [], playlists: [] },
  settings: DEFAULT_SETTINGS,
  connections: null,
  appInfo: null,
  acquire: {},
  sync: {},
  keptDownloads: {},
}

describe('applyEvent', () => {
  it('replaces library, settings and connections wholesale', () => {
    const library: LibrarySnapshot = { libraryDir: '/other', records: [], playlists: [] }
    expect(applyEvent(base, { type: 'library-changed', library }).library).toBe(library)
    const settings = { ...DEFAULT_SETTINGS, targetBpm: 140 }
    expect(applyEvent(base, { type: 'settings-changed', settings }).settings.targetBpm).toBe(140)
    const connection = { configured: false, connected: false }
    const connections = {
      spotify: { provider: 'spotify' as const, ...connection },
      youtube: { provider: 'youtube' as const, ...connection },
      beatport: { provider: 'beatport' as const, ...connection },
    }
    expect(applyEvent(base, { type: 'connections-changed', connections }).connections).toBe(connections)
  })

  it('tracks acquisitions while in flight and forgets them at a terminal stage', () => {
    const searching = applyEvent(base, { type: 'acquire-status', status: { recordId: 'r1', stage: 'searching' } })
    expect(searching.acquire.r1.stage).toBe('searching')
    const downloading = applyEvent(searching, {
      type: 'acquire-status',
      status: { recordId: 'r1', stage: 'downloading', progress: 0.4 },
    })
    expect(downloading.acquire.r1.progress).toBe(0.4)
    for (const stage of ['imported', 'cancelled', 'error'] as const) {
      expect(applyEvent(downloading, { type: 'acquire-status', status: { recordId: 'r1', stage } }).acquire).toEqual({})
    }
    expect(base.acquire).toEqual({})
  })

  describe('kept downloads (AcquireStatus.filePath)', () => {
    const record = (id: string, importedAt?: string): SelectorRecord => ({
      id,
      title: id,
      artists: [],
      sources: [],
      prep: { markers: [], confirmed: false },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...(importedAt ? { audio: { fileName: 'a.mp3', format: 'mp3' as const, sizeBytes: 1, importedAt, origin: 'manual' as const } } : {}),
    })
    const withRecords = (...records: SelectorRecord[]): LibraryData => ({ ...base, library: { libraryDir: '/lib', records, playlists: [] } })
    const failed = (recordId: string, filePath?: string) =>
      ({ type: 'acquire-status', status: { recordId, stage: 'error', message: 'could not be attached', ...(filePath ? { filePath } : {}) } }) as const

    it('remembers an error that kept a file, and only those', () => {
      const state = withRecords(record('r1'), record('r2', '2026-02-02T00:00:00Z'))
      const one = applyEvent(state, failed('r1', '/lib/downloads/a.mp3'))
      expect(one.acquire).toEqual({})
      expect(one.keptDownloads).toEqual({ r1: { filePath: '/lib/downloads/a.mp3', message: 'could not be attached' } })
      const two = applyEvent(one, failed('r2', '/lib/downloads/b.mp3'))
      expect(two.keptDownloads.r2).toEqual({ filePath: '/lib/downloads/b.mp3', message: 'could not be attached', audioImportedAt: '2026-02-02T00:00:00Z' })
      expect(applyEvent(state, failed('r1')).keptDownloads).toEqual({})
      expect(state.keptDownloads).toEqual({})
    })

    it('forgets the kept file when anything newer happens to the record', () => {
      const kept = applyEvent(withRecords(record('r1'), record('r2')), failed('r1', '/lib/downloads/a.mp3'))
      for (const stage of ['searching', 'awaiting-purchase', 'downloading', 'imported', 'cancelled'] as const) {
        expect(applyEvent(kept, { type: 'acquire-status', status: { recordId: 'r1', stage } }).keptDownloads).toEqual({})
      }
      // an error without a file replaces it too; another record's status does not touch it
      expect(applyEvent(kept, failed('r1')).keptDownloads).toEqual({})
      expect(applyEvent(kept, { type: 'acquire-status', status: { recordId: 'r2', stage: 'searching' } }).keptDownloads).toBe(kept.keptDownloads)
    })

    it('prunes on library changes once the record has new audio or is gone, and otherwise keeps the same object', () => {
      const kept = applyEvent(withRecords(record('r1'), record('r2', '2026-02-02T00:00:00Z')), failed('r1', '/lib/downloads/a.mp3'))
      const both = applyEvent(kept, failed('r2', '/lib/downloads/b.mp3'))

      const unrelated: LibrarySnapshot = { libraryDir: '/lib', records: [{ ...record('r1'), title: 'renamed' }, record('r2', '2026-02-02T00:00:00Z')], playlists: [] }
      expect(applyEvent(both, { type: 'library-changed', library: unrelated }).keptDownloads).toBe(both.keptDownloads)

      const attached: LibrarySnapshot = { libraryDir: '/lib', records: [record('r1', '2026-03-03T00:00:00Z'), record('r2', '2026-02-02T00:00:00Z')], playlists: [] }
      expect(Object.keys(applyEvent(both, { type: 'library-changed', library: attached }).keptDownloads)).toEqual(['r2'])

      const replaced: LibrarySnapshot = { libraryDir: '/lib', records: [record('r1'), record('r2', '2026-04-04T00:00:00Z')], playlists: [] }
      expect(Object.keys(applyEvent(both, { type: 'library-changed', library: replaced }).keptDownloads)).toEqual(['r1'])

      const deleted: LibrarySnapshot = { libraryDir: '/lib', records: [], playlists: [] }
      expect(applyEvent(both, { type: 'library-changed', library: deleted }).keptDownloads).toEqual({})
    })
  })

  it('keeps the latest sync progress per playlist or provider', () => {
    const one = applyEvent(base, { type: 'sync-progress', progress: { provider: 'spotify', stage: 'fetching' } })
    const two = applyEvent(one, {
      type: 'sync-progress',
      progress: { provider: 'spotify', playlistId: 'p1', stage: 'merging' },
    })
    expect(Object.keys(two.sync).sort()).toEqual(['p1', 'provider:spotify'])
    expect(isProviderSyncing(two.sync, 'spotify')).toBe(true)
    expect(isProviderSyncing(two.sync, 'youtube')).toBe(false)
    const done = applyEvent(
      applyEvent(two, { type: 'sync-progress', progress: { provider: 'spotify', stage: 'done' } }),
      { type: 'sync-progress', progress: { provider: 'spotify', playlistId: 'p1', stage: 'error', message: 'x' } },
    )
    expect(isProviderSyncing(done.sync, 'spotify')).toBe(false)
    expect(done.sync.p1.message).toBe('x')
  })
})

describe('sync helpers', () => {
  it('keys and activity', () => {
    expect(syncKey({ provider: 'youtube' })).toBe('provider:youtube')
    expect(syncKey({ provider: 'youtube', playlistId: 'abc' })).toBe('abc')
    expect(isSyncActive(undefined)).toBe(false)
    expect(isSyncActive({ provider: 'spotify', stage: 'done' })).toBe(false)
    expect(isSyncActive({ provider: 'spotify', stage: 'fetching' })).toBe(true)
  })
})
