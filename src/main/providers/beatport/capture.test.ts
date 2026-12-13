import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AcquireStatus } from '@shared/types'
import { LibraryStore } from '../../store/LibraryStore'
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
    if (state === 'completed' && this.savePath) writeFileSync(this.savePath, Buffer.alloc(64, 2))
    for (const listener of this.done.splice(0)) listener({}, state)
  }
}

let root: string
let tempDir: string
let library: LibraryStore
let statuses: AcquireStatus[]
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
  windowOpen = true
  capture = new DownloadCapture({
    tempDir,
    downloadsDir,
    attach: (recordId, tempPath, info) => library.attachDownloadedAudio(recordId, tempPath, info),
    emit: (status) => void statuses.push(status),
    windowOpen: () => windowOpen,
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
    const first = new FakeDownload('one.wav')
    const second = new FakeDownload('two.wav')
    expect(capture.handleDownload(first)).toBe(true)
    expect(capture.handleDownload(second)).toBe(false)
    expect(second.savePath).toBeNull()
    first.finish('completed')
    await capture.settled()
    expect(library.getRecord(recordA)?.audio?.fileName).toBe('one.wav')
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
    const item = new FakeDownload('track.aiff')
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
    const item = new FakeDownload('track.mp3')
    capture.handleDownload(item)
    item.progressTo(300)
    item.finish('interrupted')
    await capture.settled()
    expect(stages().at(-1)).toBe('A:awaiting-purchase')
    expect(readdirSync(tempDir)).toEqual([])
    // Still armed: the retry is captured.
    const retry = new FakeDownload('track.mp3')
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
    expect(readdirSync(downloadsDir())).toEqual(['evil_name_.exe'])
    expect(statuses.at(-1)?.message).toContain('not an audio file')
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

  it('cancel during the import is ignored: the purchase is already being stored', async () => {
    capture.arm(recordA)
    const item = new FakeDownload('track.mp3')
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
})
