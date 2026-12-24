import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANALYSIS_VERSION,
  type LibrarySnapshot,
  type Preparation,
  type RecordAnalysis,
  type RemoteTrack,
  type SelectorRecord,
  type WaveformData,
} from '@shared/types'
import { playabilityOf, recordStatus } from '@core/structure'
import { analysisKeyFor, gridKey } from '@shared/grid'
import { LibraryStore } from './LibraryStore'
import { downloadsDirOf, listKeptDownloads, rememberKeptDownload, sidecarPathOf } from './keptDownloads'
import { MAX_IMPORT_BUFFER_BYTES, sanitiseBufferImport } from './sanitise'

let root: string
let libraryDir: string
let sourceDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selector-library-test-'))
  libraryDir = join(root, 'library')
  sourceDir = join(root, 'source')
  mkdirSync(sourceDir)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function audioFile(name: string, bytes = 64): string {
  const path = join(sourceDir, name)
  writeFileSync(path, Buffer.alloc(bytes, 7))
  return path
}

const readLibraryJson = (dir = libraryDir): { schemaVersion: number; records: unknown[]; playlists: unknown[] } =>
  JSON.parse(readFileSync(join(dir, 'library.json'), 'utf8'))

const track = (trackId: string, title: string, artists: string[], extra: Partial<RemoteTrack> = {}): RemoteTrack => ({
  provider: 'spotify',
  trackId,
  title,
  artists,
  ...extra,
})

function analysisFor(recordId: string, gridKey = '126:0.1'): RecordAnalysis {
  return {
    version: ANALYSIS_VERSION,
    recordId,
    gridKey,
    durationSec: 4,
    sampleRate: 44100,
    beatCount: 2,
    loudness: { rmsDb: -12, peakDb: -1, gainDb: 2 },
    key: { tonic: 9, mode: 'minor', camelot: '8A', confidence: 0.8, chroma: new Array<number>(12).fill(1 / 12) },
    bands: { lowMidHz: 200, midHighHz: 2500, energyShare: { low: 0.5, mid: 0.3, high: 0.2 } },
    beatEnergy: { low: [1, 0.5], mid: [0.2, 1], high: [1, 1] },
    lowPattern: [1, 0, 0, 0, 1, 0, 0, 0],
    suggestedGrid: { bpm: 126, firstBeatSec: 0.1, confidence: 0.9 },
  }
}

const validPrep = (): Preparation => ({
  grid: { bpm: 126, firstBeatSec: 0.12 },
  meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
  markers: [
    { id: 'm3', beat: 96, kind: 'break' },
    { id: 'm1', beat: 16, kind: 'break', label: 'intro break' },
    { id: 'm2', beat: 32, kind: 'drop' },
  ],
  primeDropMarkerId: 'm2',
  confirmed: true,
  notes: 'banger',
})

async function storeWithRecord(fileName = 'Daft Punk - Around the World.mp3') {
  const store = await LibraryStore.open(libraryDir)
  const playlist = await store.createLocalPlaylist('Crate')
  const [record] = await store.importFiles(playlist.id, [audioFile(fileName)])
  return { store, playlist, record }
}

describe('LibraryStore: opening', () => {
  it('creates the layout and an empty library.json', async () => {
    const store = await LibraryStore.open(libraryDir)
    expect(store.recovery).toBe('none')
    expect(store.snapshot()).toEqual({ libraryDir, records: [], playlists: [] })
    expect(readLibraryJson()).toEqual({ schemaVersion: 1, records: [], playlists: [] })
    expect(existsSync(join(libraryDir, 'records'))).toBe(true)
  })

  it('reopens what it wrote', async () => {
    const { store, record } = await storeWithRecord()
    await store.savePrep(record.id, validPrep())
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.recovery).toBe('none')
    expect(reopened.snapshot()).toEqual(store.snapshot())
  })

  it('recovers from library.json.bak when library.json is corrupt', async () => {
    const store = await LibraryStore.open(libraryDir)
    const first = await store.createLocalPlaylist('One')
    await store.createLocalPlaylist('Two')
    // The .bak is the version before the last write: it holds only "One".
    writeFileSync(join(libraryDir, 'library.json'), '{"schemaVersion":1,"records":[{"id":')
    const recovered = await LibraryStore.open(libraryDir)
    expect(recovered.recovery).toBe('backup')
    expect(recovered.snapshot().playlists.map((p) => p.name)).toEqual(['One'])
    expect(recovered.snapshot().playlists[0].id).toBe(first.id)
    // The primary is valid again and the store keeps working.
    expect(readLibraryJson().playlists).toHaveLength(1)
    await recovered.createLocalPlaylist('Three')
    expect((await LibraryStore.open(libraryDir)).snapshot().playlists.map((p) => p.name)).toEqual(['One', 'Three'])
  })

  it('recovers from the backup when library.json is missing or is valid JSON of the wrong shape', async () => {
    const store = await LibraryStore.open(libraryDir)
    await store.createLocalPlaylist('One')
    await store.createLocalPlaylist('Two')
    rmSync(join(libraryDir, 'library.json'))
    expect((await LibraryStore.open(libraryDir)).recovery).toBe('backup')
    writeFileSync(join(libraryDir, 'library.json'), '{"hello":"world"}')
    const recovered = await LibraryStore.open(libraryDir)
    expect(recovered.recovery).toBe('backup')
    expect(recovered.snapshot().playlists.map((p) => p.name)).toEqual(['One'])
  })

  it('sets unreadable files aside instead of overwriting them when there is no usable backup', async () => {
    mkdirSync(libraryDir, { recursive: true })
    writeFileSync(join(libraryDir, 'library.json'), 'not json at all')
    const store = await LibraryStore.open(libraryDir)
    expect(store.recovery).toBe('reset')
    expect(store.snapshot().records).toEqual([])
    const kept = readdirSync(libraryDir).filter((name) => name.startsWith('library.json.corrupt-'))
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(libraryDir, kept[0]), 'utf8')).toBe('not json at all')
  })

  it('refuses a library written by a newer schema rather than treating it as corrupt', async () => {
    mkdirSync(libraryDir, { recursive: true })
    const newer = JSON.stringify({ schemaVersion: 99, records: [], playlists: [] })
    writeFileSync(join(libraryDir, 'library.json'), newer)
    await expect(LibraryStore.open(libraryDir)).rejects.toThrow(/newer version/)
    expect(readFileSync(join(libraryDir, 'library.json'), 'utf8')).toBe(newer)
  })

  it('drops dangling references when loading', async () => {
    const { store, playlist, record } = await storeWithRecord()
    const file = readLibraryJson() as { playlists: { recordIds: string[] }[] }
    file.playlists[0].recordIds.push('ghost')
    writeFileSync(join(libraryDir, 'library.json'), JSON.stringify(file))
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getPlaylist(playlist.id)?.recordIds).toEqual([record.id])
    expect(store.hasRecord(record.id)).toBe(true)
  })
})

describe('LibraryStore: playlists', () => {
  it('creates, renames and emits a fresh snapshot each time', async () => {
    const store = await LibraryStore.open(libraryDir)
    const seen: LibrarySnapshot[] = []
    store.on('changed', (snapshot) => seen.push(snapshot))
    const playlist = await store.createLocalPlaylist('  Friday  ')
    expect(playlist).toMatchObject({ provider: 'local', name: 'Friday', recordIds: [], syncEnabled: false })
    expect(playlist.id).toMatch(/^[0-9a-f-]{36}$/)
    await store.renamePlaylist(playlist.id, 'Saturday')
    expect(seen).toHaveLength(2)
    expect(seen[0].playlists[0].name).toBe('Friday')
    expect(seen[1].playlists[0].name).toBe('Saturday')
    expect(seen[0]).not.toBe(seen[1])
    // Snapshots are copies: mutating one must not leak into the store.
    seen[1].playlists[0].name = 'hacked'
    expect(store.snapshot().playlists[0].name).toBe('Saturday')
    expect(readLibraryJson().playlists).toHaveLength(1)
  })

  it('rejects bad names and unknown ids without emitting or writing', async () => {
    const store = await LibraryStore.open(libraryDir)
    let events = 0
    store.on('changed', () => events++)
    await expect(store.createLocalPlaylist('   ')).rejects.toThrow(/must not be empty/)
    await expect(store.createLocalPlaylist(42 as unknown as string)).rejects.toThrow(/must be a string/)
    await expect(store.renamePlaylist('nope', 'x')).rejects.toThrow(/Playlist not found/)
    await expect(store.deletePlaylist('nope')).rejects.toThrow(/Playlist not found/)
    expect(events).toBe(0)
    expect(store.snapshot().playlists).toEqual([])
  })

  it('deletePlaylist applies the orphan rule', async () => {
    const store = await LibraryStore.open(libraryDir)
    const a = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'A', name: 'A' })
    const b = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'B', name: 'B' })
    await store.mergePlaylistTracks(a.id, [
      track('t1', 'Only In A', ['X']),
      track('t2', 'In Both', ['Y']),
      track('t3', 'Has Audio', ['Z']),
    ])
    await store.mergePlaylistTracks(b.id, [track('t2', 'In Both', ['Y'])])
    const byTitle = (title: string) => store.snapshot().records.find((r) => r.title === title)
    const withAudio = byTitle('Has Audio')!
    await store.attachAudio(withAudio.id, audioFile('z.wav'))
    const onlyInA = byTitle('Only In A')!
    const inBoth = byTitle('In Both')!

    await store.deletePlaylist(a.id)

    expect(store.getPlaylist(a.id)).toBeUndefined()
    // No other playlist and no audio: removed.
    expect(store.hasRecord(onlyInA.id)).toBe(false)
    // Still in B: kept, link to A dropped.
    expect(store.getRecord(inBoth.id)?.sources[0].playlistIds).toEqual([b.id])
    // Has audio: kept even though it is in no playlist now.
    const kept = store.getRecord(withAudio.id)!
    expect(kept.sources[0].playlistIds).toEqual([])
    expect(existsSync(store.audioPathOf(kept.id)!)).toBe(true)
    expect(store.getPlaylist(b.id)?.recordIds).toEqual([inBoth.id])
  })
})

describe('forgetProvider', () => {
  const yt = (trackId: string, title: string): RemoteTrack =>
    track(trackId, title, ['X'], {
      provider: 'youtube',
      durationMs: 200_000,
      url: `https://www.youtube.com/watch?v=${trackId}`,
      artworkUrl: `https://i.ytimg.com/vi/${trackId}/hq.jpg`,
    })

  it('removes the playlists and the records without music, and unlinks the rest', async () => {
    const store = await LibraryStore.open(libraryDir)
    const remote = await store.upsertRemotePlaylist({ provider: 'youtube', remoteId: 'Y', name: 'My YouTube mix' })
    const spotify = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    const mine = await store.createLocalPlaylist('Mine')
    await store.mergePlaylistTracks(remote.id, [yt('y1', 'Wanted'), yt('y2', 'Owned'), yt('y3', 'Purchased'), yt('y4', 'On Spotify Too')])
    await store.mergePlaylistTracks(spotify.id, [track('s4', 'On Spotify Too', ['X'])])
    const byTitle = (title: string) => store.snapshot().records.find((r) => r.title === title)
    const [wanted, owned, purchased] = ['Wanted', 'Owned', 'Purchased'].map((title) => byTitle(title)!)
    await store.attachAudio(owned.id, audioFile('owned.wav'))
    await store.addToPlaylist(mine.id, [wanted.id, owned.id])
    // A paid download waiting to be attached.
    mkdirSync(join(libraryDir, 'downloads'), { recursive: true })
    const download = join(libraryDir, 'downloads', 'purchased.wav')
    writeFileSync(download, 'audio')
    await rememberKeptDownload(download, purchased.id)

    await store.forgetProvider('youtube')

    expect(store.snapshot().playlists.map((p) => p.name)).toEqual(['S', 'Mine'])
    expect(store.hasRecord(wanted.id)).toBe(false)
    expect(store.getPlaylist(mine.id)?.recordIds).toEqual([owned.id])
    const kept = store.getRecord(owned.id)!
    expect(kept).toMatchObject({ title: 'Owned', artists: ['X'], sources: [] })
    expect(kept.artworkUrl).toBeUndefined()
    expect(kept.providerDurationMs).toBeUndefined()
    expect(existsSync(store.audioPathOf(owned.id)!)).toBe(true)
    expect(store.hasRecord(purchased.id)).toBe(true)
    expect(existsSync(download)).toBe(true)
    expect(byTitle('On Spotify Too')?.sources.map((s) => s.provider)).toEqual(['spotify'])

    // Nothing of it is left on disk, the backup included, and the library opens again.
    for (const file of readdirSync(libraryDir).filter((name) => name.startsWith('library.json'))) {
      const text = readFileSync(join(libraryDir, file), 'utf8')
      expect(text).not.toMatch(/youtube|ytimg|Wanted/i)
    }
    expect((await LibraryStore.open(libraryDir)).snapshot().records).toHaveLength(3)
  })

  it('keeps artwork that did not come from Google, and leaves other providers alone', async () => {
    const store = await LibraryStore.open(libraryDir)
    const remote = await store.upsertRemotePlaylist({ provider: 'youtube', remoteId: 'Y', name: 'Y' })
    await store.mergePlaylistTracks(remote.id, [{ ...yt('y1', 'Owned'), artworkUrl: 'https://i.scdn.co/image/1' }])
    const id = store.snapshot().records[0].id
    await store.attachAudio(id, audioFile('a.wav'))
    await store.forgetProvider('spotify')
    expect(store.snapshot().playlists).toHaveLength(1)
    await store.forgetProvider('youtube')
    expect(store.getRecord(id)?.artworkUrl).toBe('https://i.scdn.co/image/1')
  })
})

describe('LibraryStore: libraries written by pre-release builds', () => {
  /** A library as an older build left it: analysis keys without the "v", and no musical key on the records. */
  async function legacyLibrary() {
    const { store, record, playlist } = await storeWithRecord()
    const [second] = await store.importFiles(playlist.id, [audioFile('second.wav')])
    const [bare] = await store.importFiles(playlist.id, [audioFile('bare.wav')])
    await store.savePrep(record.id, validPrep())
    await store.saveAnalysis(record.id, analysisFor(record.id, gridKey(validPrep().grid!)))
    await store.saveAnalysis(second!.id, analysisFor(second!.id, 'grid-B'))
    await store.flush()
    const prep = store.getRecord(record.id)!.prep
    const file = JSON.parse(readFileSync(join(libraryDir, 'library.json'), 'utf8')) as { records: SelectorRecord[] }
    for (const stored of file.records) {
      if (stored.analysisKey) stored.analysisKey = stored.analysisKey.replace(/^v/, '')
      delete stored.key
    }
    writeFileSync(join(libraryDir, 'library.json'), JSON.stringify(file))
    return { recordId: record.id, secondId: second!.id, bareId: bare!.id, prep, legacyText: JSON.stringify(file) }
  }

  it('rewrites legacy analysis keys and fills the musical key in from analysis.json, once', async () => {
    const { recordId, secondId, bareId, prep, legacyText } = await legacyLibrary()
    const store = await LibraryStore.open(libraryDir)
    expect(store.recovery).toBe('none')
    const migrated = store.getRecord(recordId)!
    expect(migrated.analysisKey).toBe(analysisKeyFor(validPrep().grid!))
    expect(migrated.key).toEqual({ tonic: 9, mode: 'minor', camelot: '8A' })
    expect(store.getRecord(secondId)?.analysisKey).toBe(`v${ANALYSIS_VERSION}:grid-B`)
    expect(store.getRecord(secondId)?.key?.camelot).toBe('8A')
    // A record that was never analysed has nothing to migrate.
    expect(store.getRecord(bareId)?.analysisKey).toBeUndefined()
    expect(store.getRecord(bareId)?.key).toBeUndefined()
    // Everything else is untouched: the preparation, the audio, the playlists.
    expect(migrated.prep).toEqual(prep)
    expect(migrated.prep.confirmed).toBe(true)
    expect(recordStatus(migrated)).toBe('prepared')

    // It is on disk, and the library as it was is the backup.
    const onDisk = readFileSync(join(libraryDir, 'library.json'), 'utf8')
    expect(onDisk).toContain(`"${analysisKeyFor(validPrep().grid!)}"`)
    expect(readFileSync(join(libraryDir, 'library.json.bak'), 'utf8')).toBe(legacyText)

    // The next open has nothing to do: the file is not written again.
    const stamp = statSync(join(libraryDir, 'library.json')).mtimeMs
    const again = await LibraryStore.open(libraryDir)
    expect(again.getRecord(recordId)).toEqual(migrated)
    expect(readFileSync(join(libraryDir, 'library.json'), 'utf8')).toBe(onDisk)
    expect(statSync(join(libraryDir, 'library.json')).mtimeMs).toBe(stamp)
  })

  it('leaves the key open when the analysis cannot be read, and still fixes the analysis key', async () => {
    const { recordId, secondId } = await legacyLibrary()
    writeFileSync(join(libraryDir, 'records', recordId, 'analysis.json'), '{broken')
    rmSync(join(libraryDir, 'records', secondId, 'analysis.json'))
    const store = await LibraryStore.open(libraryDir)
    expect(store.getRecord(recordId)?.analysisKey).toBe(analysisKeyFor(validPrep().grid!))
    expect(store.getRecord(recordId)?.key).toBeUndefined()
    expect(store.getRecord(secondId)?.key).toBeUndefined()
    // A fresh analysis fills it in, as for any record.
    const analysed = await store.saveAnalysis(recordId, analysisFor(recordId, gridKey(validPrep().grid!)))
    expect(analysed.key?.camelot).toBe('8A')
  })

  it('does not touch a library that is already current', async () => {
    const { store, record } = await storeWithRecord()
    await store.saveAnalysis(record.id, analysisFor(record.id, gridKey(validPrep().grid!)))
    await store.flush()
    const before = readFileSync(join(libraryDir, 'library.json'), 'utf8')
    const stamp = statSync(join(libraryDir, 'library.json')).mtimeMs
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getRecord(record.id)).toEqual(store.getRecord(record.id))
    expect(readFileSync(join(libraryDir, 'library.json'), 'utf8')).toBe(before)
    expect(statSync(join(libraryDir, 'library.json')).mtimeMs).toBe(stamp)
  })

  it('migrates a library that is adopted by moving to its folder', async () => {
    const { recordId } = await legacyLibrary()
    const elsewhere = join(root, 'elsewhere')
    const other = await LibraryStore.open(elsewhere)
    await other.moveTo(libraryDir)
    expect(other.getRecord(recordId)?.analysisKey).toBe(analysisKeyFor(validPrep().grid!))
    expect(other.getRecord(recordId)?.key?.camelot).toBe('8A')
  })
})

describe('LibraryStore: playlist membership by hand', () => {
  async function crate() {
    const store = await LibraryStore.open(libraryDir)
    const first = await store.createLocalPlaylist('First')
    const second = await store.createLocalPlaylist('Second')
    const [a, b, c] = await store.importFiles(first.id, [audioFile('a.wav'), audioFile('b.wav'), audioFile('c.wav')])
    return { store, first, second, a: a!, b: b!, c: c! }
  }

  it('addToPlaylist puts existing records into a second local playlist without copying anything', async () => {
    const { store, first, second, a, b, c } = await crate()
    const events: number[] = []
    store.on('changed', (snapshot) => events.push(snapshot.playlists.find((p) => p.id === second.id)!.recordIds.length))

    const result = await store.addToPlaylist(second.id, [c.id, a.id])
    expect(result.recordIds).toEqual([c.id, a.id])
    expect(events).toEqual([2])
    // The same records, not duplicates: one folder each, both playlists refer to it.
    expect(store.snapshot().records).toHaveLength(3)
    expect(store.getPlaylist(first.id)?.recordIds).toEqual([a.id, b.id, c.id])
    expect(store.getRecord(a.id)?.sources[0].playlistIds).toEqual([first.id, second.id])
    expect(store.getRecord(b.id)?.sources[0].playlistIds).toEqual([first.id])

    // Adding again changes nothing but appends what is new, in the order given.
    expect((await store.addToPlaylist(second.id, [a.id, b.id, b.id])).recordIds).toEqual([c.id, a.id, b.id])
    // And it survives a reopen.
    await store.flush()
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getPlaylist(second.id)?.recordIds).toEqual([c.id, a.id, b.id])
  })

  it('a synced (wanted) record can sit in a local playlist too', async () => {
    const { store, second } = await crate()
    const remote = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'R', name: 'R' })
    await store.mergePlaylistTracks(remote.id, [track('t1', 'Wanted One', ['X'])])
    const wanted = store.snapshot().records.find((r) => r.title === 'Wanted One')!
    await store.addToPlaylist(second.id, [wanted.id])
    expect(store.getPlaylist(second.id)?.recordIds).toEqual([wanted.id])
    // Its sources still say what it is: a Spotify track.
    expect(store.getRecord(wanted.id)?.sources.map((s) => s.provider)).toEqual(['spotify'])
    // The local playlist keeps it alive when the remote one drops it…
    await store.mergePlaylistTracks(remote.id, [])
    expect(store.hasRecord(wanted.id)).toBe(true)
    // …and taking it out of the last playlist it is in removes it, as it has no audio (the orphan rule).
    await store.removeFromPlaylist(second.id, [wanted.id])
    expect(store.hasRecord(wanted.id)).toBe(false)
  })

  it('removeFromPlaylist takes records out and keeps those with audio in the library', async () => {
    const { store, first, second, a, b, c } = await crate()
    await store.addToPlaylist(second.id, [a.id, b.id])
    const result = await store.removeFromPlaylist(first.id, [a.id, c.id, 'not-in-it'])
    expect(result.recordIds).toEqual([b.id])
    expect(store.getPlaylist(second.id)?.recordIds).toEqual([a.id, b.id])
    expect(store.getRecord(a.id)?.sources[0].playlistIds).toEqual([second.id])
    // In no playlist any more, but it has audio: still in the library, file and all.
    expect(store.getRecord(c.id)?.sources[0].playlistIds).toEqual([])
    expect(existsSync(store.audioPathOf(c.id)!)).toBe(true)
    // It can be put back.
    expect((await store.addToPlaylist(first.id, [c.id])).recordIds).toEqual([b.id, c.id])
    expect(store.getRecord(c.id)?.sources[0].playlistIds).toEqual([first.id])
  })

  it('refuses synced playlists and unknown ids, changing nothing', async () => {
    const { store, first, a } = await crate()
    const remote = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'R', name: 'R' })
    const before = readLibraryJson()
    let emitted = 0
    store.on('changed', () => emitted++)
    await expect(store.addToPlaylist(remote.id, [a.id])).rejects.toThrow(/local playlist/)
    await expect(store.removeFromPlaylist(remote.id, [a.id])).rejects.toThrow(/local playlist/)
    await expect(store.addToPlaylist('nope', [a.id])).rejects.toThrow(/Playlist not found/)
    await expect(store.removeFromPlaylist('nope', [a.id])).rejects.toThrow(/Playlist not found/)
    // One unknown record refuses the whole call, including the records before it.
    const second = store.snapshot().playlists.find((p) => p.name === 'Second')!
    await expect(store.addToPlaylist(second.id, [a.id, 'ghost'])).rejects.toThrow(/Record not found/)
    expect(store.getPlaylist(second.id)?.recordIds).toEqual([])
    expect(store.getPlaylist(first.id)?.recordIds).toHaveLength(3)
    expect(readLibraryJson()).toEqual(before)
    expect(emitted).toBe(0)
  })
})

describe('LibraryStore: importing and audio', () => {
  it('importFiles creates one record per file, guessing tags and copying the audio', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Crate')
    const first = audioFile('Daft Punk - Around the World.MP3', 100)
    const second = audioFile('untitled_jam.aif', 50)
    const records = await store.importFiles(playlist.id, [first, second])

    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({ title: 'Around the World', artists: ['Daft Punk'] })
    expect(records[0].audio).toMatchObject({
      fileName: 'Daft Punk - Around the World.mp3',
      format: 'mp3',
      sizeBytes: 100,
      origin: 'manual',
    })
    expect(records[1]).toMatchObject({ title: 'untitled jam', artists: [] })
    expect(records[1].audio).toMatchObject({ format: 'aiff', sizeBytes: 50 })
    expect(records[0].id).not.toBe(records[1].id)
    expect(records[0].sources).toEqual([
      { provider: 'local', trackId: expect.any(String), playlistIds: [playlist.id] },
    ])
    expect(records[0].prep).toEqual({ markers: [], confirmed: false })
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual(records.map((r) => r.id))

    const copied = store.audioPathOf(records[0].id)!
    expect(copied).toBe(join(libraryDir, 'records', records[0].id, 'Daft Punk - Around the World.mp3'))
    expect(readFileSync(copied)).toEqual(readFileSync(first))
    // The original is copied, not moved.
    expect(existsSync(first)).toBe(true)
  })

  it('importBuffer writes the bytes into a new record of a local playlist', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    const events: LibrarySnapshot[] = []
    store.on('changed', (snapshot) => events.push(snapshot))
    const data = Uint8Array.from({ length: 300 }, (_, i) => i % 251)

    const record = await store.importBuffer(playlist.id, {
      fileName: 'Demo Track 1.wav',
      data: data.buffer,
      title: '  Night Drive  ',
      artists: [' Selector Demo ', ''],
    })

    expect(record).toMatchObject({ title: 'Night Drive', artists: ['Selector Demo'], prep: { markers: [], confirmed: false } })
    expect(record.audio).toMatchObject({ fileName: 'Demo Track 1.wav', format: 'wav', sizeBytes: 300, origin: 'manual' })
    expect(record.sources).toEqual([{ provider: 'local', trackId: expect.any(String), playlistIds: [playlist.id] }])
    expect(record.analysisKey).toBeUndefined()
    const path = store.audioPathOf(record.id)!
    expect(path).toBe(join(store.recordDirOf(record.id), 'Demo Track 1.wav'))
    expect(new Uint8Array(readFileSync(path))).toEqual(data)
    // nothing but the audio file: the atomic write leaves no temp file behind
    expect(readdirSync(store.recordDirOf(record.id))).toEqual(['Demo Track 1.wav'])
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual([record.id])
    expect(events).toHaveLength(1)
    expect(events[0].records.map((r) => r.id)).toEqual([record.id])
    expect((await LibraryStore.open(libraryDir)).getRecord(record.id)).toEqual(record)
  })

  it('importBuffer accepts typed-array views and writes only the bytes they cover', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    const backing = Uint8Array.from({ length: 64 }, (_, i) => i)
    const view = new Uint8Array(backing.buffer, 16, 8)
    const fromView = await store.importBuffer(playlist.id, { fileName: 'a.aiff', data: view, title: 'A', artists: [] })
    expect([...readFileSync(store.audioPathOf(fromView.id)!)]).toEqual([16, 17, 18, 19, 20, 21, 22, 23])
    expect(fromView.audio).toMatchObject({ format: 'aiff', sizeBytes: 8 })
    const fromBuffer = await store.importBuffer(playlist.id, { fileName: 'b.MP3', data: Buffer.from([1, 2, 3]), title: 'B', artists: ['X', 'Y'] })
    expect(fromBuffer.audio).toMatchObject({ fileName: 'b.mp3', format: 'mp3', sizeBytes: 3 })
    expect(fromBuffer.artists).toEqual(['X', 'Y'])
    const floats = await store.importBuffer(playlist.id, { fileName: 'c.wav', data: new Float32Array([1, 2]), title: 'C', artists: [] })
    expect(floats.audio?.sizeBytes).toBe(8)
  })

  it('importBuffer reduces the file name to a safe leaf inside the record folder', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    const data = new Uint8Array([1, 2, 3]).buffer
    const record = await store.importBuffer(playlist.id, { fileName: '..\\..\\evil/../../CON:na?me.WAV', data, title: 'T', artists: [] })
    expect(record.audio?.fileName).toBe('CON_na_me.wav')
    expect(store.audioPathOf(record.id)).toBe(join(store.recordDirOf(record.id), 'CON_na_me.wav'))
    const reserved = await store.importBuffer(playlist.id, { fileName: 'nul.wav', data, title: 'T', artists: [] })
    expect(reserved.audio?.fileName).toBe('audio-nul.wav')
    // nothing was written outside the records folder
    expect(readdirSync(libraryDir).sort()).toEqual(['library.json', 'library.json.bak', 'records'])
    expect(readdirSync(root).sort()).toEqual(['library', 'source'])
  })

  it('importBuffer rejects bad arguments and leaves nothing behind', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    const remote = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'x', name: 'Remote' })
    const data = new Uint8Array([1, 2, 3]).buffer
    const good = { fileName: 'demo.wav', data, title: 'Demo', artists: ['A'] }

    await expect(store.importBuffer('nope', good)).rejects.toThrow(/Playlist not found/)
    await expect(store.importBuffer(remote.id, good)).rejects.toThrow(/local playlist/)
    await expect(store.importBuffer(playlist.id, null)).rejects.toThrow(/file must be an object/)
    await expect(store.importBuffer(playlist.id, { ...good, fileName: 'demo.exe' })).rejects.toThrow(/not a supported audio file/)
    await expect(store.importBuffer(playlist.id, { ...good, fileName: 'wav' })).rejects.toThrow(/not a supported audio file/)
    await expect(store.importBuffer(playlist.id, { ...good, fileName: 42 })).rejects.toThrow(/fileName must be a string/)
    await expect(store.importBuffer(playlist.id, { ...good, fileName: `${'x'.repeat(300)}.wav` })).rejects.toThrow(/at most 255/)
    await expect(store.importBuffer(playlist.id, { ...good, data: [1, 2, 3] })).rejects.toThrow(/ArrayBuffer or a typed array/)
    await expect(store.importBuffer(playlist.id, { ...good, data: 'RIFF' })).rejects.toThrow(/ArrayBuffer or a typed array/)
    await expect(store.importBuffer(playlist.id, { ...good, data: undefined })).rejects.toThrow(/ArrayBuffer or a typed array/)
    await expect(store.importBuffer(playlist.id, { ...good, data: new ArrayBuffer(0) })).rejects.toThrow(/empty/)
    await expect(store.importBuffer(playlist.id, { ...good, title: '   ' })).rejects.toThrow(/title must not be empty/)
    await expect(store.importBuffer(playlist.id, { ...good, title: undefined })).rejects.toThrow(/title must be a string/)
    await expect(store.importBuffer(playlist.id, { ...good, artists: 'A' })).rejects.toThrow(/artists must be an array/)
    await expect(store.importBuffer(playlist.id, { ...good, artists: ['A', 7] })).rejects.toThrow(/artists\[1\] must be a string/)

    expect(store.snapshot().records).toEqual([])
    expect(readdirSync(join(libraryDir, 'records'))).toEqual([])
  })

  it('importBuffer refuses more than 512 MB', async () => {
    expect(MAX_IMPORT_BUFFER_BYTES).toBe(512 * 1024 * 1024)
    const file = { fileName: 'demo.wav', title: 'Demo', artists: [] }
    // Never written to, so the operating system does not have to back it with real memory.
    const tooLarge = new ArrayBuffer(MAX_IMPORT_BUFFER_BYTES + 1)
    expect(() => sanitiseBufferImport({ ...file, data: tooLarge })).toThrow(/too large \(at most 512 MB\)/)
    expect(() => sanitiseBufferImport({ ...file, data: new Uint8Array(tooLarge, 1) })).not.toThrow()

    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    await expect(store.importBuffer(playlist.id, { ...file, data: tooLarge })).rejects.toThrow(/too large/)
    expect(readdirSync(join(libraryDir, 'records'))).toEqual([])
  })

  it('importBuffer removes the written file when the playlist disappears before the commit', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Demo')
    const data = new Uint8Array(1 << 16).buffer
    // Queued first, so the playlist is gone by the time the import commits.
    const deletion = store.deletePlaylist(playlist.id)
    const pending = store.importBuffer(playlist.id, { fileName: 'demo.wav', data, title: 'Demo', artists: [] })
    await deletion
    await expect(pending).rejects.toThrow(/Playlist not found/)
    expect(store.snapshot().records).toEqual([])
    expect(readdirSync(join(libraryDir, 'records'))).toEqual([])
  })

  it('importFiles validates everything before copying anything', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Crate')
    const good = audioFile('good.mp3')
    const notAudio = join(sourceDir, 'notes.txt')
    writeFileSync(notAudio, 'hello')

    await expect(store.importFiles(playlist.id, [good, notAudio])).rejects.toThrow(/not a supported audio file/)
    await expect(store.importFiles(playlist.id, [good, join(sourceDir, 'missing.mp3')])).rejects.toThrow(/not found/)
    await expect(store.importFiles(playlist.id, ['relative.mp3'])).rejects.toThrow(/absolute/)
    await expect(store.importFiles('nope', [good])).rejects.toThrow(/Playlist not found/)
    const remote = await store.upsertRemotePlaylist({ provider: 'youtube', remoteId: 'R', name: 'R' })
    await expect(store.importFiles(remote.id, [good])).rejects.toThrow(/local playlist/)

    expect(store.snapshot().records).toEqual([])
    expect(readdirSync(join(libraryDir, 'records'))).toEqual([])
  })

  it('attachAudio replaces audio and invalidates everything derived from it', async () => {
    const { store, record } = await storeWithRecord()
    await store.savePrep(record.id, validPrep())
    await store.saveAnalysis(record.id, analysisFor(record.id))
    await store.saveWaveform(record.id, {
      pointsPerSecond: 50,
      durationSec: 1,
      low: new Uint8Array(3),
      mid: new Uint8Array(3),
      high: new Uint8Array(3),
    })
    const before = store.getRecord(record.id)!
    expect(before.prep.confirmed).toBe(true)
    expect(before.analysisKey).toBe(`v${ANALYSIS_VERSION}:126:0.1`)
    expect(before.key).toEqual({ tonic: 9, mode: 'minor', camelot: '8A' })
    const oldPath = store.audioPathOf(record.id)!

    const replaced = await store.attachAudio(record.id, audioFile('better master.flac', 200))

    expect(replaced.audio).toMatchObject({ fileName: 'better master.flac', format: 'flac', sizeBytes: 200, origin: 'manual' })
    expect(replaced.analysisKey).toBeUndefined()
    expect(replaced.key).toBeUndefined()
    expect(replaced.prep.confirmed).toBe(false)
    // The human's markers survive; only the sign-off is withdrawn.
    expect(replaced.prep.markers).toHaveLength(3)
    expect(Date.parse(replaced.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt))
    expect(existsSync(oldPath)).toBe(false)
    expect(existsSync(store.audioPathOf(record.id)!)).toBe(true)
    expect(await store.getAnalysis(record.id)).toBeNull()
    expect(await store.getWaveform(record.id)).toBeNull()
    expect(readdirSync(store.recordDirOf(record.id))).toEqual(['better master.flac'])
  })

  it('attachAudio with the same file name does not clobber the file in place', async () => {
    const { store, record } = await storeWithRecord('song.mp3')
    const again = await store.attachAudio(record.id, audioFile('song.mp3', 999))
    expect(again.audio?.fileName).toBe('song (2).mp3')
    expect(again.audio?.sizeBytes).toBe(999)
    expect(readdirSync(store.recordDirOf(record.id))).toEqual(['song (2).mp3'])
  })

  it('attachAudio rejects bad input and leaves the record untouched', async () => {
    const { store, record } = await storeWithRecord()
    const text = join(sourceDir, 'a.txt')
    writeFileSync(text, 'x')
    await expect(store.attachAudio(record.id, text)).rejects.toThrow(/not a supported audio file/)
    await expect(store.attachAudio('nope', audioFile('b.mp3'))).rejects.toThrow(/Record not found/)
    await expect(store.attachAudio(record.id, store.audioPathOf(record.id)!)).rejects.toThrow(/already inside the library/)
    expect(store.getRecord(record.id)).toEqual(record)
    expect(readdirSync(store.recordDirOf(record.id))).toEqual([record.audio!.fileName])
  })

  it('attachDownloadedAudio moves the file in and records its origin', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'P', name: 'P' })
    await store.mergePlaylistTracks(playlist.id, [track('t1', 'Wanted', ['Someone'])])
    const wanted = store.snapshot().records[0]
    expect(wanted.audio).toBeUndefined()
    const download = audioFile('1234-download.tmp.wav', 300)

    const acquired = await store.attachDownloadedAudio(wanted.id, download, {
      origin: 'beatport',
      beatportUrl: 'https://www.beatport.com/track/wanted/1',
      fileName: 'Someone - Wanted (Original Mix).wav',
    })

    expect(acquired.audio).toMatchObject({
      fileName: 'Someone - Wanted (Original Mix).wav',
      format: 'wav',
      sizeBytes: 300,
      origin: 'beatport',
      beatportUrl: 'https://www.beatport.com/track/wanted/1',
    })
    expect(existsSync(download)).toBe(false)
    expect(existsSync(store.audioPathOf(wanted.id)!)).toBe(true)
  })

  it('attachDownloadedAudio leaves the download in place when it fails', async () => {
    const store = await LibraryStore.open(libraryDir)
    const download = audioFile('download.wav')
    await expect(store.attachDownloadedAudio('nope', download, { origin: 'beatport' })).rejects.toThrow(/Record not found/)
    const bad = join(sourceDir, 'download.exe')
    writeFileSync(bad, 'MZ')
    const { record } = await storeWithRecord()
    await expect(store.attachDownloadedAudio(record.id, bad, { origin: 'beatport' })).rejects.toThrow(/not a supported/)
    expect(existsSync(download)).toBe(true)
    expect(existsSync(bad)).toBe(true)
  })

  it('detachAudio removes audio, analysis and waveform and unconfirms the record', async () => {
    const { store, record } = await storeWithRecord()
    await store.savePrep(record.id, validPrep())
    await store.saveAnalysis(record.id, analysisFor(record.id))
    const audioPath = store.audioPathOf(record.id)!

    await store.detachAudio(record.id)

    const after = store.getRecord(record.id)!
    expect(after.audio).toBeUndefined()
    expect(after.analysisKey).toBeUndefined()
    expect(after.key).toBeUndefined()
    expect(after.prep.confirmed).toBe(false)
    expect(after.prep.markers).toHaveLength(3)
    expect(existsSync(audioPath)).toBe(false)
    expect(store.audioPathOf(record.id)).toBeNull()
    expect(await store.getAnalysis(record.id)).toBeNull()
    expect(readdirSync(store.recordDirOf(record.id))).toEqual([])
  })

  it('deleteRecord removes the folder and every playlist membership', async () => {
    const { store, playlist, record } = await storeWithRecord()
    const dir = store.recordDirOf(record.id)
    expect(existsSync(dir)).toBe(true)
    await store.deleteRecord(record.id)
    expect(store.hasRecord(record.id)).toBe(false)
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual([])
    expect(existsSync(dir)).toBe(false)
    await expect(store.deleteRecord(record.id)).rejects.toThrow(/Record not found/)
  })

  it('audioPathOf never resolves outside the record folder', async () => {
    const { store, record } = await storeWithRecord()
    const file = readLibraryJson() as { records: { audio: { fileName: string } }[] }
    file.records[0].audio.fileName = '../../../secret.mp3'
    writeFileSync(join(libraryDir, 'library.json'), JSON.stringify(file))
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.audioPathOf(record.id)).toBeNull()
    expect(store.audioPathOf('unknown')).toBeNull()
    expect(() => store.recordDirOf('../escape')).toThrow(/not a valid id/)
  })
})

describe('LibraryStore: record metadata', () => {
  it('updateRecord patches title, artists and album and bumps updatedAt', async () => {
    const { store, record } = await storeWithRecord()
    const updated = await store.updateRecord(record.id, { title: ' New Title ', artists: [' A ', '', 'B'], album: 'LP' })
    expect(updated).toMatchObject({ title: 'New Title', artists: ['A', 'B'], album: 'LP' })
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(record.updatedAt))
    const cleared = await store.updateRecord(record.id, { album: '' })
    expect(cleared.album).toBeUndefined()
    expect(cleared.title).toBe('New Title')
    expect(Date.parse(cleared.updatedAt)).toBeGreaterThan(Date.parse(updated.updatedAt))
    await expect(store.updateRecord(record.id, { title: '' })).rejects.toThrow(/must not be empty/)
    await expect(store.updateRecord(record.id, { artists: 'A' as unknown as string[] })).rejects.toThrow(/array/)
    await expect(store.updateRecord('nope', { title: 'x' })).rejects.toThrow(/Record not found/)
  })

  it('savePrep stores a cleaned, beat-ordered preparation', async () => {
    const { store, record } = await storeWithRecord()
    const dirty = { ...validPrep(), extra: 'ignored', markers: validPrep().markers.map((m) => ({ ...m, junk: 1 })) }
    const saved = await store.savePrep(record.id, dirty as unknown as Preparation)
    expect(saved.prep).toEqual({
      grid: { bpm: 126, firstBeatSec: 0.12 },
      meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
      markers: [
        { id: 'm1', beat: 16, kind: 'break', label: 'intro break' },
        { id: 'm2', beat: 32, kind: 'drop' },
        { id: 'm3', beat: 96, kind: 'break' },
      ],
      primeDropMarkerId: 'm2',
      confirmed: true,
      notes: 'banger',
    })
  })

  it('savePrep rejects malformed preparations', async () => {
    const { store, record } = await storeWithRecord()
    const base = validPrep()
    const cases: [unknown, RegExp][] = [
      [null, /prep must be an object/],
      [{ ...base, grid: { bpm: Number.NaN, firstBeatSec: 0 } }, /bpm must be a finite number/],
      [{ ...base, grid: { bpm: 126, firstBeatSec: Number.POSITIVE_INFINITY } }, /firstBeatSec must be a finite number/],
      [{ ...base, grid: { bpm: 0, firstBeatSec: 0 } }, /bpm must be at least/],
      [{ ...base, meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 4 } }, /downbeatOffset must be at most 3/],
      [{ ...base, meter: { beatsPerBar: 3.5, beatUnit: 4, downbeatOffset: 0 } }, /beatsPerBar must be an integer/],
      [{ ...base, markers: [{ id: 'a', beat: 1.5, kind: 'drop' }] }, /beat must be an integer/],
      [{ ...base, markers: [{ id: 'a', beat: -1, kind: 'drop' }] }, /beat must be at least 0/],
      [{ ...base, markers: [{ id: 'a', beat: 1, kind: 'chorus' }] }, /kind must be one of/],
      [{ ...base, markers: [{ id: 'a', beat: 1, kind: 'drop' }, { id: 'a', beat: 2, kind: 'break' }] }, /more than once/],
      [{ ...base, markers: 'none' }, /markers must be an array/],
      [{ ...base, confirmed: 'yes' }, /confirmed must be a boolean/],
    ]
    for (const [prep, message] of cases) {
      await expect(store.savePrep(record.id, prep as Preparation)).rejects.toThrow(message)
    }
    expect(store.getRecord(record.id)?.prep).toEqual({ markers: [], confirmed: false })
  })

  it('savePrep clears a dangling prime drop and refuses to confirm an unplayable record', async () => {
    const { store, record } = await storeWithRecord()
    const dangling = await store.savePrep(record.id, { ...validPrep(), primeDropMarkerId: 'gone' })
    expect(dangling.prep.primeDropMarkerId).toBeUndefined()
    expect(dangling.prep.confirmed).toBe(false)

    const noGrid = await store.savePrep(record.id, { ...validPrep(), grid: undefined })
    expect(noGrid.prep.confirmed).toBe(false)

    await store.detachAudio(record.id)
    const noAudio = await store.savePrep(record.id, validPrep())
    expect(noAudio.prep.primeDropMarkerId).toBe('m2')
    expect(noAudio.prep.confirmed).toBe(false)
  })

  it('changing the grid keeps the cached analysis and its now-stale key', async () => {
    const { store, record } = await storeWithRecord()
    await store.savePrep(record.id, validPrep())
    await store.saveAnalysis(record.id, analysisFor(record.id, 'grid-A'))
    const moved = await store.savePrep(record.id, { ...validPrep(), grid: { bpm: 128, firstBeatSec: 0.2 } })
    expect(moved.analysisKey).toBe(`v${ANALYSIS_VERSION}:grid-A`)
    expect((await store.getAnalysis(record.id))?.gridKey).toBe('grid-A')
  })

  it('setAudioInfo stores decode facts and needs audio', async () => {
    const { store, record } = await storeWithRecord()
    const updated = await store.setAudioInfo(record.id, { durationSec: 301.5, sampleRate: 44100, channels: 2 })
    expect(updated.audio).toMatchObject({ durationSec: 301.5, sampleRate: 44100, channels: 2, fileName: record.audio!.fileName })
    await expect(store.setAudioInfo(record.id, { durationSec: Number.NaN })).rejects.toThrow(/finite/)
    await expect(store.setAudioInfo(record.id, { channels: 1.5 })).rejects.toThrow(/integer/)
    await store.detachAudio(record.id)
    await expect(store.setAudioInfo(record.id, { durationSec: 1 })).rejects.toThrow(/no audio/)
  })
})

describe('LibraryStore: what the Library shows of an analysis', () => {
  it('saveAnalysis copies the detected tempo onto the record', async () => {
    const { store, record } = await storeWithRecord()
    const saved = await store.saveAnalysis(record.id, analysisFor(record.id))
    expect(saved.detectedBpm).toBe(126)
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getRecord(record.id)?.detectedBpm).toBe(126)
  })

  it('fills in the detected tempo of a record analysed by v0.1.0', async () => {
    const { store, record } = await storeWithRecord()
    await store.saveAnalysis(record.id, analysisFor(record.id))
    await store.flush()
    const file = readLibraryJson() as { records: { detectedBpm?: number }[] }
    delete file.records[0].detectedBpm
    writeFileSync(join(libraryDir, 'library.json'), JSON.stringify({ ...file }))
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getRecord(record.id)?.detectedBpm).toBe(126)
  })

  it('remembers a failed analysis until the audio is analysed or replaced', async () => {
    const { store, record } = await storeWithRecord()
    const importedAt = record.audio!.importedAt
    const failed = await store.setAnalysisFailure(record.id, '  Unable to decode audio data.  ', importedAt)
    expect(failed.analysisError).toEqual({ message: 'Unable to decode audio data.', audioImportedAt: importedAt })
    expect((await LibraryStore.open(libraryDir)).getRecord(record.id)?.analysisError?.message).toBe('Unable to decode audio data.')

    // Forgotten on request (the "try again" action)…
    expect((await store.setAnalysisFailure(record.id, null)).analysisError).toBeUndefined()
    // …by a successful analysis…
    await store.setAnalysisFailure(record.id, 'again', importedAt)
    expect((await store.saveAnalysis(record.id, analysisFor(record.id))).analysisError).toBeUndefined()
    // …and by new audio.
    await store.setAnalysisFailure(record.id, 'once more', importedAt)
    const replaced = await store.attachAudio(record.id, audioFile('replacement.mp3', 80))
    expect(replaced.analysisError).toBeUndefined()
    expect(replaced.detectedBpm).toBeUndefined()
  })

  it('refuses a failure reported for audio the record no longer has, and for a record without audio', async () => {
    const { store, record } = await storeWithRecord()
    await expect(store.setAnalysisFailure(record.id, 'late', '2000-01-01T00:00:00.000Z')).rejects.toThrow(/replaced in the meantime/)
    await store.detachAudio(record.id)
    await expect(store.setAnalysisFailure(record.id, 'no audio')).rejects.toThrow(/no audio/)
    await expect(store.setAnalysisFailure('nope', 'x')).rejects.toThrow(/Record not found/)
  })

  it('drops malformed optional fields of a hand-edited library instead of failing to open it', async () => {
    const { store, record } = await storeWithRecord()
    await store.flush()
    const file = readLibraryJson() as { records: Record<string, unknown>[] }
    Object.assign(file.records[0], { detectedBpm: 'fast', tagHints: { bpm: -3, key: 7 }, artworkFile: '../../secret.png', analysisError: 'yes' })
    ;(file.records[0].audio as Record<string, unknown>).contentKey = 12
    writeFileSync(join(libraryDir, 'library.json'), JSON.stringify(file))
    const reopened = (await LibraryStore.open(libraryDir)).getRecord(record.id)
    expect(reopened).toBeDefined()
    expect(reopened?.detectedBpm).toBeUndefined()
    expect(reopened?.tagHints).toBeUndefined()
    expect(reopened?.artworkFile).toBeUndefined()
    expect(reopened?.analysisError).toBeUndefined()
    expect(reopened?.audio?.contentKey).toBeUndefined()
  })
})

describe('LibraryStore: analysis and waveform', () => {
  it('saveAnalysis round-trips and sets analysisKey', async () => {
    const { store, record } = await storeWithRecord()
    expect(await store.getAnalysis(record.id)).toBeNull()
    const analysis = analysisFor(record.id, '126.000:0.120')
    const updated = await store.saveAnalysis(record.id, analysis)
    expect(updated.analysisKey).toBe(`v${ANALYSIS_VERSION}:126.000:0.120`)
    expect(await store.getAnalysis(record.id)).toEqual(analysis)
    expect(existsSync(join(store.recordDirOf(record.id), 'analysis.json'))).toBe(true)
  })

  it('saveAnalysis copies the musical key onto the record, without the bulky parts, and it survives a reopen', async () => {
    const { store, record } = await storeWithRecord()
    expect(record.key).toBeUndefined()
    const analysis = analysisFor(record.id)
    analysis.key = { tonic: 2, mode: 'major', camelot: '10B', confidence: 0.6, chroma: new Array<number>(12).fill(1 / 12) }
    const updated = await store.saveAnalysis(record.id, analysis)
    expect(updated.key).toEqual({ tonic: 2, mode: 'major', camelot: '10B' })
    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.getRecord(record.id)?.key).toEqual({ tonic: 2, mode: 'major', camelot: '10B' })
    // a later analysis replaces it
    const again = await store.saveAnalysis(record.id, analysisFor(record.id))
    expect(again.key).toEqual({ tonic: 9, mode: 'minor', camelot: '8A' })
  })

  it('keeps the measured LUFS of an analysis and rejects a non-finite one', async () => {
    const { store, record } = await storeWithRecord()
    const analysis = analysisFor(record.id)
    analysis.loudness = { ...analysis.loudness, lufs: -9.37 }
    await store.saveAnalysis(record.id, analysis)
    expect((await store.getAnalysis(record.id))?.loudness).toEqual({ rmsDb: -12, peakDb: -1, gainDb: 2, lufs: -9.37 })
    analysis.loudness = { ...analysis.loudness, lufs: Number.NEGATIVE_INFINITY }
    await expect(store.saveAnalysis(record.id, analysis)).rejects.toThrow(/lufs/)
    // an analysis without the figure stays without it
    await store.saveAnalysis(record.id, analysisFor(record.id))
    expect((await store.getAnalysis(record.id))?.loudness).toEqual({ rmsDb: -12, peakDb: -1, gainDb: 2 })
  })

  it("a record saved with a matching analysis is 'prepared' according to core, and stops being so when the grid moves", async () => {
    const { store, record } = await storeWithRecord()
    const prep = validPrep()
    const withAudio = await store.savePrep(record.id, prep)
    expect(recordStatus(withAudio)).toBe('acquired')

    const analysis = { ...analysisFor(record.id, gridKey(prep.grid!)), beatCount: 200 }
    const saved = await store.saveAnalysis(record.id, analysis)
    expect(saved.analysisKey).toBe(analysisKeyFor(prep.grid!))
    expect(recordStatus(saved)).toBe('prepared')
    // what the renderer receives in the snapshot agrees, and so does the full playability check against the stored analysis
    const listed = store.snapshot().records.find((r) => r.id === record.id)!
    expect(recordStatus(listed)).toBe('prepared')
    const stored = await store.getAnalysis(record.id)
    const playability = playabilityOf(listed, { ...stored!, beatEnergy: { low: [], mid: [], high: [] }, lowPattern: [] })
    expect(playability.playable ? '' : playability.reason).not.toMatch(/stale/)

    // an analysis built for another grid does not make the record prepared
    const stale = await store.saveAnalysis(record.id, analysisFor(record.id, gridKey({ bpm: 120, firstBeatSec: 0 })))
    expect(recordStatus(stale)).toBe('acquired')
    await store.saveAnalysis(record.id, analysis)

    // nudging the grid makes the cached analysis stale
    const moved = await store.savePrep(record.id, { ...prep, grid: { bpm: 126, firstBeatSec: 0.13 } })
    expect(moved.analysisKey).toBe(analysisKeyFor(prep.grid!))
    expect(recordStatus(moved)).toBe('acquired')

    // an analysis from an older algorithm version never counts, even for the right grid
    await store.savePrep(record.id, prep)
    const old = await store.saveAnalysis(record.id, { ...analysis, version: ANALYSIS_VERSION - 1 })
    expect(recordStatus(old)).toBe('acquired')

    await store.detachAudio(record.id)
    expect(recordStatus(store.getRecord(record.id)!)).toBe('wanted')
  })

  it('saveAnalysis rejects analysis for another record, malformed analysis, and records without audio', async () => {
    const { store, record } = await storeWithRecord()
    await expect(store.saveAnalysis(record.id, analysisFor('someone-else'))).rejects.toThrow(/does not match/)
    await expect(store.saveAnalysis(record.id, { ...analysisFor(record.id), lowPattern: [1, 'x'] })).rejects.toThrow(/lowPattern/)
    await expect(store.saveAnalysis('nope', analysisFor('nope'))).rejects.toThrow(/Record not found/)
    await store.detachAudio(record.id)
    await expect(store.saveAnalysis(record.id, analysisFor(record.id))).rejects.toThrow(/no audio/)
    expect(store.getRecord(record.id)?.analysisKey).toBeUndefined()
  })

  it('a corrupt analysis.json reads as "no analysis"', async () => {
    const { store, record } = await storeWithRecord()
    await store.saveAnalysis(record.id, analysisFor(record.id))
    writeFileSync(join(store.recordDirOf(record.id), 'analysis.json'), '{"version":1,')
    expect(await store.getAnalysis(record.id)).toBeNull()
  })

  it('waveform round-trips through the compact binary file', async () => {
    const { store, record } = await storeWithRecord()
    expect(await store.getWaveform(record.id)).toBeNull()
    const length = 5000
    const waveform: WaveformData = {
      pointsPerSecond: 86.1328125,
      durationSec: length / 86.1328125,
      low: Uint8Array.from({ length }, (_, i) => i % 256),
      mid: Uint8Array.from({ length }, (_, i) => (i * 7) % 256),
      high: Uint8Array.from({ length }, (_, i) => 255 - (i % 256)),
    }
    await store.saveWaveform(record.id, waveform)

    const loaded = await store.getWaveform(record.id)
    expect(loaded).toEqual(waveform)
    expect(loaded?.low).toBeInstanceOf(Uint8Array)
    // One byte per column per band plus a small header, nowhere near JSON size.
    const size = readFileSync(join(store.recordDirOf(record.id), 'waveform.bin')).length
    expect(size).toBeGreaterThan(length * 3)
    expect(size).toBeLessThan(length * 3 + 200)
  })

  it('saveWaveform validates its input; a truncated file reads as null', async () => {
    const { store, record } = await storeWithRecord()
    const band = new Uint8Array(10)
    const good = { pointsPerSecond: 50, durationSec: 0.2, low: band, mid: band, high: band }
    await expect(store.saveWaveform(record.id, { ...good, mid: new Uint8Array(9) })).rejects.toThrow(/same length/)
    await expect(store.saveWaveform(record.id, { ...good, low: 'abc' })).rejects.toThrow(/Uint8Array/)
    await expect(store.saveWaveform(record.id, { ...good, pointsPerSecond: 0 })).rejects.toThrow(/pointsPerSecond/)
    await expect(store.saveWaveform('nope', good)).rejects.toThrow(/Record not found/)
    await store.saveWaveform(record.id, good)
    const path = join(store.recordDirOf(record.id), 'waveform.bin')
    writeFileSync(path, readFileSync(path).subarray(0, 20))
    expect(await store.getWaveform(record.id)).toBeNull()
  })
})

describe('LibraryStore: results computed from audio that has since been replaced', () => {
  const band = new Uint8Array(10)
  const waveform = { pointsPerSecond: 50, durationSec: 0.2, low: band, mid: band, high: band }

  it('refuses the analysis, waveform and audio facts of the old file, and takes those of the current one', async () => {
    const { store, record } = await storeWithRecord('Artist - Song.mp3')
    // An analysis of the first file is under way when the human attaches another file to the record.
    const analysedAudio = record.audio!.importedAt
    await new Promise((resolve) => setTimeout(resolve, 5))
    const replaced = await store.attachAudio(record.id, audioFile('Artist - Song (the right file).wav', 128))
    expect(replaced.audio!.importedAt).not.toBe(analysedAudio)

    await expect(store.setAudioInfo(record.id, { durationSec: 300, sampleRate: 44100, channels: 2 }, analysedAudio)).rejects.toThrow(/replaced in the meantime/)
    await expect(store.saveWaveform(record.id, waveform, analysedAudio)).rejects.toThrow(/replaced in the meantime/)
    await expect(store.saveAnalysis(record.id, analysisFor(record.id), analysedAudio)).rejects.toThrow(/replaced in the meantime/)

    // Nothing of the old file stuck: the record still asks to be analysed, and no cache file was written.
    const after = store.getRecord(record.id)!
    expect(after.analysisKey).toBeUndefined()
    expect(after.key).toBeUndefined()
    expect(after.audio).toEqual(replaced.audio)
    expect(await store.getAnalysis(record.id)).toBeNull()
    expect(await store.getWaveform(record.id)).toBeNull()

    const current = replaced.audio!.importedAt
    await store.setAudioInfo(record.id, { durationSec: 4, sampleRate: 44100, channels: 2 }, current)
    await store.saveWaveform(record.id, waveform, current)
    const saved = await store.saveAnalysis(record.id, analysisFor(record.id), current)
    expect(saved.analysisKey).toBe(`v${ANALYSIS_VERSION}:126:0.1`)
    expect(saved.audio?.durationSec).toBe(4)
    expect(await store.getWaveform(record.id)).not.toBeNull()
  })

  it('whichever way a replace and a late save interleave, the old analysis never stays on the new audio', async () => {
    for (const saveFirst of [true, false]) {
      const { store, record } = await storeWithRecord(`Artist - Song ${saveFirst}.mp3`)
      const analysedAudio = record.audio!.importedAt
      await new Promise((resolve) => setTimeout(resolve, 5))
      const attach = store.attachAudio(record.id, audioFile(`Other ${saveFirst}.wav`))
      // The attach stages its file before it queues; a save called now runs first, one called later runs second.
      if (!saveFirst) await attach
      const save = store.saveAnalysis(record.id, analysisFor(record.id), analysedAudio).then(
        () => 'saved',
        () => 'refused',
      )
      await attach
      expect(await save).toBe(saveFirst ? 'saved' : 'refused')
      expect(store.getRecord(record.id)?.analysisKey).toBeUndefined()
      expect(await store.getAnalysis(record.id)).toBeNull()
    }
  })

  it('rejects a malformed audio identity', async () => {
    const { store, record } = await storeWithRecord()
    await expect(store.saveAnalysis(record.id, analysisFor(record.id), 42)).rejects.toThrow(/audioImportedAt/)
    await expect(store.saveWaveform(record.id, waveform, { importedAt: 'x' })).rejects.toThrow(/audioImportedAt/)
  })
})

describe('LibraryStore: synced playlists (README 7a/7b)', () => {
  it('upsertRemotePlaylist creates once and then updates', async () => {
    const store = await LibraryStore.open(libraryDir)
    const created = await store.upsertRemotePlaylist({
      provider: 'spotify',
      remoteId: 'abc',
      name: 'Warmup',
      owner: 'nick',
      imageUrl: 'https://img/1',
      url: 'https://open.spotify.com/playlist/abc',
    })
    expect(created).toMatchObject({ provider: 'spotify', remoteId: 'abc', name: 'Warmup', owner: 'nick', syncEnabled: false })
    const updated = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'abc', name: 'Warm-up' })
    expect(updated.id).toBe(created.id)
    expect(updated.name).toBe('Warm-up')
    expect(updated.owner).toBeUndefined()
    // Same remote id on another provider is a different playlist.
    const other = await store.upsertRemotePlaylist({ provider: 'youtube', remoteId: 'abc', name: 'Videos' })
    expect(other.id).not.toBe(created.id)
    expect(store.snapshot().playlists).toHaveLength(2)
    expect(store.findRemotePlaylist('spotify', 'abc')?.id).toBe(created.id)
    await expect(
      store.upsertRemotePlaylist({ provider: 'local' as unknown as 'spotify', remoteId: 'x', name: 'x' }),
    ).rejects.toThrow(/provider/)
  })

  it('setPlaylistSync and markPlaylistSynced track sync state', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'abc', name: 'Warmup' })
    expect((await store.setPlaylistSync(playlist.id, true)).syncEnabled).toBe(true)

    const failed = await store.markPlaylistSynced(playlist.id, 'rate limited')
    expect(failed.lastSyncError).toBe('rate limited')
    expect(failed.lastSyncedAt).toBeUndefined()

    const ok = await store.markPlaylistSynced(playlist.id)
    expect(ok.lastSyncError).toBeUndefined()
    expect(Number.isNaN(Date.parse(ok.lastSyncedAt!))).toBe(false)

    const failedAgain = await store.markPlaylistSynced(playlist.id, 'offline')
    expect(failedAgain.lastSyncedAt).toBe(ok.lastSyncedAt)
    expect(failedAgain.lastSyncError).toBe('offline')

    expect((await store.setPlaylistSync(playlist.id, false)).syncEnabled).toBe(false)
    const local = await store.createLocalPlaylist('Local')
    await expect(store.setPlaylistSync(local.id, true)).rejects.toThrow(/Local playlists/)
  })

  it('a track first seen creates a wanted record linked to the playlist', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'abc', name: 'Warmup' })
    const result = await store.mergePlaylistTracks(playlist.id, [
      track('t1', 'Strings of Life', ['Rhythim Is Rhythim'], {
        album: 'Strings',
        durationMs: 431000,
        isrc: 'GBAAA8700001',
        artworkUrl: 'https://img/s',
        url: 'https://open.spotify.com/track/t1',
      }),
      track('t2', 'Energy Flash', ['Joey Beltram']),
    ])
    expect(result).toEqual({ newRecords: 2, linkedRecords: 0, unlinkedRecords: 0, removedRecords: 0 })
    const { records, playlists } = store.snapshot()
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      title: 'Strings of Life',
      artists: ['Rhythim Is Rhythim'],
      album: 'Strings',
      providerDurationMs: 431000,
      isrc: 'GBAAA8700001',
      artworkUrl: 'https://img/s',
      sources: [{ provider: 'spotify', trackId: 't1', playlistIds: [playlist.id], url: 'https://open.spotify.com/track/t1' }],
      prep: { markers: [], confirmed: false },
    })
    expect(records[0].audio).toBeUndefined()
    expect(records[0].id).not.toBe(records[1].id)
    expect(playlists[0].recordIds).toEqual([records[0].id, records[1].id])
  })

  it('re-merging the same listing is idempotent', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'abc', name: 'Warmup' })
    const tracks = [track('t1', 'One', ['A']), track('t2', 'Two', ['B'])]
    await store.mergePlaylistTracks(playlist.id, tracks)
    const before = store.snapshot()
    const again = await store.mergePlaylistTracks(playlist.id, tracks)
    expect(again).toEqual({ newRecords: 0, linkedRecords: 0, unlinkedRecords: 0, removedRecords: 0 })
    expect(store.snapshot()).toEqual(before)
  })

  it('links instead of duplicating: same provider track, same ISRC, same artist + title', async () => {
    const store = await LibraryStore.open(libraryDir)
    const spotify = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    const spotify2 = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S2', name: 'S2' })
    const youtube = await store.upsertRemotePlaylist({ provider: 'youtube', remoteId: 'Y', name: 'Y' })
    await store.mergePlaylistTracks(spotify.id, [
      track('t1', 'Déjà Vu', ['Beyoncé', 'JAY-Z'], { isrc: 'USSM10603618' }),
      track('t2', 'Windowlicker', ['Aphex Twin'], { isrc: 'GBBPW9900001' }),
      track('t3', 'Intro', ['The xx']),
    ])
    const [dejaVu, windowlicker, intro] = store.snapshot().records

    // Same provider + trackId, even though the title was edited remotely.
    const sameTrack = await store.mergePlaylistTracks(spotify2.id, [track('t1', 'Deja Vu (Remastered)', ['Beyoncé'])])
    expect(sameTrack).toMatchObject({ newRecords: 0, linkedRecords: 1 })

    const viaYoutube = await store.mergePlaylistTracks(youtube.id, [
      // Same ISRC, formatted differently, different title.
      { provider: 'youtube', trackId: 'yt-w', title: 'Aphex Twin - Windowlicker (Official Video)', artists: ['Warp'], isrc: 'gb-bpw-99-00001' },
      // Same artist + title modulo case, accents and punctuation; one artist in common is enough.
      { provider: 'youtube', trackId: 'yt-d', title: 'deja vu', artists: ['BEYONCE'] },
      // Same title, different artist: a different song.
      { provider: 'youtube', trackId: 'yt-i', title: 'Intro', artists: ['M83'] },
    ])
    expect(viaYoutube).toEqual({ newRecords: 1, linkedRecords: 2, unlinkedRecords: 0, removedRecords: 0 })

    const { records } = store.snapshot()
    expect(records).toHaveLength(4)
    const deja = store.getRecord(dejaVu.id)!
    // The record keeps its original title and gains sources.
    expect(deja.title).toBe('Déjà Vu')
    expect(deja.sources).toEqual([
      { provider: 'spotify', trackId: 't1', playlistIds: [spotify.id, spotify2.id] },
      { provider: 'youtube', trackId: 'yt-d', playlistIds: [youtube.id] },
    ])
    expect(store.getRecord(windowlicker.id)?.sources.map((s) => s.trackId)).toEqual(['t2', 'yt-w'])
    expect(store.getRecord(intro.id)?.sources).toHaveLength(1)
    const m83 = records.find((r) => r.artists[0] === 'M83')!
    expect(store.getPlaylist(youtube.id)?.recordIds).toEqual([windowlicker.id, dejaVu.id, m83.id])
  })

  it('links a synced track to a record imported by hand, keeping its audio', async () => {
    const { store, record } = await storeWithRecord('Daft Punk - Around the World.mp3')
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    const result = await store.mergePlaylistTracks(playlist.id, [
      track('t9', 'Around The World', ['Daft Punk'], { album: 'Homework', isrc: 'GBDUW0000059' }),
    ])
    expect(result).toMatchObject({ newRecords: 0, linkedRecords: 1 })
    const linked = store.getRecord(record.id)!
    expect(linked.audio?.fileName).toBe(record.audio!.fileName)
    expect(linked.sources.map((s) => s.provider)).toEqual(['local', 'spotify'])
    // Missing metadata is filled in from the provider.
    expect(linked).toMatchObject({ album: 'Homework', isrc: 'GBDUW0000059' })
    expect(store.snapshot().records).toHaveLength(1)
  })

  it('mirrors remote order, collapses duplicates, and handles removals', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    const other = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'O', name: 'O' })
    await store.mergePlaylistTracks(playlist.id, [
      track('a', 'Alpha', ['A']),
      track('b', 'Beta', ['B']),
      track('c', 'Gamma', ['C']),
      track('d', 'Delta', ['D']),
    ])
    await store.mergePlaylistTracks(other.id, [track('c', 'Gamma', ['C'])])
    const [alpha, beta, gamma, delta] = store.snapshot().records
    await store.attachAudio(beta.id, audioFile('beta.mp3'))

    // Remote now: Delta first, Alpha twice; Beta (has audio) and Gamma (in another playlist) are gone.
    const first = await store.mergePlaylistTracks(playlist.id, [
      track('d', 'Delta', ['D']),
      track('a', 'Alpha', ['A']),
      track('a', 'Alpha', ['A']),
    ])
    expect(first).toEqual({ newRecords: 0, linkedRecords: 0, unlinkedRecords: 2, removedRecords: 0 })
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual([delta.id, alpha.id])
    // Never deleted when it has audio; only unlinked.
    const keptBeta = store.getRecord(beta.id)!
    expect(keptBeta.audio).toBeDefined()
    expect(keptBeta.sources[0].playlistIds).toEqual([])
    expect(store.getRecord(gamma.id)?.sources[0].playlistIds).toEqual([other.id])

    // Alpha leaves too: no audio, no other playlist, so the record goes.
    const second = await store.mergePlaylistTracks(playlist.id, [track('d', 'Delta', ['D'])])
    expect(second).toEqual({ newRecords: 0, linkedRecords: 0, unlinkedRecords: 0, removedRecords: 1 })
    expect(store.hasRecord(alpha.id)).toBe(false)
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual([delta.id])

    // Beta comes back: re-linked to the surviving record, audio intact.
    const third = await store.mergePlaylistTracks(playlist.id, [track('b', 'Beta', ['B']), track('d', 'Delta', ['D'])])
    expect(third).toEqual({ newRecords: 0, linkedRecords: 1, unlinkedRecords: 0, removedRecords: 0 })
    expect(store.getPlaylist(playlist.id)?.recordIds).toEqual([beta.id, delta.id])
    expect(store.getRecord(beta.id)?.sources[0].playlistIds).toEqual([playlist.id])
  })

  it('rejects merges into local or mismatched playlists and malformed tracks, changing nothing', async () => {
    const store = await LibraryStore.open(libraryDir)
    const local = await store.createLocalPlaylist('Local')
    const spotify = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    await expect(store.mergePlaylistTracks(local.id, [track('a', 'A', ['A'])])).rejects.toThrow(/synced playlist/)
    await expect(
      store.mergePlaylistTracks(spotify.id, [track('a', 'A', ['A']), { ...track('b', 'B', ['B']), provider: 'youtube' }]),
    ).rejects.toThrow(/youtube track cannot be merged into a spotify playlist/)
    await expect(
      store.mergePlaylistTracks(spotify.id, [{ provider: 'spotify', title: 'no id', artists: [] } as unknown as RemoteTrack]),
    ).rejects.toThrow(/trackId/)
    await expect(store.mergePlaylistTracks('nope', [])).rejects.toThrow(/Playlist not found/)
    expect(store.snapshot().records).toEqual([])
    expect(store.getPlaylist(spotify.id)?.recordIds).toEqual([])
  })
})

describe('LibraryStore: durability', () => {
  it('keeps the previous version as library.json.bak and leaves no temp files', async () => {
    const store = await LibraryStore.open(libraryDir)
    await store.createLocalPlaylist('One')
    await store.createLocalPlaylist('Two')
    const bak = JSON.parse(readFileSync(join(libraryDir, 'library.json.bak'), 'utf8')) as { playlists: unknown[] }
    expect(bak.playlists).toHaveLength(1)
    expect(readLibraryJson().playlists).toHaveLength(2)
    expect(readdirSync(libraryDir).sort()).toEqual(['library.json', 'library.json.bak', 'records'])
  })

  it('a storm of concurrent mutations is serialised and leaves a valid file', async () => {
    const store = await LibraryStore.open(libraryDir)
    const playlist = await store.createLocalPlaylist('Crate')
    const remote = await store.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'S', name: 'S' })
    const files = Array.from({ length: 6 }, (_, i) => audioFile(`Artist ${i} - Song ${i}.mp3`))
    let events = 0
    store.on('changed', () => events++)

    const jobs: Promise<unknown>[] = []
    for (let i = 0; i < 40; i++) jobs.push(store.createLocalPlaylist(`P${i}`))
    for (const file of files) jobs.push(store.importFiles(playlist.id, [file]))
    for (let i = 0; i < 10; i++) {
      jobs.push(store.mergePlaylistTracks(remote.id, Array.from({ length: i + 1 }, (_, n) => track(`t${n}`, `Title ${n}`, ['X']))))
    }
    for (let i = 0; i < 20; i++) jobs.push(store.renamePlaylist(playlist.id, `Crate ${i}`))
    // Failing mutations in the middle must not wedge the queue or leak partial state.
    for (let i = 0; i < 5; i++) jobs.push(store.renamePlaylist('missing', 'x').catch((e: Error) => e))
    const settled = await Promise.all(jobs)
    await store.flush()

    expect(settled.filter((value) => value instanceof Error)).toHaveLength(5)
    expect(events).toBe(40 + 6 + 10 + 20)
    const snapshot = store.snapshot()
    expect(snapshot.playlists).toHaveLength(42)
    expect(snapshot.records).toHaveLength(6 + 10)
    expect(store.getPlaylist(playlist.id)?.name).toBe('Crate 19')
    expect(store.getPlaylist(playlist.id)?.recordIds).toHaveLength(6)
    expect(store.getPlaylist(remote.id)?.recordIds).toHaveLength(10)
    expect(new Set(snapshot.records.map((r) => r.id)).size).toBe(16)

    // What is on disk is complete, parseable, and identical to memory.
    const onDisk = readLibraryJson()
    expect(onDisk.records).toEqual(snapshot.records)
    expect(onDisk.playlists).toEqual(snapshot.playlists)
    expect((await LibraryStore.open(libraryDir)).snapshot()).toEqual(snapshot)
    expect(readdirSync(libraryDir).filter((name) => name.includes('.tmp-'))).toEqual([])
  })

  it('a failed mutation leaves memory and disk unchanged', async () => {
    const { store, record } = await storeWithRecord()
    const before = store.snapshot()
    const diskBefore = readFileSync(join(libraryDir, 'library.json'), 'utf8')
    await expect(store.savePrep(record.id, { markers: 'x' } as unknown as Preparation)).rejects.toThrow()
    expect(store.snapshot()).toEqual(before)
    expect(readFileSync(join(libraryDir, 'library.json'), 'utf8')).toBe(diskBefore)
  })
})

describe('LibraryStore: leftovers of an interrupted run', () => {
  const ORPHAN = '0b0e7c0a-3f4e-4c57-9d0e-0a1b2c3d4e5f'

  it('removes the folders of an import that never reached library.json, and stray temp files', async () => {
    const { store, record } = await storeWithRecord()
    await store.flush()
    const records = join(libraryDir, 'records')
    // What a kill during importFiles leaves: copied audio in a folder no record refers to.
    mkdirSync(join(records, ORPHAN))
    writeFileSync(join(records, ORPHAN, 'Half - Imported.wav'), Buffer.alloc(256, 1))
    // What a kill during a write, or between staging and installing audio, leaves.
    writeFileSync(join(libraryDir, 'library.json.tmp-4242-7'), '{"half":')
    writeFileSync(join(records, record.id, '.incoming-11111111-2222-3333-4444-555555555555'), Buffer.alloc(16))
    writeFileSync(join(records, record.id, 'analysis.json.tmp-4242-9'), '{')

    const reopened = await LibraryStore.open(libraryDir)

    expect(reopened.swept).toEqual({ orphanFolders: 1, tempFiles: 3 })
    expect(existsSync(join(records, ORPHAN))).toBe(false)
    expect(readdirSync(libraryDir).sort()).toEqual(['library.json', 'library.json.bak', 'records'])
    expect(readdirSync(join(records, record.id))).toEqual([record.audio!.fileName])
    expect(existsSync(reopened.audioPathOf(record.id)!)).toBe(true)
    // A clean library has nothing to sweep.
    expect((await LibraryStore.open(libraryDir)).swept).toEqual({ orphanFolders: 0, tempFiles: 0 })
  })

  it('leaves alone what is not recognisably an abandoned import', async () => {
    const { store } = await storeWithRecord()
    await store.flush()
    const records = join(libraryDir, 'records')
    // Not named like an id this store generates: someone else put it there.
    mkdirSync(join(records, 'my-own-folder'))
    writeFileSync(join(records, 'my-own-folder', 'song.mp3'), 'x')
    // Analysed once, so it belonged to a real record (e.g. library.json was restored from an older copy).
    mkdirSync(join(records, ORPHAN))
    writeFileSync(join(records, ORPHAN, 'song.mp3'), 'x')
    writeFileSync(join(records, ORPHAN, 'analysis.json'), '{}')
    writeFileSync(join(records, 'loose-file.txt'), 'x')

    const reopened = await LibraryStore.open(libraryDir)
    expect(reopened.swept).toEqual({ orphanFolders: 0, tempFiles: 0 })
    expect(existsSync(join(records, 'my-own-folder', 'song.mp3'))).toBe(true)
    expect(existsSync(join(records, ORPHAN, 'song.mp3'))).toBe(true)
    expect(existsSync(join(records, 'loose-file.txt'))).toBe(true)
  })

  it('sweeps nothing when library.json was not read as it is: the audio may be all that is left', async () => {
    const { store, record } = await storeWithRecord()
    await store.flush()
    const audio = store.audioPathOf(record.id)!

    // library.json lost, recovered from the backup (which predates the import of this record).
    rmSync(join(libraryDir, 'library.json'))
    const fromBackup = await LibraryStore.open(libraryDir)
    expect(fromBackup.recovery).toBe('backup')
    expect(fromBackup.hasRecord(record.id)).toBe(false)
    expect(existsSync(audio)).toBe(true)

    // No index at all: a new one is started and the records folder is left as found.
    rmSync(join(libraryDir, 'library.json'))
    rmSync(join(libraryDir, 'library.json.bak'), { force: true })
    const fresh = await LibraryStore.open(libraryDir)
    expect(fresh.snapshot().records).toEqual([])
    expect(fresh.swept).toEqual({ orphanFolders: 0, tempFiles: 0 })
    expect(existsSync(audio)).toBe(true)

    // Both unreadable: reset, and again nothing is deleted.
    writeFileSync(join(libraryDir, 'library.json'), '{{{')
    rmSync(join(libraryDir, 'library.json.bak'), { force: true })
    const reset = await LibraryStore.open(libraryDir)
    expect(reset.recovery).toBe('reset')
    expect(existsSync(audio)).toBe(true)
  })
})

describe('LibraryStore: moveTo', () => {
  it('moves the library into a folder without one, then removes the old copy', async () => {
    const { store, record } = await storeWithRecord()
    await store.saveAnalysis(record.id, analysisFor(record.id))
    const before = store.snapshot()
    const oldAudio = store.audioPathOf(record.id)!
    const audioBytes = readFileSync(oldAudio)
    const target = join(root, 'elsewhere', 'My Library')
    const events: LibrarySnapshot[] = []
    store.on('changed', (snapshot) => events.push(snapshot))

    const result = await store.moveTo(target)

    expect(result.adopted).toBe(false)
    expect(store.libraryDir).toBe(target)
    expect(result.snapshot).toEqual({ ...before, libraryDir: target })
    expect(events).toHaveLength(1)
    expect(events[0].libraryDir).toBe(target)
    expect(store.audioPathOf(record.id)).toBe(join(target, 'records', record.id, record.audio!.fileName))
    expect(readFileSync(store.audioPathOf(record.id)!)).toEqual(audioBytes)
    expect(await store.getAnalysis(record.id)).toEqual(analysisFor(record.id))
    expect(readLibraryJson(target).records).toHaveLength(1)
    // The old location is gone, including the now-empty folder.
    expect(existsSync(oldAudio)).toBe(false)
    expect(existsSync(libraryDir)).toBe(false)
    // Later mutations land in the new place.
    await store.createLocalPlaylist('After move')
    expect(readLibraryJson(target).playlists).toHaveLength(2)
    expect((await LibraryStore.open(target)).snapshot()).toEqual(store.snapshot())
  })

  it('keeps unrelated files in the old folder', async () => {
    const { store } = await storeWithRecord()
    writeFileSync(join(libraryDir, 'my-notes.txt'), 'keep me')
    await store.moveTo(join(root, 'new'))
    expect(readdirSync(libraryDir)).toEqual(['my-notes.txt'])
  })

  it('adopts an existing library and leaves the current one where it is', async () => {
    const otherDir = join(root, 'other')
    const other = await LibraryStore.open(otherDir)
    const otherPlaylist = await other.createLocalPlaylist('Theirs')
    const [otherRecord] = await other.importFiles(otherPlaylist.id, [audioFile('Them - Theirs.ogg')])

    const { store, record } = await storeWithRecord('Me - Mine.mp3')
    const mineBefore = readFileSync(join(libraryDir, 'library.json'), 'utf8')
    const mineAudio = store.audioPathOf(record.id)!

    const result = await store.moveTo(otherDir)

    expect(result.adopted).toBe(true)
    expect(store.libraryDir).toBe(otherDir)
    expect(result.snapshot.records.map((r) => r.id)).toEqual([otherRecord.id])
    expect(store.hasRecord(record.id)).toBe(false)
    expect(store.audioPathOf(otherRecord.id)).toBe(join(otherDir, 'records', otherRecord.id, 'Them - Theirs.ogg'))
    // Nothing was merged into, or removed from, either library.
    expect(readFileSync(join(libraryDir, 'library.json'), 'utf8')).toBe(mineBefore)
    expect(existsSync(mineAudio)).toBe(true)
    expect(readLibraryJson(otherDir).records).toHaveLength(1)
  })

  it('refuses unsafe targets and changes nothing', async () => {
    const { store, record } = await storeWithRecord()
    const before = store.snapshot()

    await expect(store.moveTo(join(libraryDir, 'records', 'nested'))).rejects.toThrow(/inside the current library/)
    await expect(store.moveTo('relative/path')).rejects.toThrow(/absolute/)

    const occupied = join(root, 'occupied')
    mkdirSync(join(occupied, 'records', 'x'), { recursive: true })
    writeFileSync(join(occupied, 'records', 'x', 'song.mp3'), 'data')
    await expect(store.moveTo(occupied)).rejects.toThrow(/no library\.json/)

    const damaged = join(root, 'damaged')
    mkdirSync(damaged)
    writeFileSync(join(damaged, 'library.json'), '{{{')
    await expect(store.moveTo(damaged)).rejects.toThrow(/damaged/)
    // A damaged library someone points us at is never "reset".
    expect(readFileSync(join(damaged, 'library.json'), 'utf8')).toBe('{{{')

    expect(store.libraryDir).toBe(libraryDir)
    expect(store.snapshot()).toEqual(before)
    expect(existsSync(store.audioPathOf(record.id)!)).toBe(true)
  })

  it('moving to the current folder is a no-op', async () => {
    const { store } = await storeWithRecord()
    let events = 0
    store.on('changed', () => events++)
    const result = await store.moveTo(libraryDir)
    expect(result).toEqual({ snapshot: store.snapshot(), adopted: false })
    expect(events).toBe(0)
  })

  it('takes the kept downloads along, each with its note, without overwriting what the target already has', async () => {
    const { store, record } = await storeWithRecord()
    const downloads = downloadsDirOf(libraryDir)
    mkdirSync(join(downloads, 'extracted'), { recursive: true })
    writeFileSync(join(downloads, 'bought.wav'), Buffer.alloc(100, 3))
    await rememberKeptDownload(join(downloads, 'bought.wav'), record.id, 'attach me')
    writeFileSync(join(downloads, 'order.zip'), Buffer.alloc(50, 4))
    await rememberKeptDownload(join(downloads, 'order.zip'), record.id)
    writeFileSync(join(downloads, 'loose.txt'), 'no note')
    writeFileSync(join(downloads, 'extracted', 'inner.wav'), Buffer.alloc(10, 5))
    expect(await listKeptDownloads(store.libraryDir)).toHaveLength(2)

    // The target is not a library yet but already has a downloads folder with a file of the same name.
    const target = join(root, 'moved')
    mkdirSync(join(target, 'downloads'), { recursive: true })
    writeFileSync(join(target, 'downloads', 'bought.wav'), 'theirs')

    await store.moveTo(target)

    const kept = await listKeptDownloads(store.libraryDir)
    expect(kept.map((k) => [k.recordId, k.filePath, k.message])).toEqual([
      [record.id, join(target, 'downloads', 'bought (2).wav'), 'attach me'],
      [record.id, join(target, 'downloads', 'order.zip'), undefined],
    ])
    expect(readFileSync(join(target, 'downloads', 'bought.wav'), 'utf8')).toBe('theirs')
    expect(readFileSync(join(target, 'downloads', 'bought (2).wav'))).toEqual(Buffer.alloc(100, 3))
    expect(existsSync(sidecarPathOf(join(target, 'downloads', 'bought.wav')))).toBe(false)
    expect(readFileSync(join(target, 'downloads', 'loose.txt'), 'utf8')).toBe('no note')
    expect(readFileSync(join(target, 'downloads', 'extracted', 'inner.wav'))).toEqual(Buffer.alloc(10, 5))
    // Nothing is left behind in the old place.
    expect(existsSync(libraryDir)).toBe(false)
  })

  it('has the caller record the new location after the copy is complete and before the old library is touched', async () => {
    const { store, record } = await storeWithRecord()
    writeFileSync(join(libraryDir, 'records', record.id, 'analysis.json'), '{}')
    mkdirSync(downloadsDirOf(libraryDir))
    writeFileSync(join(downloadsDirOf(libraryDir), 'bought.wav'), 'x')
    const oldAudio = store.audioPathOf(record.id)!
    const target = join(root, 'committed')
    const seen: Record<string, unknown> = {}

    await store.moveTo(target, async (dir) => {
      seen.dir = dir
      // The new folder already opens as the complete library...
      seen.targetRecords = readLibraryJson(target).records.length
      seen.targetAudio = existsSync(join(target, 'records', record.id, record.audio!.fileName))
      seen.targetDownload = existsSync(join(target, 'downloads', 'bought.wav'))
      // ...and the old one is still whole and still the one in use: a crash here loses nothing either way.
      seen.sourceIndex = existsSync(join(libraryDir, 'library.json'))
      seen.sourceAudio = existsSync(oldAudio)
      seen.storeDir = store.libraryDir
    })

    expect(seen).toEqual({ dir: target, targetRecords: 1, targetAudio: true, targetDownload: true, sourceIndex: true, sourceAudio: true, storeDir: libraryDir })
    expect(store.libraryDir).toBe(target)
    expect(existsSync(libraryDir)).toBe(false)
  })

  it('undoes the move when the new location cannot be recorded', async () => {
    const { store, record } = await storeWithRecord()
    mkdirSync(downloadsDirOf(libraryDir))
    writeFileSync(join(downloadsDirOf(libraryDir), 'bought.wav'), 'x')
    const before = store.snapshot()
    const target = join(root, 'uncommitted')
    mkdirSync(join(target, 'downloads'), { recursive: true })
    writeFileSync(join(target, 'downloads', 'theirs.txt'), 'theirs')
    let events = 0
    store.on('changed', () => events++)

    await expect(
      store.moveTo(target, async () => {
        throw new Error('settings.json is read-only')
      }),
    ).rejects.toThrow(/could not be moved \(nothing was changed\): settings\.json is read-only/)

    expect(store.libraryDir).toBe(libraryDir)
    expect(store.snapshot()).toEqual(before)
    expect(events).toBe(0)
    expect(existsSync(store.audioPathOf(record.id)!)).toBe(true)
    expect(existsSync(join(downloadsDirOf(libraryDir), 'bought.wav'))).toBe(true)
    // The half-made copy is gone again; what the target held before is untouched.
    expect(readdirSync(target)).toEqual(['downloads'])
    expect(readdirSync(join(target, 'downloads'))).toEqual(['theirs.txt'])
  })

  it('stays with the current library when adopting another one cannot be recorded, and moves no downloads when adopting', async () => {
    const otherDir = join(root, 'other')
    const other = await LibraryStore.open(otherDir)
    await other.createLocalPlaylist('Theirs')
    const { store } = await storeWithRecord()
    mkdirSync(downloadsDirOf(libraryDir))
    writeFileSync(join(downloadsDirOf(libraryDir), 'bought.wav'), 'x')

    await expect(
      store.moveTo(otherDir, async () => {
        throw new Error('disk full')
      }),
    ).rejects.toThrow(/disk full/)
    expect(store.libraryDir).toBe(libraryDir)
    expect(store.snapshot().playlists.map((p) => p.name)).toEqual(['Crate'])

    const committed: string[] = []
    const result = await store.moveTo(otherDir, async (dir) => void committed.push(dir))
    expect(result.adopted).toBe(true)
    expect(committed).toEqual([otherDir])
    // Adopting leaves the old library, downloads included, exactly where it was.
    expect(existsSync(join(downloadsDirOf(libraryDir), 'bought.wav'))).toBe(true)
    expect(existsSync(downloadsDirOf(otherDir))).toBe(false)
  })
})
