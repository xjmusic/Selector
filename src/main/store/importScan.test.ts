import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NAMED_NOT_AUDIO, scanSources } from './importScan'

let root: string
const put = (relative: string, content = 'x'): string => {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selector-scan-test-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('scanSources', () => {
  it('walks folders to any depth in name order and remembers the top folder', async () => {
    put('Crate/b/2.mp3')
    put('Crate/b/10.mp3')
    put('Crate/a/deep/er/1.flac')
    put('Crate/0.wav')
    const loose = put('loose.ogg')
    const { files, skipped } = await scanSources([join(root, 'Crate'), loose], { maxFiles: 100 })
    expect(files.map((file) => [basename(file.path), file.topFolder])).toEqual([
      ['0.wav', 'Crate'],
      ['1.flac', 'Crate'],
      ['2.mp3', 'Crate'],
      ['10.mp3', 'Crate'],
      ['loose.ogg', undefined],
    ])
    expect(files[0].sizeBytes).toBe(1)
    expect(skipped).toEqual([])
  })

  it('reports what it leaves out, except the files nobody put there', async () => {
    put('Crate/cover.jpg')
    put('Crate/.DS_Store')
    put('Crate/._resource.mp3')
    put('Crate/Thumbs.db')
    put('Crate/desktop.ini')
    put('Crate/__MACOSX/ghost.mp3')
    put('Crate/.hidden/secret.mp3')
    put('Crate/empty.mp3', '')
    put('Crate/ok.mp3')
    const { files, skipped } = await scanSources([join(root, 'Crate'), join(root, 'gone.mp3'), put('notes.txt')], { maxFiles: 100 })
    expect(files.map((file) => basename(file.path))).toEqual(['ok.mp3'])
    expect(skipped.map((skip) => [skip.name, skip.reason]).sort()).toEqual([
      ['cover.jpg', 'not-audio'],
      ['empty.mp3', 'empty'],
      ['gone.mp3', 'unreadable'],
      ['notes.txt', 'not-audio'],
    ])
  })

  it('says a playlist file is a playlist, and what to do instead', async () => {
    put('Set/tracks.m3u8')
    put('Set/old.M3U')
    put('Set/a.mp3')
    const { skipped } = await scanSources([join(root, 'Set')], { maxFiles: 10 })
    expect(skipped).toHaveLength(2)
    for (const skip of skipped) expect(skip.detail).toMatch(/A playlist file: playlists are not imported yet/)
  })

  it('stops at the limit and says how many were left', async () => {
    for (let i = 0; i < 12; i++) put(`Many/${i}.mp3`)
    const { files, skipped } = await scanSources([join(root, 'Many')], { maxFiles: 10 })
    expect(files).toHaveLength(10)
    expect(skipped).toEqual([expect.objectContaining({ reason: 'too-many', name: '2 more files' })])
  })

  it('names only so many non-audio files and counts the rest', async () => {
    for (let i = 0; i < MAX_NAMED_NOT_AUDIO + 3; i++) put(`Docs/${i}.txt`)
    const { files, skipped } = await scanSources([join(root, 'Docs')], { maxFiles: 10 })
    expect(files).toHaveLength(0)
    expect(skipped).toHaveLength(MAX_NAMED_NOT_AUDIO + 1)
    expect(skipped[skipped.length - 1]).toEqual({ name: '3 more files', reason: 'not-audio', count: 3 })
  })

  it('takes a file once however often it is named, and stays out of excluded folders', async () => {
    const file = put('Crate/a.mp3')
    put('Crate/library/records/x/b.mp3')
    const { files } = await scanSources([file, join(root, 'Crate'), file], { maxFiles: 100, exclude: [join(root, 'Crate', 'library', 'records')] })
    expect(files.map((f) => basename(f.path))).toEqual(['a.mp3'])
  })

  it('does not follow links found inside a folder', async () => {
    put('Outside/elsewhere.mp3')
    put('Crate/a.mp3')
    try {
      // A junction on Windows needs no privilege; elsewhere a plain directory symlink.
      symlinkSync(join(root, 'Outside'), join(root, 'Crate', 'link'), 'junction')
      symlinkSync(join(root, 'Crate'), join(root, 'Crate', 'loop'), 'junction')
    } catch {
      return // No way to make links here (restricted CI sandbox): nothing to test.
    }
    const { files } = await scanSources([join(root, 'Crate')], { maxFiles: 100 })
    expect(files.map((f) => basename(f.path))).toEqual(['a.mp3'])
  })

  it('stops when aborted', async () => {
    for (let i = 0; i < 50; i++) put(`Many/${i}/a.mp3`)
    const controller = new AbortController()
    const { files } = await scanSources([join(root, 'Many')], { maxFiles: 100, signal: controller.signal, onFound: (count) => count === 3 && controller.abort() })
    expect(files.length).toBeLessThan(50)
  })
})
