import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  dismissKeptDownloadsOf,
  downloadsDirOf,
  forgetKeptDownload,
  isKeptDownload,
  listKeptDownloads,
  rememberKeptDownload,
  sidecarPathOf,
} from './keptDownloads'

let libraryDir: string
let downloads: string

const keep = async (name: string, recordId: string, message?: string, at = '2026-01-01T00:00:00.000Z'): Promise<string> => {
  const path = join(downloads, name)
  writeFileSync(path, 'audio')
  await rememberKeptDownload(path, recordId, message, new Date(at))
  return path
}

beforeEach(() => {
  libraryDir = mkdtempSync(join(tmpdir(), 'selector-kept-test-'))
  downloads = downloadsDirOf(libraryDir)
  mkdirSync(downloads, { recursive: true })
})

afterEach(() => rmSync(libraryDir, { recursive: true, force: true }))

describe('kept downloads', () => {
  it('lists nothing for a library that never kept a download', async () => {
    rmSync(downloads, { recursive: true })
    expect(await listKeptDownloads(libraryDir)).toEqual([])
  })

  it('remembers which record a kept file was for, across "restarts", oldest first', async () => {
    const second = await keep('b.mp3', 'rec-2', 'Could not attach.', '2026-02-01T00:00:00.000Z')
    const first = await keep('a.zip', 'rec-1', undefined, '2026-01-01T00:00:00.000Z')
    // Nothing is held in memory: a fresh listing reads the folder.
    expect(await listKeptDownloads(libraryDir)).toEqual([
      { recordId: 'rec-1', filePath: first, keptAt: '2026-01-01T00:00:00.000Z' },
      { recordId: 'rec-2', filePath: second, keptAt: '2026-02-01T00:00:00.000Z', message: 'Could not attach.' },
    ])
  })

  it('travels with the library folder: the note names no path', async () => {
    await keep('a.mp3', 'rec-1')
    const moved = mkdtempSync(join(tmpdir(), 'selector-kept-moved-'))
    try {
      cpSync(downloads, downloadsDirOf(moved), { recursive: true })
      expect((await listKeptDownloads(moved)).map((k) => k.filePath)).toEqual([join(downloadsDirOf(moved), 'a.mp3')])
    } finally {
      rmSync(moved, { recursive: true, force: true })
    }
  })

  it('drops the note of a file that is gone, and skips notes it cannot read and files without one', async () => {
    const gone = await keep('gone.mp3', 'rec-1')
    rmSync(gone)
    writeFileSync(join(downloads, 'stray.mp3'), 'audio')
    writeFileSync(join(downloads, 'broken.mp3'), 'audio')
    writeFileSync(sidecarPathOf(join(downloads, 'broken.mp3')), '{not json')
    writeFileSync(join(downloads, 'shape.mp3'), 'audio')
    writeFileSync(sidecarPathOf(join(downloads, 'shape.mp3')), JSON.stringify({ recordId: 7, keptAt: 'never' }))
    expect(await listKeptDownloads(libraryDir)).toEqual([])
    expect(existsSync(sidecarPathOf(gone))).toBe(false)
    expect(existsSync(join(downloads, 'stray.mp3'))).toBe(true)
    expect(existsSync(sidecarPathOf(join(downloads, 'broken.mp3')))).toBe(true)
  })

  it('forgets a kept download with or without its file', async () => {
    const attached = await keep('attached.mp3', 'rec-1')
    const dismissed = await keep('dismissed.mp3', 'rec-2')
    expect(await forgetKeptDownload(libraryDir, attached, true)).toBe(true)
    expect(existsSync(attached)).toBe(false)
    expect(existsSync(sidecarPathOf(attached))).toBe(false)
    expect(await forgetKeptDownload(libraryDir, dismissed, false)).toBe(true)
    expect(existsSync(dismissed)).toBe(true)
    expect(await listKeptDownloads(libraryDir)).toEqual([])
  })

  it('removes nothing that is not a kept download of this library', async () => {
    const outside = join(libraryDir, 'library.json')
    writeFileSync(outside, '{}')
    writeFileSync(sidecarPathOf(outside), JSON.stringify({ recordId: 'r', keptAt: '2026-01-01T00:00:00.000Z' }))
    const plain = join(downloads, 'plain.mp3')
    writeFileSync(plain, 'audio')
    const kept = await keep('kept.mp3', 'rec-1')
    mkdirSync(join(downloads, 'sub'))
    const nested = join(downloads, 'sub', 'nested.mp3')
    writeFileSync(nested, 'audio')
    writeFileSync(sidecarPathOf(nested), JSON.stringify({ recordId: 'r', keptAt: '2026-01-01T00:00:00.000Z' }))

    for (const path of [outside, plain, nested, sidecarPathOf(kept), join(downloads, '..', 'downloads', '..', 'library.json')]) {
      expect(await isKeptDownload(libraryDir, path)).toBe(false)
      expect(await forgetKeptDownload(libraryDir, path, true)).toBe(false)
    }
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(plain)).toBe(true)
    expect(existsSync(nested)).toBe(true)
    expect(existsSync(sidecarPathOf(kept))).toBe(true)
    // A path that only spells the kept file differently is still that file.
    expect(await isKeptDownload(libraryDir, join(downloads, 'sub', '..', 'kept.mp3'))).toBe(true)
  })

  it('dismisses every kept download of one record and leaves the files', async () => {
    const a = await keep('a.mp3', 'rec-1')
    const b = await keep('a (2).mp3', 'rec-1')
    const other = await keep('c.mp3', 'rec-2')
    expect(await dismissKeptDownloadsOf(libraryDir, 'rec-1')).toBe(2)
    expect(existsSync(a) && existsSync(b)).toBe(true)
    expect((await listKeptDownloads(libraryDir)).map((k) => k.filePath)).toEqual([other])
    expect(await dismissKeptDownloadsOf(libraryDir, 'rec-1')).toBe(0)
  })
})
