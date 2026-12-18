/**
 * Music left where the DJ keeps it (issue #13), end to end in the main
 * process: import by reference, the media protocol, what happens when the
 * file is retagged, replaced, moved or its folder goes away, and the promise
 * that nothing here ever writes to, moves or deletes the DJ's own file.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { audioUrl } from '@shared/ipc'
import { ANALYSIS_VERSION, type Preparation, type RecordAnalysis, type SelectorRecord } from '@shared/types'
import { seratoBeatGrid, seratoMarkers2, wavWithSerato } from '@shared/testing/seratoFixtures'
import { Importer } from './importer'
import { serveAudio } from './mediaResponse'
import { LibraryStore } from './store/LibraryStore'
import { TrustedFolders } from './store/audioLocation'

let root: string
let library: LibraryStore
let importer: Importer
let trust: TrustedFolders
let importCount = 0

const PREP: Preparation = { grid: { bpm: 126, firstBeatSec: 0.1 }, meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }, markers: [], confirmed: false }

const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const text = (value: string): number[] => [...value].map((c) => c.charCodeAt(0))

/** A structurally real WAV whose samples depend on `seed`; an optional LIST/INFO title after the samples. */
function wav(seed: number, title?: string): Buffer {
  const chunk = (id: string, body: number[]): number[] => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])]
  const fmt = chunk('fmt ', [1, 0, 1, 0, ...le32(8000), ...le32(16000), 2, 0, 16, 0])
  const data = chunk('data', Array.from({ length: 2000 }, (_, i) => (i * 7 + seed * 13) & 255))
  const info = title ? chunk('LIST', [...text('INFO'), ...chunk('INAM', [...text(title), 0])]) : []
  const body = [...text('WAVE'), ...fmt, ...data, ...info]
  return Buffer.from([...text('RIFF'), ...le32(body.length), ...body])
}

function put(relative: string, content: Buffer | string): string {
  const path = join(root, 'music', relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

/** Every file below a folder with its bytes, to prove afterwards that nothing was touched. */
function fingerprintOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else out[full] = `${statSync(full).mtimeMs}:${readFileSync(full).toString('base64')}`
    }
  }
  walk(dir)
  return out
}

const importPaths = (paths: string[], mode: 'reference' | 'copy' = 'reference') => importer.run(paths, { importId: `i${++importCount}`, mode })
const recordsNow = (): SelectorRecord[] => library.snapshot().records
const one = (): SelectorRecord => {
  const records = recordsNow()
  expect(records).toHaveLength(1)
  return records[0]
}
const fetchAudio = (record: SelectorRecord, headers: Record<string, string> = {}): Promise<Response> =>
  serveAudio(new Request(audioUrl(record.id, record.audio?.importedAt), { headers }), library)
const libraryJson = (): { schemaVersion: number; records: SelectorRecord[] } => JSON.parse(readFileSync(join(root, 'library', 'library.json'), 'utf8')) as { schemaVersion: number; records: SelectorRecord[] }
const filesOfRecord = (id: string): string[] => readdirSync(join(root, 'library', 'records', id))

async function open(): Promise<void> {
  trust = new TrustedFolders(join(root, 'data'))
  await trust.load()
  library = await LibraryStore.open(join(root, 'library'), { trust })
  importer = new Importer(library, () => undefined)
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'selector-reference-test-'))
  mkdirSync(join(root, 'data'))
  await open()
})

afterEach(async () => {
  await library.flush()
  rmSync(root, { recursive: true, force: true })
})

describe('importing by reference', () => {
  it('remembers where the files are, copies nothing, and serves them through the media protocol', async () => {
    put('Crate/01 - Dj Fixture - Night Drive.wav', wav(1))
    put('Crate/Deep/02 - Dj Fixture - Second.wav', wav(2))
    const before = fingerprintOf(join(root, 'music'))

    const result = await importPaths([join(root, 'music', 'Crate')])
    expect(result).toMatchObject({ mode: 'reference', cancelled: false })
    expect(result.imported).toHaveLength(2)
    expect(result.copiedAnyway).toBeUndefined()

    const records = recordsNow()
    expect(records.map((r) => r.audio?.storage)).toEqual(['referenced', 'referenced'])
    expect(records[0].audio).toMatchObject({ fileName: '01 - Dj Fixture - Night Drive.wav', format: 'wav', origin: 'manual' })
    expect(records[0].audio?.reference?.path).toBe(join(root, 'music', 'Crate', '01 - Dj Fixture - Night Drive.wav'))
    expect(records[0].audio?.audioKey).toMatch(/^a1:2000:/)
    expect(records[0].title).toBe('Night Drive')
    // The record's folder holds no audio: the library grew by an index entry.
    for (const record of records) expect(filesOfRecord(record.id).filter((name) => name.endsWith('.wav'))).toEqual([])
    expect(library.snapshot().audioStatus).toBeUndefined()
    // A library with a referenced record says schema 2, so a version from before this refuses it instead of misreading it.
    expect(libraryJson().schemaVersion).toBe(2)

    const response = await fetchAudio(records[0])
    expect(response.status).toBe(200)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(wav(1))
    const ranged = await fetchAudio(records[1], { range: 'bytes=0-3' })
    expect(ranged.status).toBe(206)
    expect(Buffer.from(await ranged.arrayBuffer()).toString('latin1')).toBe('RIFF')

    expect(fingerprintOf(join(root, 'music'))).toEqual(before)
  })

  it('comes back after a restart, and the same folder again is all "already in your library"', async () => {
    put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    await library.flush()
    await open()
    await library.refreshAudio()
    expect((await fetchAudio(one())).status).toBe(200)

    const again = await importPaths([join(root, 'music', 'Crate')])
    expect(again.imported).toEqual([])
    expect(again.alreadyInLibrary).toEqual([one().id])
    // Also in copy mode, and also a copy of the file that was retagged since: it is the same audio.
    put('Elsewhere/retagged.wav', wav(1, 'A title added in another program'))
    const copy = await importPaths([join(root, 'music', 'Elsewhere')], 'copy')
    expect(copy.imported).toEqual([])
    expect(copy.skipped.map((skip) => skip.reason)).toEqual(['duplicate'])
    expect(recordsNow()).toHaveLength(1)
  })

  it('still copies when asked to, and a library without referenced records stays at schema 1', async () => {
    put('Crate/a.wav', wav(1))
    const result = await importPaths([join(root, 'music', 'Crate')], 'copy')
    expect(result.mode).toBe('copy')
    const record = one()
    expect(record.audio?.storage).toBeUndefined()
    expect(filesOfRecord(record.id)).toContain('a.wav')
    expect(libraryJson().schemaVersion).toBe(1)

    // Removing the last referenced record takes the library back to 1.
    put('Other/b.wav', wav(2))
    const referenced = await importPaths([join(root, 'music', 'Other')])
    expect(libraryJson().schemaVersion).toBe(2)
    await library.deleteRecord(referenced.imported[0])
    expect(libraryJson().schemaVersion).toBe(1)
  })
})

describe('the DJ\'s own files are never touched', () => {
  it('through delete, detach, attach, playlist removal, copy into library and moving the library', async () => {
    for (let i = 1; i <= 5; i++) put(`Crate/track ${i}.wav`, wav(i))
    put('Loose/replacement.wav', wav(9))
    const before = fingerprintOf(join(root, 'music'))
    const result = await importPaths([join(root, 'music', 'Crate')])
    const [a, b, c, d, e] = result.imported

    await library.deleteRecord(a)
    await library.detachAudio(b)
    expect(library.getRecord(b)?.audio).toBeUndefined()
    // New audio by reference, then by copy, over a referenced record.
    await trust.add([join(root, 'music', 'Loose')])
    const attached = await library.attachReference(c, join(root, 'music', 'Loose', 'replacement.wav'))
    expect(attached.audio).toMatchObject({ storage: 'referenced', fileName: 'replacement.wav' })
    expect(attached.prep.confirmed).toBe(false)
    const copied = await library.attachAudio(c, join(root, 'music', 'Crate', 'track 1.wav'))
    expect(copied.audio?.storage).toBeUndefined()
    expect(filesOfRecord(c)).toContain('track 1.wav')
    await library.deletePlaylist(result.playlistIds[0])
    expect(await library.consolidate([d])).toEqual([d])
    await library.moveTo(join(root, 'library-moved'))
    expect((await serveAudio(new Request(audioUrl(e)), library)).status).toBe(200)
    await library.deleteRecord(e)
    await library.deleteRecord(d)

    expect(fingerprintOf(join(root, 'music'))).toEqual(before)
  })
})

describe('a file that was written to since', () => {
  it('keeps everything when only its tags changed, and takes in what Serato wrote', async () => {
    const path = put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    const record = one()
    await library.savePrep(record.id, PREP)
    const importedAt = record.audio?.importedAt

    // Serato sets a cue: an id3 chunk appears after the samples, the file grows, the audio is the same.
    writeFileSync(path, wavWithSerato(wav(1), { 'Serato BeatGrid': seratoBeatGrid({ sec: 0.37, bpm: 126 }), 'Serato Markers2': seratoMarkers2([{ index: 0, ms: 370, name: 'Drop' }], []) }))
    await library.refreshAudio()

    const after = one()
    expect(after.audio?.importedAt).toBe(importedAt)
    expect(after.audio?.sizeBytes).toBe(statSync(path).size)
    expect(after.audio?.contentKey).not.toBe(record.audio?.contentKey)
    expect(after.audio?.audioKey).toBe(record.audio?.audioKey)
    expect(after.prep.grid?.bpm).toBe(126)
    expect(after.serato).toMatchObject({ bpm: 126, cues: [{ index: 0, name: 'Drop' }] })
    expect(library.snapshot().audioStatus).toBeUndefined()
    expect((await fetchAudio(after)).status).toBe(200)
  })

  it('treats different audio under the same name as new audio, and never serves it as the old', async () => {
    const path = put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    const record = one()
    await library.saveAnalysis(record.id, analysisOf(record.id), record.audio?.importedAt)
    expect(filesOfRecord(record.id)).toContain('analysis.json')

    writeFileSync(path, wav(2))
    // The window still believes in the old audio: it gets nothing, not the new bytes under the old identity.
    const stale = await fetchAudio(record)
    expect(stale.status).toBe(404)

    const after = one()
    expect(after.audio?.importedAt).not.toBe(record.audio?.importedAt)
    expect(after.analysisKey).toBeUndefined()
    expect(after.prep.confirmed).toBe(false)
    expect(filesOfRecord(record.id)).not.toContain('analysis.json')
    const fresh = await fetchAudio(after)
    expect(fresh.status).toBe(200)
    expect(Buffer.from(await fresh.arrayBuffer())).toEqual(wav(2))
  })

  it('notices a changed time stamp alone and settles it without a fuss', async () => {
    const path = put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    const record = one()
    // As on a FAT stick carried across a time zone: the same bytes, another time.
    utimesSync(path, new Date(), new Date(Date.now() + 3_600_000))
    expect((await fetchAudio(record)).status).toBe(200)
    expect(one().audio?.importedAt).toBe(record.audio?.importedAt)
    expect(one().audio?.reference?.mtimeMs).toBe(statSync(path).mtimeMs)
  })
})

describe('a file that is not where it was', () => {
  it('is marked missing, is not served, and is found again by content under a new name', async () => {
    put('Crate/a.wav', wav(1))
    put('Crate/b.wav', wav(2))
    const result = await importPaths([join(root, 'music', 'Crate')])
    const [a, b] = result.imported
    await library.savePrep(a, PREP)
    const events: number[] = []
    library.on('changed', (snapshot) => void events.push(Object.keys(snapshot.audioStatus ?? {}).length))

    mkdirSync(join(root, 'music', 'Sorted'))
    renameSync(join(root, 'music', 'Crate', 'a.wav'), join(root, 'music', 'Sorted', 'Artist - Renamed.wav'))
    await library.refreshDrives()
    await library.refreshAudio()
    expect(library.snapshot().audioStatus).toEqual({ [a]: 'missing' })
    expect(events).toContain(1)
    expect((await serveAudio(new Request(audioUrl(a)), library)).status).toBe(404)
    expect((await serveAudio(new Request(audioUrl(b)), library)).status).toBe(200)
    // Looking again changes nothing and so says nothing.
    const quiet = events.length
    await library.refreshAudio()
    expect(events).toHaveLength(quiet)

    // A different recording with the old name and the old size, in another folder, is not taken for it.
    put('Decoy/a.wav', wav(7))
    const found = await library.findMissing([join(root, 'music')])
    expect(found).toEqual({ found: [a], stillMissing: [] })
    const record = library.getRecord(a)
    expect(record?.audio?.reference?.path).toBe(join(root, 'music', 'Sorted', 'Artist - Renamed.wav'))
    expect(record?.audio?.fileName).toBe('Artist - Renamed.wav')
    expect(record?.prep.grid?.bpm).toBe(126)
    expect(library.snapshot().audioStatus).toBeUndefined()
    expect((await serveAudio(new Request(audioUrl(a)), library)).status).toBe(200)
  })

  it('can be pointed at one file by hand: the same audio at once, different audio only when the DJ says so', async () => {
    put('Crate/a.wav', wav(1))
    put('Crate/b.wav', wav(2))
    const [a, b] = (await importPaths([join(root, 'music', 'Crate')])).imported
    const moved = put('Moved/a (1).wav', wav(1, 'retagged on the way'))
    const different = put('Moved/other.wav', wav(5))
    await trust.add([join(root, 'music', 'Moved')])
    rmSync(join(root, 'music', 'Crate', 'a.wav'))
    await library.refreshAudio()
    const importedAt = library.getRecord(a)?.audio?.importedAt

    expect(await library.relocate(a, different)).toBe('different')
    expect(library.getRecord(a)?.audio?.reference?.path).toBe(join(root, 'music', 'Crate', 'a.wav'))
    await expect(library.relocate(a, join(root, 'music', 'Crate', 'b.wav'))).rejects.toThrow(/already the audio of/)
    expect(await library.relocate(a, moved)).toBe('same')
    expect(library.getRecord(a)?.audio?.importedAt).toBe(importedAt)
    expect(library.audioStatusOf(a)).toBeUndefined()

    expect(await library.relocate(b, different, true)).toBe('replaced')
    expect(library.getRecord(b)?.audio).toMatchObject({ fileName: 'other.wav', storage: 'referenced' })
    expect(library.getRecord(b)?.prep.confirmed).toBe(false)
  })

  it('is found by importing the folder it moved to', async () => {
    put('Crate/a.wav', wav(1))
    const [a] = (await importPaths([join(root, 'music', 'Crate')])).imported
    mkdirSync(join(root, 'music', 'New home'))
    renameSync(join(root, 'music', 'Crate', 'a.wav'), join(root, 'music', 'New home', 'a.wav'))
    await library.refreshAudio()
    expect(library.audioStatusOf(a)).toBe('missing')

    const again = await importPaths([join(root, 'music', 'New home')])
    expect(again.imported).toEqual([])
    expect(again.alreadyInLibrary).toEqual([a])
    expect(library.getRecord(a)?.audio?.reference?.path).toBe(join(root, 'music', 'New home', 'a.wav'))
    expect(library.audioStatusOf(a)).toBeUndefined()
  })
})

describe('copy into library', () => {
  it('switches a record to a checked copy and keeps what the DJ did to it', async () => {
    const path = put('Crate/a.wav', wav(1))
    put('Crate/b.wav', wav(2))
    const [a, b] = (await importPaths([join(root, 'music', 'Crate')])).imported
    await library.savePrep(a, PREP)
    const before = library.getRecord(a)
    rmSync(join(root, 'music', 'Crate', 'b.wav'))

    // The one whose file is gone is passed over; nothing is half done.
    expect(await library.consolidate([a, b])).toEqual([a])
    const after = library.getRecord(a)
    expect(after?.audio?.storage).toBeUndefined()
    expect(after?.audio?.reference).toBeUndefined()
    expect(after?.audio).toMatchObject({ fileName: 'a.wav', importedAt: before?.audio?.importedAt, audioKey: before?.audio?.audioKey })
    expect(after?.prep.grid?.bpm).toBe(126)
    expect(readFileSync(join(root, 'library', 'records', a, 'a.wav'))).toEqual(wav(1))
    expect(filesOfRecord(a).filter((name) => name.startsWith('.incoming-'))).toEqual([])
    expect(library.getRecord(b)?.audio?.storage).toBe('referenced')
    // The set no longer depends on the original.
    rmSync(path)
    expect((await serveAudio(new Request(audioUrl(a)), library)).status).toBe(200)
    expect(readFileSync(join(root, 'music', 'Crate', 'a.wav'), { flag: 'a+' })).toHaveLength(0)
  })
})

describe('what a library.json may make the app read', () => {
  /** Rewrites the stored reference of the only record, as a hand edit or a library from elsewhere would. */
  async function pointAt(path: string): Promise<SelectorRecord> {
    await library.flush()
    const file = libraryJson()
    const reference = file.records[0].audio?.reference
    if (!reference) throw new Error('the fixture record is not referenced')
    reference.path = path
    writeFileSync(join(root, 'library', 'library.json'), JSON.stringify(file))
    await open()
    await library.refreshAudio()
    return one()
  }

  it('serves nothing outside the folders the DJ pointed at, whatever its name', async () => {
    put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    mkdirSync(join(root, 'private'))
    writeFileSync(join(root, 'private', 'secret.wav'), wav(3))
    writeFileSync(join(root, 'private', 'id_ed25519'), 'PRIVATE KEY')

    let record = await pointAt(join(root, 'private', 'secret.wav'))
    expect(library.snapshot().audioStatus).toEqual({ [record.id]: 'untrusted' })
    expect((await serveAudio(new Request(audioUrl(record.id)), library)).status).toBe(404)

    record = await pointAt(join(root, 'private', 'id_ed25519'))
    expect((await serveAudio(new Request(audioUrl(record.id)), library)).status).toBe(404)
    expect(library.audioStatusOf(record.id)).toBe('untrusted')

    // Granting the folder (a native dialog, in the app) makes its audio readable, and only its audio.
    await pointAt(join(root, 'private', 'secret.wav'))
    await trust.add([join(root, 'private')])
    await library.refreshAudio()
    expect((await serveAudio(new Request(audioUrl(one().id)), library)).status).toBe(200)
  })

  it('serves no file that only claims to be audio, inside a trusted folder or not', async () => {
    put('Crate/a.wav', wav(1))
    put('Crate/notes.wav', 'these are my passwords, renamed')
    await importPaths([join(root, 'music', 'Crate', 'a.wav')])
    const record = await pointAt(join(root, 'music', 'Crate', 'notes.wav'))
    // Size and time differ from what the library knew, and what is there is not audio at all.
    expect((await serveAudio(new Request(audioUrl(record.id)), library)).status).toBe(404)
    expect((await serveAudio(new Request(audioUrl(one().id, one().audio?.importedAt)), library)).status).toBe(404)
  })

  it('does not follow a link out of a trusted folder', async () => {
    put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    mkdirSync(join(root, 'private'))
    writeFileSync(join(root, 'private', 'secret.wav'), wav(1))
    try {
      symlinkSync(join(root, 'private', 'secret.wav'), join(root, 'music', 'Crate', 'link.wav'))
    } catch {
      // Windows without the privilege to make links: nothing to test here.
      return
    }
    const record = await pointAt(join(root, 'music', 'Crate', 'link.wav'))
    expect(library.audioStatusOf(record.id)).toBe('untrusted')
    expect((await serveAudio(new Request(audioUrl(record.id)), library)).status).toBe(404)
  })

  it('drops a reference that is not one, keeping the record and its preparation', async () => {
    put('Crate/a.wav', wav(1))
    await importPaths([join(root, 'music', 'Crate')])
    await library.savePrep(one().id, PREP)
    await library.flush()
    const file = libraryJson()
    ;(file.records[0].audio as unknown as Record<string, unknown>).reference = { path: 42 }
    writeFileSync(join(root, 'library', 'library.json'), JSON.stringify(file))
    await open()
    expect(one().audio).toBeUndefined()
    expect(one().prep.grid?.bpm).toBe(126)
  })
})

function analysisOf(recordId: string): RecordAnalysis {
  return {
    version: ANALYSIS_VERSION,
    recordId,
    gridKey: '126:0.1',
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
