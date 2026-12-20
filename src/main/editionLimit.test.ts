/**
 * The demo edition's limit (src/shared/edition.ts), end to end in the main
 * process: a library that holds ten tracks, on every path that can add one,
 * and beside each the full edition doing the same thing without a limit. Both
 * editions run in this one file: the edition is given to `LibraryStore.open`,
 * so nothing has to be rebuilt to test the other.
 */
import { existsSync, mkdirSync, mkdtempSync, promises as fsPromises, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_TRACK_LIMIT, trackLimitMessage, type Edition } from '@shared/edition'
import { DEMO_ARTIST, isLibraryTrack, type ImportSkipReason, type RemoteTrack, type SelectorRecord } from '@shared/types'
import { Importer } from './importer'
import { EditionLimitError, LibraryStore, type StagedImport } from './store/LibraryStore'
import { ValidationError } from './validate'

let root: string
let libraryDir: string
let importCount = 0

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selector-edition-test-'))
  libraryDir = join(root, 'library')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const text = (value: string): number[] => [...value].map((c) => c.charCodeAt(0))

/** A structurally real WAV whose samples (and so its content) depend on `seed`; an optional LIST/INFO artist tag. */
function wav(seed: number, artist?: string): Buffer {
  const chunk = (id: string, body: number[]): number[] => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])]
  const fmt = chunk('fmt ', [1, 0, 1, 0, ...le32(8000), ...le32(16000), 2, 0, 16, 0])
  const data = chunk('data', Array.from({ length: 2000 }, (_, i) => (i * 7 + seed * 13) & 255))
  const info = artist ? chunk('LIST', [...text('INFO'), ...chunk('INAM', [...text(`Tagged ${seed}`), 0]), ...chunk('IART', [...text(artist), 0])]) : []
  const body = [...text('WAVE'), ...fmt, ...data, ...info]
  return Buffer.from([...text('RIFF'), ...le32(body.length), ...body])
}

function put(relative: string, content: Buffer): string {
  const path = join(root, 'music', relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

/** `count` different tracks in one folder, named so that folder order is their number. */
function crate(folder: string, count: number, firstSeed = 1): string {
  for (let i = 0; i < count; i++) put(`${folder}/${String(i + 1).padStart(2, '0')} - Artist - Track ${firstSeed + i}.wav`, wav(firstSeed + i))
  return join(root, 'music', folder)
}

const open = (edition: Edition): Promise<LibraryStore> => LibraryStore.open(libraryDir, { edition })
const importerOf = (library: LibraryStore): Importer => new Importer(library, () => undefined)
const run = (library: LibraryStore, paths: string[], options: { playlistId?: string; mode?: 'copy' | 'reference' } = {}) => importerOf(library).run(paths, { importId: `i${++importCount}`, ...options })
const reasons = (skipped: { reason: ImportSkipReason }[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const skip of skipped) counts[skip.reason] = (counts[skip.reason] ?? 0) + 1
  return counts
}
const tracksOf = (library: LibraryStore): SelectorRecord[] => library.snapshot().records.filter(isLibraryTrack)
const recordFolders = (): string[] => readdirSync(join(libraryDir, 'records'))
const remote = (trackId: string): RemoteTrack => ({ provider: 'spotify', trackId, title: `Wanted ${trackId}`, artists: ['Remote Artist'] })

/** Fills a demo library to its limit by the ordinary route, and returns it with the playlist the tracks are in. */
async function fullDemoLibrary(): Promise<{ library: LibraryStore; playlistId: string }> {
  const library = await open('demo')
  const result = await run(library, [crate('Full', DEMO_TRACK_LIMIT, 100)])
  expect(result.imported).toHaveLength(DEMO_TRACK_LIMIT)
  return { library, playlistId: result.playlistIds[0] }
}

/** A record without audio, as a synced playlist makes them. */
async function wantedRecord(library: LibraryStore, trackId = 't1'): Promise<SelectorRecord> {
  const playlist = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: `list-${trackId}`, name: 'Synced' })
  await library.mergePlaylistTracks(playlist.id, [remote(trackId)])
  const record = library.snapshot().records.find((r) => r.sources.some((source) => source.trackId === trackId))
  if (!record) throw new Error('the synced record was not created')
  return record
}

describe('the edition of a library', () => {
  it('is the full edition unless said otherwise, and has no limit', async () => {
    const library = await LibraryStore.open(libraryDir)
    expect(library.edition).toBe('full')
    expect(library.trackLimit).toBeNull()
    expect(library.trackRoom()).toBeNull()
  })

  it('holds ten tracks in the demo edition', async () => {
    const library = await open('demo')
    expect(library.edition).toBe('demo')
    expect(library.trackLimit).toBe(10)
    expect(library.trackRoom()).toBe(10)
    expect(library.trackCount()).toBe(0)
  })

  it('refuses with one plain sentence, as a ValidationError the window shows like any other', () => {
    const error = new EditionLimitError(10)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error.message).toBe('The demo holds 10 tracks, and this library is full. The full version has no limit.')
    expect(error.message).toBe(trackLimitMessage(10))
  })
})

describe('importing a folder (Importer and commitImports)', () => {
  it('the demo takes the first ten in folder order and says how many it left out', async () => {
    const library = await open('demo')
    const result = await run(library, [crate('Crate', 14)])

    expect(result.imported).toHaveLength(10)
    expect(reasons(result.skipped)).toEqual({ 'demo-limit': 4 })
    expect(result.skipped.map((skip) => skip.name)).toEqual(['11 - Artist - Track 11.wav', '12 - Artist - Track 12.wav', '13 - Artist - Track 13.wav', '14 - Artist - Track 14.wav'])
    expect(library.trackCount()).toBe(10)
    expect(library.trackRoom()).toBe(0)
    // The ten that got in are the first ten of the folder, in its order.
    const playlist = library.snapshot().playlists[0]
    expect(playlist.recordIds.map((id) => library.getRecord(id)?.title)).toEqual(Array.from({ length: 10 }, (_, i) => `Track ${i + 1}`))
  })

  it('the demo does not copy a file it has no room for', async () => {
    const library = await open('demo')
    const copies = vi.spyOn(fsPromises, 'copyFile')
    try {
      await run(library, [crate('Crate', 14)])
      // Ten copies for ten records: the four that were left out were never copied to be removed again.
      expect(copies).toHaveBeenCalledTimes(10)
    } finally {
      copies.mockRestore()
    }
    // One folder per record, and none for the four.
    expect(recordFolders()).toHaveLength(10)
    // The originals are where they were.
    expect(readdirSync(join(root, 'music', 'Crate'))).toHaveLength(14)
  })

  it('the full edition takes them all', async () => {
    const library = await open('full')
    const result = await run(library, [crate('Crate', 14)])
    expect(result.imported).toHaveLength(14)
    expect(result.skipped).toEqual([])
    expect(library.trackRoom()).toBeNull()
  })

  it('the demo fills up across imports, then leaves everything new out and creates no empty playlist', async () => {
    const library = await open('demo')
    expect((await run(library, [crate('First', 7, 1)])).imported).toHaveLength(7)
    const second = await run(library, [crate('Second', 5, 50)])
    expect(second.imported).toHaveLength(3)
    expect(reasons(second.skipped)).toEqual({ 'demo-limit': 2 })

    const third = await run(library, [crate('Third', 3, 80)])
    expect(third.imported).toEqual([])
    expect(third.playlistIds).toEqual([])
    expect(reasons(third.skipped)).toEqual({ 'demo-limit': 3 })
    expect(library.snapshot().playlists.map((p) => p.name)).toEqual(['First', 'Second'])
    expect(recordFolders()).toHaveLength(10)
  })

  it('in a full demo library a file that is already there still joins the playlist it is dropped on', async () => {
    const { library } = await fullDemoLibrary()
    const friday = await library.createLocalPlaylist('Friday')
    const again = put('Again/copy of a track.wav', wav(100))
    const result = await run(library, [again, put('Again/new.wav', wav(999))], { playlistId: friday.id })

    expect(result.imported).toEqual([])
    expect(result.alreadyInLibrary).toHaveLength(1)
    expect(reasons(result.skipped)).toEqual({ duplicate: 1, 'demo-limit': 1 })
    expect(library.getPlaylist(friday.id)?.recordIds).toEqual(result.alreadyInLibrary)
    expect(library.trackCount()).toBe(10)
  })

  it('a damaged file does not use up one of the demo\'s places', async () => {
    const library = await open('demo')
    const folder = crate('Crate', 10)
    writeFileSync(join(folder, '00 - not audio at all.mp3'), '<html>403 Forbidden</html>'.repeat(100))
    const result = await run(library, [folder])
    expect(result.imported).toHaveLength(10)
    expect(reasons(result.skipped)).toEqual({ damaged: 1 })
  })

  it('the demo counts files left where they are like copied ones, and never touches a file it leaves out', async () => {
    const library = await open('demo')
    const folder = crate('Crate', 12)
    const before = readdirSync(folder).map((name) => readFileSync(join(folder, name)).toString('base64'))
    const result = await run(library, [folder], { mode: 'reference' })
    expect(result.imported).toHaveLength(10)
    expect(reasons(result.skipped)).toEqual({ 'demo-limit': 2 })
    expect(library.snapshot().records.every((record) => record.audio?.storage === 'referenced')).toBe(true)
    expect(readdirSync(folder).map((name) => readFileSync(join(folder, name)).toString('base64'))).toEqual(before)
  })

  it('a file tagged as a Demo Crate record is not counted by the importer either', async () => {
    // The importer's own count only saves copies; it must agree with the library, which does not count these.
    const library = await open('demo')
    const folder = crate('Crate', 10)
    writeFileSync(join(folder, '00 - tagged.wav'), wav(500, DEMO_ARTIST))
    const result = await run(library, [folder])
    expect(result.imported).toHaveLength(11)
    expect(result.skipped).toEqual([])
    expect(library.trackCount()).toBe(10)
  })
})

describe('commitImports, where the limit is decided', () => {
  const staged = (library: LibraryStore, count: number, target: StagedImport['target'], artists = ['Someone']): StagedImport[] =>
    Array.from({ length: count }, (_, i) => {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      mkdirSync(library.recordDirOf(id), { recursive: true })
      writeFileSync(join(library.recordDirOf(id), 'a.wav'), wav(i))
      const now = new Date().toISOString()
      return {
        target,
        record: {
          id,
          title: `Staged ${i}`,
          artists,
          sources: [{ provider: 'local', trackId: `local-${i}`, playlistIds: [] }],
          audio: { fileName: 'a.wav', format: 'wav', sizeBytes: 2000, importedAt: now, origin: 'manual' },
          prep: { markers: [], confirmed: false },
          createdAt: now,
          updatedAt: now,
        },
      }
    })

  it('enters staged records up to the limit, in order, and removes the folders of the rest', async () => {
    const library = await open('demo')
    const batch = staged(library, 13, { playlistName: 'Crate' })
    const commit = await library.commitImports(batch)

    expect(commit.committed).toEqual(batch.slice(0, 10).map(({ record }) => record.id))
    expect(commit.overLimit).toEqual(batch.slice(10).map(({ record }) => record.id))
    expect(commit.dropped).toEqual([])
    expect(library.snapshot().records).toHaveLength(10)
    for (const { record } of batch.slice(10)) expect(existsSync(library.recordDirOf(record.id))).toBe(false)
    for (const { record } of batch.slice(0, 10)) expect(existsSync(library.recordDirOf(record.id))).toBe(true)
  })

  it('never goes over, whatever a caller stages: a caller that skipped its own count is still held', async () => {
    const { library } = await fullDemoLibrary()
    const batch = staged(library, 3, { playlistName: 'Late' })
    const commit = await library.commitImports(batch)
    expect(commit.committed).toEqual([])
    expect(commit.overLimit).toHaveLength(3)
    expect(commit.playlistIds).toEqual([])
    // No playlist was made for records that were not entered.
    expect(library.snapshot().playlists.map((p) => p.name)).toEqual(['Full'])
    expect(library.trackCount()).toBe(10)
  })

  it('enters Demo Crate records whatever the library holds: they are the app\'s own, not the user\'s tracks', async () => {
    const { library } = await fullDemoLibrary()
    const commit = await library.commitImports(staged(library, 2, { playlistName: 'Demo Crate' }, [DEMO_ARTIST]))
    expect(commit.committed).toHaveLength(2)
    expect(commit.overLimit).toEqual([])
    expect(library.snapshot().records).toHaveLength(12)
    expect(library.trackCount()).toBe(10)
  })

  it('has no limit in the full edition', async () => {
    const library = await open('full')
    const commit = await library.commitImports(staged(library, 13, { playlistName: 'Crate' }))
    expect(commit.committed).toHaveLength(13)
    expect(commit.overLimit).toEqual([])
  })
})

describe('importBuffer (audio made inside the app)', () => {
  const data = Uint8Array.from({ length: 300 }, (_, i) => i % 251).buffer

  it('the Demo Crate can be made in a full demo library, all six records of it', async () => {
    const { library } = await fullDemoLibrary()
    const playlist = await library.createLocalPlaylist('Demo Crate')
    for (let i = 0; i < 6; i++) {
      await library.importBuffer(playlist.id, { fileName: `Demo ${i}.wav`, data, title: `Demo ${i}`, artists: [DEMO_ARTIST] })
    }
    expect(library.getPlaylist(playlist.id)?.recordIds).toHaveLength(6)
    expect(library.snapshot().records).toHaveLength(16)
    // Still ten tracks: the six are not the user's.
    expect(library.trackCount()).toBe(10)
  })

  it('anything else counts like a file, and a refusal leaves nothing behind', async () => {
    const { library } = await fullDemoLibrary()
    const playlist = await library.createLocalPlaylist('Bounces')
    await expect(library.importBuffer(playlist.id, { fileName: 'bounce.wav', data, title: 'Bounce', artists: ['Me'] })).rejects.toThrow(EditionLimitError)
    expect(library.getPlaylist(playlist.id)?.recordIds).toEqual([])
    expect(recordFolders()).toHaveLength(10)
  })

  it('takes the tenth and refuses the eleventh', async () => {
    const library = await open('demo')
    const playlist = await library.createLocalPlaylist('Bounces')
    for (let i = 0; i < 10; i++) await library.importBuffer(playlist.id, { fileName: `b${i}.wav`, data, title: `B${i}`, artists: [] })
    await expect(library.importBuffer(playlist.id, { fileName: 'b10.wav', data, title: 'B10', artists: [] })).rejects.toThrow(trackLimitMessage())
    expect(library.trackCount()).toBe(10)
  })

  it('has no limit in the full edition', async () => {
    const library = await open('full')
    const playlist = await library.createLocalPlaylist('Bounces')
    for (let i = 0; i < 12; i++) await library.importBuffer(playlist.id, { fileName: `b${i}.wav`, data, title: `B${i}`, artists: [] })
    expect(library.snapshot().records).toHaveLength(12)
  })
})

describe('importFiles (all of the files or none)', () => {
  const files = (count: number, firstSeed: number): string[] => Array.from({ length: count }, (_, i) => put(`loose/f${firstSeed + i}.wav`, wav(firstSeed + i)))

  it('the demo takes a batch that fits and refuses one that does not, copying nothing', async () => {
    const library = await open('demo')
    const playlist = await library.createLocalPlaylist('Crate')
    expect(await library.importFiles(playlist.id, files(8, 1))).toHaveLength(8)
    await expect(library.importFiles(playlist.id, files(3, 50))).rejects.toThrow(EditionLimitError)
    expect(library.trackCount()).toBe(8)
    expect(recordFolders()).toHaveLength(8)
    // What fits is still taken.
    expect(await library.importFiles(playlist.id, files(2, 80))).toHaveLength(2)
    expect(library.trackRoom()).toBe(0)
  })

  it('has no limit in the full edition', async () => {
    const library = await open('full')
    const playlist = await library.createLocalPlaylist('Crate')
    expect(await library.importFiles(playlist.id, files(12, 1))).toHaveLength(12)
  })
})

describe('attaching audio to a record that has none', () => {
  it('attachAudio is refused in a full demo library, and nothing is copied', async () => {
    const { library } = await fullDemoLibrary()
    const record = await wantedRecord(library)
    await expect(library.attachAudio(record.id, put('single/one.wav', wav(700)))).rejects.toThrow(EditionLimitError)
    expect(library.getRecord(record.id)?.audio).toBeUndefined()
    expect(existsSync(library.recordDirOf(record.id))).toBe(false)
  })

  it('attachReference is refused in a full demo library', async () => {
    const { library } = await fullDemoLibrary()
    const record = await wantedRecord(library)
    await expect(library.attachReference(record.id, put('single/one.wav', wav(700)))).rejects.toThrow(trackLimitMessage())
    expect(library.getRecord(record.id)?.audio).toBeUndefined()
  })

  it('a Beatport download is refused in a full demo library and the download is left for the caller to keep', async () => {
    const { library } = await fullDemoLibrary()
    const record = await wantedRecord(library)
    const download = put('downloads-temp/Remote Artist - Wanted t1.wav', wav(701))
    await expect(library.attachDownloadedAudio(record.id, download, { origin: 'beatport' })).rejects.toThrow(EditionLimitError)
    // A purchase is never lost: the file is where it was, so the capture can keep it for a manual attach.
    expect(readFileSync(download)).toEqual(wav(701))
    expect(library.getRecord(record.id)?.audio).toBeUndefined()
  })

  it('the Beatport window is not opened for a record the demo has no room for (requireRoomForAudio)', async () => {
    const { library } = await fullDemoLibrary()
    const record = await wantedRecord(library)
    expect(() => library.requireRoomForAudio(record.id)).toThrow(EditionLimitError)
    // A record that has audio can have it replaced, so the shop may open for it.
    expect(() => library.requireRoomForAudio(tracksOf(library)[0].id)).not.toThrow()
  })

  it('all three are taken while there is room, and each uses one place', async () => {
    const library = await open('demo')
    await run(library, [crate('Crate', 7)])
    const [a, b, c] = [await wantedRecord(library, 'a'), await wantedRecord(library, 'b'), await wantedRecord(library, 'c')]
    await library.attachAudio(a.id, put('single/a.wav', wav(700)))
    await library.attachReference(b.id, put('single/b.wav', wav(701)))
    await library.attachDownloadedAudio(c.id, put('single/c.wav', wav(702)), { origin: 'beatport' })
    expect(library.trackCount()).toBe(10)
    const d = await wantedRecord(library, 'd')
    await expect(library.attachAudio(d.id, put('single/d.wav', wav(703)))).rejects.toThrow(EditionLimitError)
  })

  it('replacing the audio of a record that has audio adds no track, so a full demo library allows it', async () => {
    const { library } = await fullDemoLibrary()
    const [first, second] = tracksOf(library)
    const replaced = await library.attachAudio(first.id, put('single/better master.wav', wav(800)))
    expect(replaced.audio?.fileName).toBe('better master.wav')
    const referenced = await library.attachReference(second.id, put('single/in place.wav', wav(801)))
    expect(referenced.audio?.storage).toBe('referenced')
    expect(library.trackCount()).toBe(10)
  })

  it('records without audio do not count: a synced playlist of any length fits beside ten tracks', async () => {
    const { library } = await fullDemoLibrary()
    const playlist = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'long', name: 'Long list' })
    const merged = await library.mergePlaylistTracks(playlist.id, Array.from({ length: 40 }, (_, i) => remote(`long-${i}`)))
    expect(merged.newRecords).toBe(40)
    expect(library.snapshot().records).toHaveLength(50)
    expect(library.trackCount()).toBe(10)
  })

  it('room comes back when a track is removed or its audio detached', async () => {
    const { library } = await fullDemoLibrary()
    const [first, second] = tracksOf(library)
    await library.deleteRecord(first.id)
    expect(library.trackRoom()).toBe(1)
    await library.detachAudio(second.id)
    expect(library.trackRoom()).toBe(2)
    expect((await run(library, [crate('More', 5, 300)])).imported).toHaveLength(2)
  })

  it('has no limit in the full edition', async () => {
    const library = await open('full')
    await run(library, [crate('Crate', 12)])
    const record = await wantedRecord(library)
    await expect(library.attachAudio(record.id, put('single/one.wav', wav(700)))).resolves.toMatchObject({ id: record.id })
  })
})

describe('a library that already holds more than the demo adds', () => {
  /** Twenty-three tracks, made by the full edition, prepared and all. */
  async function madeByTheFullEdition(dir: string): Promise<SelectorRecord[]> {
    const full = await LibraryStore.open(dir, { edition: 'full' })
    await importerOf(full).run([crate('Big', 23, 400)], { importId: `i${++importCount}` })
    await full.flush()
    return full.snapshot().records
  }

  it('opens whole in the demo: nothing is removed, hidden or kept from playing', async () => {
    const before = await madeByTheFullEdition(libraryDir)
    const demo = await open('demo')

    expect(demo.snapshot().records).toEqual(before)
    expect(demo.trackCount()).toBe(23)
    expect(demo.trackRoom()).toBe(0)
    // Every record's audio is still there and still served.
    for (const record of before) expect(await demo.openAudio(record.id)).toBe(demo.audioPathOf(record.id))
    expect(recordFolders()).toHaveLength(23)
    // And everything that is not adding still works on any of them, the 23rd included.
    const last = before[22]
    await expect(demo.updateRecord(last.id, { title: 'Renamed in the demo' })).resolves.toMatchObject({ title: 'Renamed in the demo' })
    await expect(demo.savePrep(last.id, { markers: [], confirmed: false })).resolves.toBeDefined()
    const friday = await demo.createLocalPlaylist('Friday')
    await expect(demo.addToPlaylist(friday.id, before.map((record) => record.id))).resolves.toMatchObject({ recordIds: before.map((record) => record.id) })
    await expect(demo.attachAudio(last.id, put('single/replacement.wav', wav(900)))).resolves.toBeDefined()
    expect(demo.snapshot().records).toHaveLength(23)
  })

  it('takes nothing more, by any path, and still loses nothing', async () => {
    await madeByTheFullEdition(libraryDir)
    const demo = await open('demo')
    const playlist = demo.snapshot().playlists[0]

    const imported = await run(demo, [crate('More', 2, 900)])
    expect(imported.imported).toEqual([])
    expect(reasons(imported.skipped)).toEqual({ 'demo-limit': 2 })
    await expect(demo.importFiles(playlist.id, [put('single/x.wav', wav(950))])).rejects.toThrow(EditionLimitError)
    await expect(demo.importBuffer(playlist.id, { fileName: 'x.wav', data: new ArrayBuffer(8), title: 'X', artists: [] })).rejects.toThrow(EditionLimitError)
    const record = await wantedRecord(demo)
    await expect(demo.attachAudio(record.id, put('single/y.wav', wav(951)))).rejects.toThrow(EditionLimitError)
    await expect(demo.attachReference(record.id, put('single/z.wav', wav(952)))).rejects.toThrow(EditionLimitError)

    expect(demo.trackCount()).toBe(23)
    expect(recordFolders()).toHaveLength(23)
  })

  it('stays over until it is back under: removing one of 23 does not make room', async () => {
    const before = await madeByTheFullEdition(libraryDir)
    const demo = await open('demo')
    await demo.deleteRecord(before[0].id)
    expect(demo.trackCount()).toBe(22)
    expect(demo.trackRoom()).toBe(0)
  })

  it('is adopted whole when the demo is pointed at it (moveTo), and then takes nothing more', async () => {
    const elsewhere = join(root, 'elsewhere')
    const before = await madeByTheFullEdition(elsewhere)
    const demo = await open('demo')
    await run(demo, [crate('Mine', 2, 1)])

    const moved = await demo.moveTo(elsewhere)
    expect(moved.adopted).toBe(true)
    expect(moved.snapshot.records).toEqual(before)
    expect(demo.trackCount()).toBe(23)
    for (const record of before) expect(existsSync(demo.audioPathOf(record.id) as string)).toBe(true)
    expect((await run(demo, [crate('More', 1, 990)])).imported).toEqual([])
  })

  it('opens the same in the full edition afterwards: the demo wrote nothing that marks or limits it', async () => {
    const before = await madeByTheFullEdition(libraryDir)
    const demo = await open('demo')
    await run(demo, [crate('More', 1, 990)])
    await demo.flush()
    const full = await open('full')
    expect(full.snapshot().records).toEqual(before)
    expect((await run(full, [crate('Even more', 3, 995)])).imported).toHaveLength(3)
  })
})
