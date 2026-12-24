import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AcquireStatus } from '@shared/types'
import { LibraryStore } from '../../store/LibraryStore'
import { listKeptDownloads } from '../../store/keptDownloads'
import { DownloadCapture, type DownloadLike } from './capture'

type DoneState = 'completed' | 'cancelled' | 'interrupted'

/** Stands in for Electron's DownloadItem; the test plays the part of the network. */
class FakeDownload implements DownloadLike {
  savePath: string | null = null
  received = 0
  cancelled = false
  private updated: ((event: unknown, state: 'progressing' | 'interrupted') => void)[] = []
  private done: ((event: unknown, state: DoneState) => void)[] = []

  constructor(
    private readonly fileName: string,
    private readonly total = 1000,
    private readonly content: Buffer = Buffer.alloc(64, 2),
  ) {}

  getFilename(): string {
    return this.fileName
  }
  getTotalBytes(): number {
    return this.total
  }
  getReceivedBytes(): number {
    return this.received
  }
  setSavePath(path: string): void {
    this.savePath = path
  }
  cancel(): void {
    this.cancelled = true
    this.finish('cancelled')
  }
  on(_event: 'updated', listener: (event: unknown, state: 'progressing' | 'interrupted') => void): void {
    this.updated.push(listener)
  }
  once(_event: 'done', listener: (event: unknown, state: DoneState) => void): void {
    this.done.push(listener)
  }

  progressTo(bytes: number): void {
    this.received = bytes
    // A partial file exists on disk while downloading, as with the real thing.
    if (this.savePath) writeFileSync(this.savePath, Buffer.alloc(8, 1))
    for (const listener of this.updated) listener({}, 'progressing')
  }
  finish(state: DoneState): void {
    if (state === 'completed' && this.savePath) writeFileSync(this.savePath, this.content)
    for (const listener of this.done.splice(0)) listener({}, state)
  }
}

let root: string
let tempDir: string
let library: LibraryStore
let statuses: AcquireStatus[]
let notices: string[]
let windowOpen: boolean
let capture: DownloadCapture
let recordA: string
let recordB: string

const stages = (): string[] => statuses.map((s) => `${s.recordId === recordA ? 'A' : 'B'}:${s.stage}`)
const downloadsDir = (): string => join(library.libraryDir, 'downloads')

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'selector-capture-test-'))
  tempDir = join(root, 'userData', 'beatport-downloads')
  mkdirSync(tempDir, { recursive: true })
  library = await LibraryStore.open(join(root, 'library'))
  const playlist = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'p', name: 'P' })
  await library.mergePlaylistTracks(playlist.id, [
    { provider: 'spotify', trackId: 'a', title: 'Glue', artists: ['Bicep'] },
    { provider: 'spotify', trackId: 'b', title: 'Opus', artists: ['Eric Prydz'] },
  ])
  ;[recordA, recordB] = library.snapshot().records.map((r) => r.id) as [string, string]
  statuses = []
  notices = []
  windowOpen = true
  capture = new DownloadCapture({
    tempDir,
    downloadsDir,
    attach: (recordId, tempPath, info) => library.attachDownloadedAudio(recordId, tempPath, info),
    emit: (status) => void statuses.push(status),
    windowOpen: () => windowOpen,
    describe: (recordId) => library.getRecord(recordId),
    wanted: () => library.snapshot().records.filter((record) => !record.audio),
    notice: (message) => void notices.push(message),
    rescueDir: join(root, 'userData', 'beatport-kept'),
  })
})

afterEach(async () => {
  await capture.settled()
  await library.flush()
  rmSync(root, { recursive: true, force: true })
})

describe('DownloadCapture', () => {
  it('walks searching → awaiting-purchase → downloading → imported and attaches the audio', async () => {
    capture.arm(recordA)
    capture.pageReady()
    const item = new FakeDownload('Bicep - Glue (Original Mix).mp3')
    expect(capture.handleDownload(item, 'https://www.beatport.com/library/downloads')).toBe(true)
    expect(item.savePath?.startsWith(tempDir)).toBe(true)
    item.progressTo(250)
    item.progressTo(255) // same whole percent: no extra event
    item.progressTo(500)
    item.finish('completed')
    await capture.settled()

    expect(stages()).toEqual(['A:searching', 'A:awaiting-purchase', 'A:downloading', 'A:downloading', 'A:downloading', 'A:imported'])
    expect(statuses.filter((s) => s.stage === 'downloading').map((s) => s.progress)).toEqual([0, 0.25, 0.5])
    expect(statuses.at(-1)).toMatchObject({ stage: 'imported', progress: 1 })

    const record = library.getRecord(recordA)!
    expect(record.audio).toMatchObject({
      fileName: 'Bicep - Glue (Original Mix).mp3',
      format: 'mp3',
      origin: 'beatport',
      beatportUrl: 'https://www.beatport.com/library/downloads',
      sizeBytes: 64,
    })
    expect(existsSync(library.audioPathOf(recordA)!)).toBe(true)
    expect(readdirSync(tempDir)).toEqual([])
    expect(capture.armedRecordId).toBeNull()
  })

  it('leaves downloads alone when nothing is armed', () => {
    const item = new FakeDownload('stray.mp3')
    expect(capture.handleDownload(item)).toBe(false)
    expect(item.savePath).toBeNull()
    expect(statuses).toEqual([])
  })

  it('captures only the first download of an armed record', async () => {
    capture.arm(recordA)
    const first = new FakeDownload('Glue one.wav')
    const second = new FakeDownload('two.wav')
    expect(capture.handleDownload(first)).toBe(true)
    expect(capture.handleDownload(second)).toBe(false)
    expect(second.savePath).toBeNull()
    first.finish('completed')
    await capture.settled()
    expect(library.getRecord(recordA)?.audio?.fileName).toBe('Glue one.wav')
    // Capture is one-shot: a later download is not attached to anything.
    expect(capture.handleDownload(new FakeDownload('three.wav'))).toBe(false)
  })

  it('arming another record cancels the previous one', () => {
    capture.arm(recordA)
    capture.pageReady()
    capture.arm(recordB)
    expect(stages()).toEqual(['A:searching', 'A:awaiting-purchase', 'A:cancelled', 'B:searching'])
    expect(capture.armedRecordId).toBe(recordB)
  })

  it('arming another record mid-download cancels that download and deletes the partial file', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('partial.flac')
    capture.handleDownload(item)
    item.progressTo(100)
    expect(existsSync(item.savePath!)).toBe(true)
    capture.arm(recordB)
    await capture.settled()
    expect(item.cancelled).toBe(true)
    expect(existsSync(item.savePath!)).toBe(false)
    expect(library.getRecord(recordA)?.audio).toBeUndefined()
    expect(stages().slice(-2)).toEqual(['A:cancelled', 'B:searching'])
  })

  it('re-arming the same record restarts the search but never interrupts its download', () => {
    capture.arm(recordA)
    capture.pageReady()
    capture.arm(recordA)
    expect(stages()).toEqual(['A:searching', 'A:awaiting-purchase', 'A:searching'])
    const item = new FakeDownload('x.mp3')
    capture.handleDownload(item)
    statuses.length = 0
    capture.arm(recordA)
    expect(statuses).toEqual([])
    expect(item.cancelled).toBe(false)
    expect(capture.busy).toBe(true)
    capture.cancel(recordA)
  })

  it('cancel disarms, and ignores records that are not armed', () => {
    capture.arm(recordA)
    capture.cancel(recordB)
    expect(capture.armedRecordId).toBe(recordA)
    capture.cancel(recordA)
    expect(stages()).toEqual(['A:searching', 'A:cancelled'])
    expect(capture.armedRecordId).toBeNull()
    expect(capture.handleDownload(new FakeDownload('late.mp3'))).toBe(false)
    capture.cancel(recordA)
    expect(statuses).toHaveLength(2)
  })

  it('closing the window while waiting cancels', () => {
    capture.arm(recordA)
    capture.pageReady()
    windowOpen = false
    capture.windowClosed()
    expect(stages().at(-1)).toBe('A:cancelled')
    expect(statuses.at(-1)?.message).toMatch(/window was closed/)
    capture.windowClosed()
    expect(statuses).toHaveLength(3)
  })

  it('closing the window mid-download lets the download finish and import', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('Bicep - Glue.aiff')
    capture.handleDownload(item)
    windowOpen = false
    capture.windowClosed()
    expect(item.cancelled).toBe(false)
    item.finish('completed')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:imported')
    expect(library.getRecord(recordA)?.audio?.format).toBe('aiff')
  })

  it('an interrupted download goes back to awaiting-purchase while the window is open', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('Glue.mp3')
    capture.handleDownload(item)
    item.progressTo(300)
    item.finish('interrupted')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:awaiting-purchase')
    expect(readdirSync(tempDir)).toEqual([])
    // Still armed: the retry is captured.
    const retry = new FakeDownload('Glue.mp3')
    expect(capture.handleDownload(retry)).toBe(true)
    retry.finish('completed')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:imported')
  })

  it('an interrupted download with the window gone is an error', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('track.mp3')
    capture.handleDownload(item)
    windowOpen = false
    item.finish('interrupted')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:error')
    expect(capture.armedRecordId).toBeNull()
  })

  it('keeps a zip in the library downloads folder and asks for a manual attach', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('Beatport Order 123.zip')
    capture.handleDownload(item)
    item.finish('completed')
    await capture.settled()
    const kept = join(downloadsDir(), 'Beatport Order 123.zip')
    expect(existsSync(kept)).toBe(true)
    expect(statuses.at(-1)).toMatchObject({ recordId: recordA, stage: 'error' })
    expect(statuses.at(-1)?.message).toContain('zip archive')
    expect(statuses.at(-1)?.message).toContain(kept)
    expect(statuses.at(-1)?.message).toMatch(/attach .* manually/)
    expect(statuses.at(-1)?.filePath).toBe(kept)
    expect(library.getRecord(recordA)?.audio).toBeUndefined()
    expect(readdirSync(tempDir)).toEqual([])
    expect(capture.armedRecordId).toBeNull()
  })

  it('does not overwrite an earlier kept file of the same name', async () => {
    mkdirSync(downloadsDir(), { recursive: true })
    writeFileSync(join(downloadsDir(), 'order.zip'), 'first')
    capture.arm(recordA)
    const item = new FakeDownload('order.zip')
    capture.handleDownload(item)
    item.finish('completed')
    await capture.settled()
    expect(readFileSync(join(downloadsDir(), 'order.zip'), 'utf8')).toBe('first')
    expect(existsSync(join(downloadsDir(), 'order (2).zip'))).toBe(true)
    expect(statuses.at(-1)?.filePath).toBe(join(downloadsDir(), 'order (2).zip'))
  })

  it('keeps unknown file types, and unsafe names cannot escape the folders', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('..\\..\\evil:name?.exe')
    capture.handleDownload(item)
    expect(item.savePath?.startsWith(tempDir)).toBe(true)
    item.finish('completed')
    await capture.settled()
    expect(readdirSync(downloadsDir()).sort()).toEqual(['evil_name_.exe', 'evil_name_.exe.kept.json'])
    expect(statuses.at(-1)?.message).toContain('not an audio file')
  })

  it('notes beside every kept file which record it was for, so the offer survives a restart', async () => {
    capture.arm(recordA)
    const zip = new FakeDownload('order.zip')
    capture.handleDownload(zip)
    zip.finish('completed')
    await capture.settled()
    // A second purchase that fails to attach because its record is gone by then.
    capture.arm(recordB)
    const audio = new FakeDownload('track.mp3')
    capture.handleDownload(audio)
    await library.deleteRecord(recordB)
    audio.finish('completed')
    await capture.settled()

    const kept = await listKeptDownloads(library.libraryDir)
    expect(kept.map((k) => [k.recordId, k.filePath])).toEqual([
      [recordA, join(downloadsDir(), 'order.zip')],
      [recordB, join(downloadsDir(), 'track.mp3')],
    ])
    expect(kept[0].message).toBe(statuses.find((s) => s.recordId === recordA && s.stage === 'error')?.message)
    expect(Number.isNaN(Date.parse(kept[0].keptAt))).toBe(false)
  })

  it('a download named like a note is kept under another name', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('sneaky.mp3.kept.json')
    capture.handleDownload(item)
    item.finish('completed')
    await capture.settled()
    expect(readdirSync(downloadsDir()).sort()).toEqual(['sneaky.mp3.kept.json.download', 'sneaky.mp3.kept.json.download.kept.json'])
    expect((await listKeptDownloads(library.libraryDir)).map((k) => k.filePath)).toEqual([join(downloadsDir(), 'sneaky.mp3.kept.json.download')])
  })

  it('keeps the file when the record vanished before the download finished', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('orphan.mp3')
    capture.handleDownload(item)
    await library.deleteRecord(recordA)
    item.finish('completed')
    await capture.settled()
    expect(statuses.at(-1)?.stage).toBe('error')
    expect(statuses.at(-1)?.message).toContain('could not be attached')
    expect(existsSync(join(downloadsDir(), 'orphan.mp3'))).toBe(true)
    // the kept file is named in the status so the library screen can attach it to another record in one click
    expect(statuses.at(-1)?.filePath).toBe(join(downloadsDir(), 'orphan.mp3'))
    const playlist = await library.createLocalPlaylist('Rescue')
    const [other] = await library.importFiles(playlist.id, [join(downloadsDir(), 'orphan.mp3')])
    expect(other.audio?.fileName).toBe('orphan.mp3')
  })

  it('does not attach a download whose name belongs to another track: it is kept for a one-click attach', async () => {
    // Record A already has audio, analysed and confirmed; a wrong attach would replace it and reset all of that.
    const source = join(root, 'Bicep - Glue.wav')
    writeFileSync(source, Buffer.alloc(32, 7))
    const before = await library.attachAudio(recordA, source)

    capture.arm(recordA)
    capture.pageReady()
    // The first row of the downloads page was another purchase from the same cart.
    const item = new FakeDownload('Daft Punk - Around The World (Original Mix).mp3')
    expect(capture.handleDownload(item)).toBe(true)
    item.finish('completed')
    await capture.settled()

    const kept = join(downloadsDir(), 'Daft Punk - Around The World (Original Mix).mp3')
    expect(statuses.at(-1)).toMatchObject({ recordId: recordA, stage: 'error', filePath: kept })
    expect(statuses.at(-1)?.message).toContain('does not look like "Glue"')
    expect(existsSync(kept)).toBe(true)
    expect(library.getRecord(recordA)?.audio).toEqual(before.audio)
    expect(await listKeptDownloads(library.libraryDir)).toMatchObject([{ recordId: recordA, filePath: kept }])
    expect(readdirSync(tempDir)).toEqual([])
    expect(capture.armedRecordId).toBeNull()
  })

  it('attaches a download that names the record by title or by artist only', async () => {
    capture.arm(recordA)
    const byArtist = new FakeDownload('12345678_BICEP_original_mix.mp3')
    capture.handleDownload(byArtist)
    byArtist.finish('completed')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:imported')

    capture.arm(recordB)
    const byTitle = new FakeDownload('opus.wav')
    capture.handleDownload(byTitle)
    byTitle.finish('completed')
    await capture.settled()
    expect(stages().at(-1)).toBe('B:imported')
  })

  it('moves a download that fits nowhere in the library to a folder the next start does not empty', async () => {
    // The library drive is gone: the attach fails, and so does keeping the file in <library>/downloads.
    const blocked = join(root, 'not-a-folder')
    writeFileSync(blocked, 'x')
    const rescueDir = join(root, 'userData', 'beatport-kept')
    capture = new DownloadCapture({
      tempDir,
      downloadsDir: () => join(blocked, 'downloads'),
      attach: async () => {
        throw new Error('ENOSPC: no space left on device')
      },
      emit: (status) => void statuses.push(status),
      windowOpen: () => windowOpen,
      describe: (recordId) => library.getRecord(recordId),
    wanted: () => library.snapshot().records.filter((record) => !record.audio),
    notice: (message) => void notices.push(message),
      rescueDir,
    })
    capture.arm(recordA)
    const item = new FakeDownload('Bicep - Glue.mp3')
    capture.handleDownload(item)
    item.finish('completed')
    await capture.settled()

    const rescued = join(rescueDir, 'Bicep - Glue.mp3')
    expect(statuses.at(-1)).toMatchObject({ recordId: recordA, stage: 'error' })
    expect(statuses.at(-1)?.message).toContain(rescued)
    expect(statuses.at(-1)?.message).not.toContain(tempDir)
    expect(readFileSync(rescued).length).toBe(64)
    // Nothing of a finished download stays where the start-up clean-up would delete it.
    expect(readdirSync(tempDir)).toEqual([])
  })

  it('says so when the download cannot even be moved to the rescue folder', async () => {
    const blocked = join(root, 'not-a-folder')
    writeFileSync(blocked, 'x')
    capture = new DownloadCapture({
      tempDir,
      downloadsDir: () => join(blocked, 'downloads'),
      attach: async () => {
        throw new Error('gone')
      },
      emit: (status) => void statuses.push(status),
      windowOpen: () => windowOpen,
      describe: (recordId) => library.getRecord(recordId),
    wanted: () => library.snapshot().records.filter((record) => !record.audio),
    notice: (message) => void notices.push(message),
      rescueDir: join(blocked, 'beatport-kept'),
    })
    capture.arm(recordA)
    const item = new FakeDownload('Bicep - Glue.mp3')
    capture.handleDownload(item)
    item.finish('completed')
    await capture.settled()
    expect(statuses.at(-1)?.message).toContain(item.savePath)
    expect(statuses.at(-1)?.message).toContain('until XJ Selector is next started')
    expect(existsSync(item.savePath!)).toBe(true)
  })


  it('cancel during the import is ignored: the purchase is already being stored', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('Glue.mp3')
    capture.handleDownload(item)
    item.finish('completed')
    capture.cancel(recordA)
    await capture.settled()
    expect(stages().at(-1)).toBe('A:imported')
  })

  it('reports a search page that could not be loaded', () => {
    capture.arm(recordA)
    capture.searchFailed('Beatport could not be loaded (ERR_INTERNET_DISCONNECTED).')
    expect(statuses.at(-1)).toEqual({ recordId: recordA, stage: 'error', message: 'Beatport could not be loaded (ERR_INTERNET_DISCONNECTED).' })
    expect(capture.armedRecordId).toBeNull()
    // Only the initial search counts; a later sub-page failing is not the capture's business.
    capture.arm(recordB)
    capture.pageReady()
    capture.searchFailed('x')
    expect(capture.armedRecordId).toBe(recordB)
  })
  describe('downloads nobody pointed at', () => {
    it('attaches a download to the record its name matches, with nothing armed', async () => {
      const item = new FakeDownload('Eric Prydz - Opus (Original Mix).mp3')
      expect(capture.handleDownload(item, 'https://www.beatport.com/library/downloads')).toBe(true)
      item.progressTo(500)
      item.finish('completed')
      await capture.settled()
      expect(stages()).toEqual(['B:downloading', 'B:downloading', 'B:imported'])
      expect(library.getRecord(recordB)?.audio).toMatchObject({ fileName: 'Eric Prydz - Opus (Original Mix).mp3', origin: 'beatport' })
      expect(readdirSync(tempDir)).toEqual([])
    })

    it('takes a whole cart at once, each file to its own record', async () => {
      const glue = new FakeDownload('Bicep - Glue (Original Mix).mp3')
      const opus = new FakeDownload('Eric Prydz - Opus (Original Mix).mp3')
      expect(capture.handleDownload(glue)).toBe(true)
      expect(capture.handleDownload(opus)).toBe(true)
      // A second copy of a track already on its way is not captured twice.
      expect(capture.handleDownload(new FakeDownload('Bicep - Glue (Original Mix).mp3'))).toBe(false)
      opus.finish('completed')
      glue.finish('completed')
      await capture.settled()
      expect(library.getRecord(recordA)?.audio?.fileName).toBe('Bicep - Glue (Original Mix).mp3')
      expect(library.getRecord(recordB)?.audio?.fileName).toBe('Eric Prydz - Opus (Original Mix).mp3')
    })

    it('gives another purchase to its own record and keeps the armed record waiting for its own', async () => {
      capture.arm(recordA)
      capture.pageReady()
      const opus = new FakeDownload('Eric Prydz - Opus (Original Mix).mp3')
      expect(capture.handleDownload(opus)).toBe(true)
      opus.finish('completed')
      await capture.settled()
      expect(library.getRecord(recordB)?.audio).toBeDefined()
      expect(capture.armedRecordId).toBe(recordA)

      const glue = new FakeDownload('Bicep - Glue (Original Mix).mp3')
      expect(capture.handleDownload(glue)).toBe(true)
      glue.finish('completed')
      await capture.settled()
      expect(stages()).toEqual(['A:searching', 'A:awaiting-purchase', 'B:downloading', 'B:imported', 'A:downloading', 'A:imported'])
      expect(capture.armedRecordId).toBeNull()
    })

    it('does not guess: a name that only half fits is left to the save dialog', () => {
      // One title word and no artist could be many tracks; so could an artist alone.
      expect(capture.handleDownload(new FakeDownload('opus.wav'))).toBe(false)
      expect(capture.handleDownload(new FakeDownload('Bicep - Apricots.mp3'))).toBe(false)
      expect(statuses).toEqual([])
    })

    it('leaves a record that already has audio alone', async () => {
      const source = join(root, 'Bicep - Glue.wav')
      writeFileSync(source, Buffer.alloc(32, 7))
      await library.attachAudio(recordA, source)
      expect(capture.handleDownload(new FakeDownload('Bicep - Glue (Original Mix).mp3'))).toBe(false)
    })

    it('can be cancelled, and says so when the download breaks off', async () => {
      const glue = new FakeDownload('Bicep - Glue (Original Mix).mp3')
      capture.handleDownload(glue)
      glue.progressTo(100)
      capture.cancel(recordA)
      expect(glue.cancelled).toBe(true)

      const opus = new FakeDownload('Eric Prydz - Opus (Original Mix).mp3')
      capture.handleDownload(opus)
      opus.progressTo(100)
      opus.finish('interrupted')
      await capture.settled()
      expect(stages()).toEqual(['A:downloading', 'A:downloading', 'A:cancelled', 'B:downloading', 'B:downloading', 'B:error'])
      expect(statuses.at(-1)?.message).toContain('did not finish')
      expect(readdirSync(tempDir)).toEqual([])
      expect(library.getRecord(recordA)?.audio).toBeUndefined()
    })
  })

  describe('zip archives', () => {
    /** A zip of stored (uncompressed) entries, which is all a reader needs to be exercised. */
    const zipOf = (files: Record<string, Buffer>): Buffer => {
      const locals: Buffer[] = []
      const central: Buffer[] = []
      let offset = 0
      for (const [name, data] of Object.entries(files)) {
        const nameBytes = Buffer.from(name, 'utf8')
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt16LE(20, 4)
        local.writeUInt16LE(0x0800, 6)
        local.writeUInt32LE(crc32(data), 14)
        local.writeUInt32LE(data.length, 18)
        local.writeUInt32LE(data.length, 22)
        local.writeUInt16LE(nameBytes.length, 26)
        const header = Buffer.alloc(46)
        header.writeUInt32LE(0x02014b50, 0)
        header.writeUInt16LE(20, 4)
        header.writeUInt16LE(20, 6)
        header.writeUInt16LE(0x0800, 8)
        header.writeUInt32LE(crc32(data), 16)
        header.writeUInt32LE(data.length, 20)
        header.writeUInt32LE(data.length, 24)
        header.writeUInt16LE(nameBytes.length, 28)
        header.writeUInt32LE(offset, 42)
        locals.push(local, nameBytes, data)
        central.push(header, nameBytes)
        offset += local.length + nameBytes.length + data.length
      }
      const directory = Buffer.concat(central)
      const end = Buffer.alloc(22)
      end.writeUInt32LE(0x06054b50, 0)
      end.writeUInt16LE(central.length / 2, 8)
      end.writeUInt16LE(central.length / 2, 10)
      end.writeUInt32LE(directory.length, 12)
      end.writeUInt32LE(offset, 16)
      return Buffer.concat([...locals, directory, end])
    }

    /** A download that delivers `bytes` when it completes. */
    const zipDownload = (name: string, bytes: Buffer): FakeDownload => new FakeDownload(name, bytes.length, bytes)

    const cart = (): Buffer =>
      zipOf({
        'order/Bicep - Glue (Original Mix).mp3': Buffer.alloc(40, 1),
        'order/Eric Prydz - Opus (Original Mix).wav': Buffer.alloc(50, 2),
        'order/Daft Punk - Around The World.mp3': Buffer.alloc(60, 3),
        'order/cover.jpg': Buffer.alloc(10, 4),
      })

    it('unpacks a zip and gives each track to its record; a track that matches none is kept', async () => {
      const item = zipDownload('beatport_order_123.zip', cart())
      expect(capture.handleDownload(item)).toBe(true)
      item.finish('completed')
      await capture.settled()

      expect(library.getRecord(recordA)?.audio).toMatchObject({ fileName: 'Bicep - Glue (Original Mix).mp3', sizeBytes: 40 })
      expect(library.getRecord(recordB)?.audio).toMatchObject({ fileName: 'Eric Prydz - Opus (Original Mix).wav', sizeBytes: 50 })
      expect(readdirSync(downloadsDir())).toEqual(['Daft Punk - Around The World.mp3'])
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain('1 track in "beatport_order_123.zip" matched no record')
      expect(stages()).toEqual(['A:imported', 'B:imported'])
      expect(readdirSync(tempDir)).toEqual([])
    })

    it('a zip downloaded for the armed record fills it and every other record in it', async () => {
      capture.arm(recordA)
      capture.pageReady()
      const item = zipDownload('beatport_order_123.zip', cart())
      expect(capture.handleDownload(item)).toBe(true)
      item.finish('completed')
      await capture.settled()
      expect(library.getRecord(recordA)?.audio).toBeDefined()
      expect(library.getRecord(recordB)?.audio).toBeDefined()
      expect(capture.armedRecordId).toBeNull()
    })

    it('keeps the armed record waiting when the zip held only other purchases', async () => {
      capture.arm(recordA)
      capture.pageReady()
      const item = zipDownload('order.zip', zipOf({ 'Eric Prydz - Opus (Original Mix).mp3': Buffer.alloc(20, 5) }))
      capture.handleDownload(item)
      item.finish('completed')
      await capture.settled()
      expect(library.getRecord(recordB)?.audio).toBeDefined()
      expect(capture.armedRecordId).toBe(recordA)
      expect(stages().at(-1)).toBe('A:awaiting-purchase')
    })

    it('keeps a zip it cannot read, with nothing armed, and says where', async () => {
      const item = new FakeDownload('broken.zip')
      expect(capture.handleDownload(item)).toBe(true)
      item.finish('completed')
      await capture.settled()
      expect(readdirSync(downloadsDir())).toEqual(['broken.zip'])
      expect(notices[0]).toContain('broken.zip')
      expect(readdirSync(tempDir)).toEqual([])
    })
  })
})
