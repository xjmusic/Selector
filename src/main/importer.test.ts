import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportProgress, ImportSkipReason } from '@shared/types'
import { Importer, articleFor, contentKeyOf } from './importer'
import { LibraryStore } from './store/LibraryStore'
import { seratoBeatGrid, seratoMarkers2, wavWithSerato } from '@shared/testing/seratoFixtures'

/** File-name endings whose sniff is held back this many ms, to make the workers finish out of file order. */
const slowSniff = vi.hoisted(() => new Map<string, number>())
vi.mock('./store/audioTags', async (importOriginal) => {
  const real = await importOriginal<typeof import('./store/audioTags')>()
  return {
    ...real,
    sniffAudio: async (path: string) => {
      const delay = [...slowSniff].find(([ending]) => path.endsWith(ending))?.[1]
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      return real.sniffAudio(path)
    },
  }
})

let root: string
let library: LibraryStore
let importer: Importer
const progress: ImportProgress[] = []

const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const text = (value: string): number[] => [...value].map((c) => c.charCodeAt(0))

/** A structurally real WAV whose samples (and so its content key) depend on `seed`; an optional LIST/INFO title. */
function wav(seed: number, title?: string): Buffer {
  const chunk = (id: string, body: number[]): number[] => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])]
  const fmt = chunk('fmt ', [1, 0, 1, 0, ...le32(8000), ...le32(16000), 2, 0, 16, 0])
  const data = chunk('data', Array.from({ length: 2000 }, (_, i) => (i * 7 + seed * 13) & 255))
  const info = title ? chunk('LIST', [...text('INFO'), ...chunk('INAM', [...text(title), 0]), ...chunk('IART', [...text('Tagged Artist'), 0])]) : []
  const body = [...text('WAVE'), ...fmt, ...data, ...info]
  return Buffer.from([...text('RIFF'), ...le32(body.length), ...body])
}

/** The same WAV with an `id3 ` chunk holding what Serato DJ writes: a beat grid, two cues and a loop. */
function wavFromSerato(seed: number): Buffer {
  return Buffer.from(
    wavWithSerato(wav(seed), {
      'Serato BeatGrid': seratoBeatGrid({ sec: 0.37, bpm: 126 }),
      'Serato Markers2': seratoMarkers2([{ index: 0, ms: 370 }, { index: 1, ms: 61_325, name: 'Drop' }], [{ index: 0, startMs: 30_847, endMs: 38_467 }]),
    }),
  )
}

/** An .m4a whose only track is Apple Lossless. */
function alac(): Buffer {
  const atom = (type: string, body: number[]): number[] => [...be32(body.length + 8), ...text(type), ...body]
  const stsd = atom('stsd', [...be32(0), ...be32(1), ...be32(36), ...text('alac'), ...new Array<number>(28).fill(0)])
  const hdlr = atom('hdlr', [...be32(0), ...be32(0), ...text('soun'), ...new Array<number>(13).fill(0)])
  const moov = atom('moov', atom('trak', atom('mdia', [...hdlr, ...atom('minf', atom('stbl', stsd))])))
  return Buffer.from([...atom('ftyp', [...text('M4A '), ...be32(0)]), ...moov, ...atom('mdat', new Array<number>(64).fill(1))])
}

function put(relative: string, content: Buffer | string): string {
  const path = join(root, 'music', relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

const reasons = (skipped: { reason: ImportSkipReason }[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const skip of skipped) counts[skip.reason] = (counts[skip.reason] ?? 0) + 1
  return counts
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'selector-importer-test-'))
  library = await LibraryStore.open(join(root, 'library'))
  progress.length = 0
  importer = new Importer(library, (event) => void progress.push(event))
})

afterEach(async () => {
  await library.flush()
  rmSync(root, { recursive: true, force: true })
})

describe('Importer', () => {
  it('imports a folder tree into a playlist named after the folder, skipping junk with reasons', async () => {
    put('Crate/House/01 - Dj Fixture - Night Drive.wav', wav(1))
    put('Crate/House/cover.jpg', 'jpeg')
    put('Crate/House/.DS_Store', 'x')
    put('Crate/Techno/Deep/Tagged.wav', wav(2, 'Title From Tags'))
    put('Crate/Techno/Thumbs.db', 'x')
    put('Crate/Techno/notes.txt', 'x')
    put('Crate/New/zero byte download.mp3', '')
    put('Crate/New/corrupt - really text.mp3', '<html>403 Forbidden</html>'.repeat(100))
    put('Crate/New/lossless.m4a', alac())
    put('Crate/set.m3u', '#EXTM3U')

    const result = await importer.run([join(root, 'music', 'Crate')], { importId: 'a' })

    expect(result.cancelled).toBe(false)
    expect(result.imported).toHaveLength(2)
    // Dot-files and the OS's own droppings are not worth a line; everything a human put there is accounted for.
    expect(reasons(result.skipped)).toEqual({ 'not-audio': 3, empty: 1, damaged: 1, unsupported: 1 })
    expect(result.skipped.find((skip) => skip.reason === 'unsupported')?.detail).toMatch(/Apple Lossless/)
    expect(result.skipped.find((skip) => skip.reason === 'damaged')?.detail).toMatch(/cannot be read as audio/)

    const snapshot = library.snapshot()
    expect(snapshot.playlists.map((p) => p.name)).toEqual(['Crate'])
    expect(result.playlistIds).toEqual([snapshot.playlists[0].id])
    expect(snapshot.playlists[0].recordIds).toEqual(result.imported)
    const [first, second] = snapshot.records
    // File name fallback (track number stripped) and tags, in the order the folder lists them.
    expect(first).toMatchObject({ title: 'Night Drive', artists: ['Dj Fixture'] })
    expect(second).toMatchObject({ title: 'Title From Tags', artists: ['Tagged Artist'] })
    expect(first.audio?.contentKey).toMatch(/^\d+:[0-9a-f]{40}$/)
    expect(first.sources[0].playlistIds).toEqual([snapshot.playlists[0].id])
    // The original is copied, not moved.
    expect(existsSync(join(root, 'music', 'Crate/House/01 - Dj Fixture - Night Drive.wav'))).toBe(true)
    expect(readFileSync(library.audioPathOf(first.id) as string)).toEqual(wav(1))

    expect(progress[0]).toMatchObject({ importId: 'a', stage: 'scanning' })
    // The empty file never reached the copying stage: the scan had already set it aside.
    expect(progress.at(-1)).toMatchObject({ importId: 'a', stage: 'done', done: 4, total: 4 })
  })

  it('puts loose files into "Imports", or into the playlist it is given', async () => {
    const loose = put('a.wav', wav(1))
    const first = await importer.run([loose], { importId: 'a' })
    expect(library.getPlaylist(first.playlistIds[0])?.name).toBe('Imports')

    const mine = await library.createLocalPlaylist('Friday')
    put('Folder/b.wav', wav(2))
    const second = await importer.run([join(root, 'music', 'Folder')], { importId: 'b', playlistId: mine.id })
    expect(second.playlistIds).toEqual([mine.id])
    expect(library.snapshot().playlists.map((p) => p.name).sort()).toEqual(['Friday', 'Imports'])
  })

  it('leaves no playlist behind when nothing could be imported', async () => {
    put('Bad/zero.mp3', '')
    put('Bad/text.mp3', 'not audio at all')
    const result = await importer.run([join(root, 'music', 'Bad')], { importId: 'a' })
    expect(result.imported).toEqual([])
    expect(reasons(result.skipped)).toEqual({ empty: 1, damaged: 1 })
    expect(library.snapshot().playlists).toEqual([])
    expect(readdirSync(join(root, 'library', 'records'))).toEqual([])
  })

  it('does not copy a file that is already in the library, and says so', async () => {
    const original = put('a.wav', wav(1))
    const first = await importer.run([original], { importId: 'a' })
    // The same bytes under another name, twice over, plus one new file.
    put('Again/renamed copy.wav', wav(1))
    put('Again/second copy.wav', wav(1))
    put('Again/new.wav', wav(2))
    const second = await importer.run([join(root, 'music', 'Again')], { importId: 'b' })

    expect(second.imported).toHaveLength(1)
    expect(reasons(second.skipped)).toEqual({ duplicate: 2 })
    expect(second.alreadyInLibrary).toEqual([first.imported[0], first.imported[0]])
    // Which record it matched is named: a renamed copy does not say so by its file name.
    const title = library.getRecord(first.imported[0])?.title ?? ''
    expect(second.skipped.map((s) => s.detail)).toEqual([expect.stringContaining(`Same audio as "${title}"`), expect.stringContaining(`Same audio as "${title}"`)])
    expect(library.snapshot().records).toHaveLength(2)
    // The record that was already there now also sits in the folder's playlist.
    const again = library.snapshot().playlists.find((p) => p.name === 'Again')
    expect(again?.recordIds).toEqual([second.imported[0], first.imported[0]])
  })

  it('imports one copy of a file that is in the batch twice', async () => {
    put('Twice/a.wav', wav(5))
    put('Twice/sub/b.wav', wav(5))
    const result = await importer.run([join(root, 'music', 'Twice')], { importId: 'a' })
    expect(result.imported).toHaveLength(1)
    expect(reasons(result.skipped)).toEqual({ duplicate: 1 })
    expect(readdirSync(join(root, 'library', 'records'))).toHaveLength(1)
  })

  it('keeps the first copy in folder order, however late it is read', async () => {
    put('Twice/01 - Artist - First.wav', wav(5))
    put('Twice/02 - Artist - Middle.wav', wav(6))
    put('Twice/sub/later copy.wav', wav(5))
    slowSniff.set('First.wav', 80)
    try {
      const result = await importer.run([join(root, 'music', 'Twice')], { importId: 'a' })
      expect(result.imported).toHaveLength(2)
      expect(result.skipped).toEqual([expect.objectContaining({ name: 'later copy.wav', reason: 'duplicate' })])
      const playlist = library.snapshot().playlists[0]
      const titles = playlist.recordIds.map((id) => library.snapshot().records.find((r) => r.id === id)?.title)
      expect(titles).toEqual(['First', 'Middle'])
    } finally {
      slowSniff.clear()
    }
  })

  it('keeps the first copy in folder order when a file between them is skipped early', async () => {
    // The smoke test's crate (scripts/smoke.mjs), which failed now and then on Windows: a damaged file between the
    // first copy and the later one gives up before it ever waits for its turn. It must still not let the files after it
    // claim content ahead of the files before it.
    put('Crate/01 - Smoke Artist - First Tune.wav', wav(5))
    put('Crate/really a web page.mp3', '<html><body>403 Forbidden</body></html>'.repeat(50))
    put('Crate/tagged.wav', wav(6, 'Title From The Tag'))
    put('Crate/sub/the same file again.wav', wav(5))
    slowSniff.set('First Tune.wav', 80)
    try {
      const result = await importer.run([join(root, 'music', 'Crate')], { importId: 'a' })
      expect(result.imported).toHaveLength(2)
      expect(reasons(result.skipped)).toEqual({ damaged: 1, duplicate: 1 })
      expect(result.skipped.find((skip) => skip.reason === 'duplicate')?.name).toBe('the same file again.wav')
      const playlist = library.snapshot().playlists[0]
      const titles = playlist.recordIds.map((id) => library.snapshot().records.find((r) => r.id === id)?.title)
      expect(titles).toEqual(['First Tune', 'Title From The Tag'])
    } finally {
      slowSniff.clear()
    }
  })

  it('recognises a file imported before content keys were stored', async () => {
    const playlist = await library.createLocalPlaylist('Old')
    const source = put('old.wav', wav(3))
    const [legacy] = await library.importFiles(playlist.id, [source])
    expect(legacy.audio?.contentKey).toBeUndefined()
    const result = await importer.run([source], { importId: 'a' })
    expect(result.imported).toEqual([])
    expect(result.alreadyInLibrary).toEqual([legacy.id])
  })

  it('keeps the beat grid, cues and loops Serato wrote into the file, and they survive a restart', async () => {
    const source = put('Crate/played out.wav', wavFromSerato(4))
    const result = await importer.run([join(root, 'music', 'Crate')], { importId: 'a' })
    const expected = {
      bpm: 126,
      beatSec: 0.37,
      gridMarkers: 1,
      cues: [
        { index: 0, sec: 0.37 },
        { index: 1, sec: 61.325, name: 'Drop' },
      ],
      loops: [{ index: 0, startSec: 30.847, endSec: 38.467 }],
    }
    expect(library.getRecord(result.imported[0])?.serato).toEqual(expected)
    await library.flush()
    const reopened = await LibraryStore.open(join(root, 'library'))
    expect(reopened.getRecord(result.imported[0])?.serato).toEqual(expected)
    await reopened.flush()
    // A file without them has no such field.
    const plain = await importer.run([put('plain.wav', wav(5))], { importId: 'b' })
    expect(library.getRecord(plain.imported[0])?.serato).toBeUndefined()
    expect(source).toBeTruthy()
  })

  it('gives a record that was imported before Serato data was read its cues when the file is imported again', async () => {
    const playlist = await library.createLocalPlaylist('Old')
    const source = put('old serato.wav', wavFromSerato(6))
    const [legacy] = await library.importFiles(playlist.id, [source])
    expect(legacy.serato).toBeUndefined()
    const result = await importer.run([source], { importId: 'a' })
    expect(result.imported).toEqual([])
    expect(result.alreadyInLibrary).toEqual([legacy.id])
    expect(library.getRecord(legacy.id)?.serato?.cues.map((cue) => cue.sec)).toEqual([0.37, 61.325])
    // Replacing the audio forgets them: they described the old file.
    await library.attachAudio(legacy.id, put('other.wav', wav(7)))
    expect(library.getRecord(legacy.id)?.serato).toBeUndefined()
  })

  it('stores embedded cover art beside the audio and points the record at it', async () => {
    // An ID3v2.3 tag with one APIC frame, in front of a WAV (the tag reader finds ID3 first whatever follows).
    const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 16, ...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
    const apic = [0, ...text('image/jpeg'), 0, 3, 0, ...jpeg]
    const frames = [...text('APIC'), ...be32(apic.length), 0, 0, ...apic, ...text('TBPM'), ...be32(4), 0, 0, 0, ...text('128')]
    const mp3Frames = Array.from({ length: 3 }, () => [0xff, 0xfb, 0x90, 0x00, ...new Array<number>(413).fill(0)]).flat()
    const file = put('art.mp3', Buffer.from([...text('ID3'), 3, 0, 0, 0, 0, (frames.length >> 7) & 0x7f, frames.length & 0x7f, ...frames, ...mp3Frames]))

    const result = await importer.run([file], { importId: 'a' })
    const record = library.getRecord(result.imported[0])
    expect(record?.artworkFile).toBe('cover.jpg')
    expect(record?.artworkUrl).toMatch(new RegExp(`^selector-media://art/${record?.id}\\?v=`))
    expect(record?.tagHints).toEqual({ bpm: 128 })
    expect([...readFileSync(library.artworkPathOf(result.imported[0]) as string)]).toEqual(jpeg)

    // Replacing the audio removes what came from the old file.
    await library.attachAudio(result.imported[0], put('other.wav', wav(9)))
    const replaced = library.getRecord(result.imported[0])
    expect(replaced?.artworkFile).toBeUndefined()
    expect(replaced?.artworkUrl).toBeUndefined()
    expect(replaced?.tagHints).toBeUndefined()
    expect(library.artworkPathOf(result.imported[0])).toBeNull()
  })

  it('commits a large folder in a few writes, in folder order', async () => {
    for (let i = 0; i < 120; i++) put(`Big/${String(i).padStart(3, '0')}.wav`, wav(i))
    let writes = 0
    library.on('changed', () => writes++)
    const result = await importer.run([join(root, 'music', 'Big')], { importId: 'a' })
    expect(result.imported).toHaveLength(120)
    // 25 to a write, plus the odd early one when the disk is slow: nowhere near one write per file.
    expect(writes).toBeLessThanOrEqual(30)
    const titles = library.snapshot().playlists[0].recordIds.map((id) => library.getRecord(id)?.title)
    expect(titles).toEqual(Array.from({ length: 120 }, (_, i) => String(i).padStart(3, '0')))
  })

  it('keeps what was copied when cancelled, and reports the rest as one line', async () => {
    const count = 300
    for (let i = 0; i < count; i++) put(`Big/${String(i).padStart(3, '0')}.wav`, wav(i))
    // Cancelled as soon as the first batch is in the library, as a human would on seeing the first rows.
    library.once('changed', () => importer.cancel('a'))
    const result = await importer.run([join(root, 'music', 'Big')], { importId: 'a' })
    expect(result.cancelled).toBe(true)
    expect(result.imported.length).toBeGreaterThan(0)
    expect(result.imported.length).toBeLessThan(count)
    const cancelled = result.skipped.filter((skip) => skip.reason === 'cancelled')
    expect(cancelled).toHaveLength(1)
    expect(cancelled[0].count).toBe(count - result.imported.length)
    expect(progress.at(-1)?.stage).toBe('cancelled')
    // Every folder under records/ belongs to a record: nothing half-copied is left.
    expect(readdirSync(join(root, 'library', 'records')).sort()).toEqual([...result.imported].sort())
  })

  it('never walks into the library itself', async () => {
    const first = await importer.run([put('a.wav', wav(1))], { importId: 'a' })
    expect(first.imported).toHaveLength(1)
    const again = await importer.run([join(root, 'library')], { importId: 'b' })
    expect(again.imported).toEqual([])
    expect(again.alreadyInLibrary).toEqual([])
  })

  it('refuses relative paths and a second import under the same id', async () => {
    expect(() => importer.run(['relative/a.wav'], { importId: 'a' })).toThrow(/absolute/)
    const running = importer.run([put('a.wav', wav(1))], { importId: 'same' })
    expect(() => importer.run([], { importId: 'same' })).toThrow(/already running/)
    await running
  })
})

describe('contentKeyOf', () => {
  it('depends on size and on both ends of the file', async () => {
    const big = (edit: (bytes: Buffer) => void): string => {
      const bytes = Buffer.alloc(700 * 1024, 7)
      edit(bytes)
      return put(`k${Math.random()}.bin`, bytes)
    }
    const key = async (path: string): Promise<string> => contentKeyOf(path, readFileSync(path).length)
    const plain = await key(big(() => undefined))
    expect(await key(big(() => undefined))).toBe(plain)
    expect(await key(big((b) => void (b[10] = 1)))).not.toBe(plain)
    expect(await key(big((b) => void (b[b.length - 10] = 1)))).not.toBe(plain)
    // The middle is not read: that is the price of not hashing gigabytes, and why the key never justifies a delete.
    expect(await key(big((b) => void (b[350 * 1024] = 1)))).toBe(plain)
  })
})

describe('articleFor', () => {
  it('reads format names as they are said', () => {
    expect(['MP3', 'm4a', 'AAC', 'AIFF', 'OGG'].map(articleFor)).toEqual(['an', 'an', 'an', 'an', 'an'])
    expect(['FLAC', 'wav'].map(articleFor)).toEqual(['a', 'a'])
  })
})
