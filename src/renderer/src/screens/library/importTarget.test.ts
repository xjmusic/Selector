import { describe, expect, it } from 'vitest'
import { droppedFiles, isAudioFileName, outcomeOfDrop, planDrop } from './importTarget'

describe('drop handling', () => {
  it('recognises audio extensions case-insensitively', () => {
    expect(isAudioFileName('Track.MP3')).toBe(true)
    expect(isAudioFileName('a.b.flac')).toBe(true)
    expect(isAudioFileName('cover.jpg')).toBe(false)
    expect(isAudioFileName('mp3')).toBe(false)
    expect(isAudioFileName('.wav')).toBe(false)
  })

  it('passes on everything that is on disk, folders included, and counts what is not', () => {
    expect(
      planDrop([
        { name: 'a.wav', path: 'C:/music/a.wav' },
        { name: 'b.aiff' },
        // A folder has no extension; whether there is music in it is for the main process to find out.
        { name: 'DJ Music', path: 'C:/music/DJ Music' },
        { name: 'notes.txt', path: 'C:/music/notes.txt' },
      ]),
    ).toEqual({ paths: ['C:/music/a.wav', 'C:/music/DJ Music', 'C:/music/notes.txt'], withoutPath: 1 })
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

  it('imports straight from the resolved paths, mentioning what has no path', () => {
    const plan = (names: string[], pathless: string[] = []) =>
      planDrop(droppedFiles(transfer(...names), (f) => (pathless.includes(f.name) ? '' : `/music/${f.name}`)))
    expect(outcomeOfDrop(plan(['a.wav', 'Crate']))).toEqual({ action: 'import', paths: ['/music/a.wav', '/music/Crate'] })
    expect(outcomeOfDrop(plan(['a.wav', 'b.wav', 'c.wav'], ['b.wav', 'c.wav']))).toEqual({
      action: 'import',
      paths: ['/music/a.wav'],
      notice: "Left out 2 items that are not on this computer's disk",
    })
    expect(outcomeOfDrop(plan(['a.wav', 'b.wav'], ['b.wav']))).toMatchObject({ notice: "Left out 1 item that is not on this computer's disk" })
  })

  it('falls back to the picker only when no path at all could be resolved, and rejects an empty drop', () => {
    const pathless = planDrop(droppedFiles(transfer('a.wav', 'cover.jpg'), () => ''))
    expect(outcomeOfDrop(pathless)).toEqual({ action: 'picker', notice: expect.stringContaining('picker') })
    expect(outcomeOfDrop(planDrop([]))).toEqual({ action: 'reject', error: expect.stringContaining('folder') })
  })
})
