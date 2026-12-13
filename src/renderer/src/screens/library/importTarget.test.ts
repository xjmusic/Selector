import { describe, expect, it } from 'vitest'
import type { Playlist } from '@shared/types'
import { droppedFiles, isAudioFileName, outcomeOfDrop, planDrop, resolveImportTarget } from './importTarget'

const playlist = (id: string, provider: Playlist['provider'], name = id): Playlist => ({
  id,
  provider,
  name,
  recordIds: [],
  syncEnabled: provider !== 'local',
})

describe('resolveImportTarget', () => {
  it('asks for a playlist to be created when there is no local one', () => {
    expect(resolveImportTarget([], undefined)).toEqual({ kind: 'create', name: 'Imports' })
    expect(resolveImportTarget([playlist('s', 'spotify')], 's')).toEqual({ kind: 'create', name: 'Imports' })
  })
  it('uses the selected playlist when it is local', () => {
    const lists = [playlist('a', 'local'), playlist('b', 'local', 'Imports')]
    expect(resolveImportTarget(lists, 'a')).toEqual({ kind: 'existing', playlistId: 'a' })
  })
  it('prefers "Imports", then the first local playlist, when the selection is not local', () => {
    const lists = [playlist('s', 'spotify'), playlist('a', 'local'), playlist('b', 'local', 'Imports')]
    expect(resolveImportTarget(lists, 's')).toEqual({ kind: 'existing', playlistId: 'b' })
    expect(resolveImportTarget(lists.slice(0, 2), undefined)).toEqual({ kind: 'existing', playlistId: 'a' })
  })
})

describe('drop handling', () => {
  it('recognises audio extensions case-insensitively', () => {
    expect(isAudioFileName('Track.MP3')).toBe(true)
    expect(isAudioFileName('a.b.flac')).toBe(true)
    expect(isAudioFileName('cover.jpg')).toBe(false)
    expect(isAudioFileName('mp3')).toBe(false)
    expect(isAudioFileName('.wav')).toBe(false)
  })
  it('splits a drop into importable paths, pathless audio and ignored files', () => {
    expect(
      planDrop([
        { name: 'a.wav', path: 'C:/music/a.wav' },
        { name: 'b.aiff' },
        { name: 'notes.txt', path: 'C:/music/notes.txt' },
      ]),
    ).toEqual({ paths: ['C:/music/a.wav'], audioWithoutPath: 1, ignored: 1 })
  })

  // Only `name` is read from a File here; the path comes from the resolver (the preload's webUtils.getPathForFile).
  const file = (name: string): File => ({ name }) as File
  const transfer = (...names: string[]): Pick<DataTransfer, 'files'> => ({ files: names.map(file) as unknown as FileList })

  it('resolves the path of every dropped file through the bridge', () => {
    const asked: string[] = []
    const pathOf = (f: File): string => {
      asked.push(f.name)
      return f.name === 'web-image.wav' ? '' : `C:\\Music\\${f.name}`
    }
    expect(droppedFiles(transfer('a.wav', 'web-image.wav', 'notes.txt'), pathOf)).toEqual([
      { name: 'a.wav', path: 'C:\\Music\\a.wav' },
      { name: 'web-image.wav' },
      { name: 'notes.txt', path: 'C:\\Music\\notes.txt' },
    ])
    expect(asked).toEqual(['a.wav', 'web-image.wav', 'notes.txt'])
    expect(droppedFiles(null, pathOf)).toEqual([])
    expect(droppedFiles(transfer(), pathOf)).toEqual([])
  })

  it('treats a resolver that throws or returns junk as "no path"', () => {
    const throwing = (): string => {
      throw new Error('not a File')
    }
    expect(droppedFiles(transfer('a.wav'), throwing)).toEqual([{ name: 'a.wav' }])
    expect(droppedFiles(transfer('a.wav'), () => undefined as unknown as string)).toEqual([{ name: 'a.wav' }])
  })

  it('imports straight from the resolved paths, mentioning what was skipped', () => {
    const plan = (names: string[], pathless: string[] = []) =>
      planDrop(droppedFiles(transfer(...names), (f) => (pathless.includes(f.name) ? '' : `/music/${f.name}`)))
    expect(outcomeOfDrop(plan(['a.wav', 'b.MP3']))).toEqual({ action: 'import', paths: ['/music/a.wav', '/music/b.MP3'] })
    expect(outcomeOfDrop(plan(['a.wav', 'cover.jpg']))).toEqual({
      action: 'import',
      paths: ['/music/a.wav'],
      notice: 'Skipped 1 file that is not audio',
    })
    expect(outcomeOfDrop(plan(['a.wav', 'b.wav', 'c.wav', 'x.txt', 'y.txt'], ['b.wav', 'c.wav']))).toEqual({
      action: 'import',
      paths: ['/music/a.wav'],
      notice: "Skipped 2 files that are not audio and 2 files that are not on this computer's disk",
    })
  })

  it('falls back to the picker only when no path at all could be resolved, and rejects drops without audio', () => {
    const pathless = planDrop(droppedFiles(transfer('a.wav', 'cover.jpg'), () => ''))
    expect(outcomeOfDrop(pathless)).toEqual({ action: 'picker', notice: expect.stringContaining('picker') })
    const noAudio = outcomeOfDrop(planDrop(droppedFiles(transfer('cover.jpg'), (f) => `/x/${f.name}`)))
    expect(noAudio).toEqual({ action: 'reject', error: expect.stringContaining('mp3, wav, aif, aiff, flac, m4a, aac, ogg') })
    expect(outcomeOfDrop(planDrop([]))).toMatchObject({ action: 'reject' })
  })
})
