import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The handlers only touch Electron for pickers and the file manager; both are stood in for here.
const opened: string[] = []
/** What the folder/file picker answers; null stands for the human cancelling it. */
const picker: { path: string | null } = { path: null }
vi.mock('electron', () => ({
  dialog: { showOpenDialog: async () => (picker.path === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [picker.path] }) },
  shell: {
    openPath: async (path: string) => {
      opened.push(path)
      return ''
    },
  },
}))

import type { MainContext, NamespaceHandlers } from './context'
import { createLibraryHandlers } from './libraryHandlers'
import type { AppEvent } from '@shared/ipc'
import { LibraryStore } from './store/LibraryStore'
import { SettingsStore } from './store/SettingsStore'
import { downloadsDirOf, listKeptDownloads, rememberKeptDownload, sidecarPathOf } from './store/keptDownloads'

let root: string
let library: LibraryStore
let handlers: NamespaceHandlers<'library'>
let settings: SettingsStore
const broadcasts: AppEvent[] = []
/** What the handlers told usage reporting they saw, in order. */
const noted: string[] = []

function audioFile(name: string): string {
  const path = join(root, 'sources', name)
  mkdirSync(join(root, 'sources'), { recursive: true })
  writeFileSync(path, Buffer.alloc(64, 1))
  return path
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'selector-handlers-test-'))
  library = await LibraryStore.open(join(root, 'library'))
  opened.length = 0
  picker.path = null
  // Only what the library handlers use; the rest of the context belongs to other namespaces.
  mkdirSync(join(root, 'userData'), { recursive: true })
  settings = new SettingsStore(join(root, 'userData'), join(root, 'library'))
  await settings.load()
  broadcasts.length = 0
  noted.length = 0
  handlers = createLibraryHandlers({
    library,
    settings,
    getMainWindow: () => null,
    broadcast: (event: AppEvent) => void broadcasts.push(event),
    usage: { note: (fact: string) => void noted.push(fact) },
  } as unknown as MainContext)
})

afterEach(async () => {
  await library.flush()
  rmSync(root, { recursive: true, force: true })
})

describe('library handlers: playlist membership', () => {
  it('validates ids before anything changes', async () => {
    const first = await library.createLocalPlaylist('First')
    const second = await library.createLocalPlaylist('Second')
    const [a, b] = await library.importFiles(first.id, [audioFile('a.wav'), audioFile('b.wav')])

    const bad: unknown[][] = [
      [second.id, undefined],
      [second.id, 'a string'],
      [second.id, []],
      [second.id, [a!.id, 42]],
      [second.id, [a!.id, '../escape']],
      [second.id, [a!.id, 'no-such-record']],
      ['no-such-playlist', [a!.id]],
      [{ id: second.id }, [a!.id]],
      [undefined, [a!.id]],
    ]
    for (const args of bad) {
      await expect((async () => handlers.addToPlaylist(...args))()).rejects.toThrow()
      await expect((async () => handlers.removeFromPlaylist(...args))()).rejects.toThrow()
    }
    expect(library.getPlaylist(second.id)?.recordIds).toEqual([])
    expect(library.getPlaylist(first.id)?.recordIds).toEqual([a!.id, b!.id])

    // Repeats collapse; the store does the rest.
    expect((await handlers.addToPlaylist(second.id, [b!.id, b!.id, a!.id])).recordIds).toEqual([b!.id, a!.id])
    expect((await handlers.removeFromPlaylist(second.id, [b!.id])).recordIds).toEqual([a!.id])
  })

  it('refuses a synced playlist', async () => {
    const local = await library.createLocalPlaylist('Local')
    const [a] = await library.importFiles(local.id, [audioFile('a.wav')])
    const remote = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'R', name: 'R' })
    await expect((async () => handlers.addToPlaylist(remote.id, [a!.id]))()).rejects.toThrow(/local playlist/)
  })
})

describe('library handlers: reveal', () => {
  it("opens the library, a record's folder, or the downloads folder (created on demand)", async () => {
    const playlist = await library.createLocalPlaylist('P')
    const [record] = await library.importFiles(playlist.id, [audioFile('a.wav')])
    await handlers.reveal()
    await handlers.reveal(record!.id)
    expect(existsSync(downloadsDirOf(library.libraryDir))).toBe(false)
    await handlers.reveal('downloads')
    expect(opened).toEqual([library.libraryDir, library.recordDirOf(record!.id), downloadsDirOf(library.libraryDir)])
    expect(existsSync(downloadsDirOf(library.libraryDir))).toBe(true)
    // Anything else is a record id, and must be one that exists: no other folder can be named.
    for (const target of ['records', '..', 'C:\\Windows', 'no-such-record', 7]) {
      await expect((async () => handlers.reveal(target))()).rejects.toThrow()
    }
    expect(opened).toHaveLength(3)
  })
})

describe('library handlers: kept downloads', () => {
  async function withKept() {
    const remote = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'R', name: 'R' })
    await library.mergePlaylistTracks(remote.id, [
      { provider: 'spotify', trackId: 'a', title: 'Glue', artists: ['Bicep'] },
      { provider: 'spotify', trackId: 'b', title: 'Opus', artists: ['Eric Prydz'] },
    ])
    const [glue, opus] = library.snapshot().records
    const dir = downloadsDirOf(library.libraryDir)
    mkdirSync(dir, { recursive: true })
    const keptPath = join(dir, 'glue.wav')
    writeFileSync(keptPath, Buffer.alloc(64, 2))
    await rememberKeptDownload(keptPath, glue!.id, 'could not be attached')
    return { glue: glue!, opus: opus!, keptPath }
  }

  it('lists what was kept for records that still exist', async () => {
    const { glue, opus, keptPath } = await withKept()
    expect(await handlers.listKeptDownloads()).toMatchObject([{ recordId: glue.id, filePath: keptPath, message: 'could not be attached' }])
    await library.deleteRecord(glue.id)
    expect(await handlers.listKeptDownloads()).toEqual([])
    // The file is the human's purchase; it is never removed just because its record went.
    expect(existsSync(keptPath)).toBe(true)
    expect(library.hasRecord(opus.id)).toBe(true)
  })

  it('attaching a kept download removes the kept copy, and only after the attach succeeded', async () => {
    const { glue, keptPath } = await withKept()
    // A failed attach (the record is unknown) leaves the kept copy on offer.
    await expect((async () => handlers.attachAudio('no-such-record', keptPath))()).rejects.toThrow()
    expect(existsSync(keptPath)).toBe(true)

    const updated = await handlers.attachAudio(glue.id, keptPath)
    expect(updated?.audio?.fileName).toBe('glue.wav')
    expect(existsSync(library.audioPathOf(glue.id)!)).toBe(true)
    expect(existsSync(keptPath)).toBe(false)
    expect(existsSync(sidecarPathOf(keptPath))).toBe(false)
    expect(await listKeptDownloads(library.libraryDir)).toEqual([])
  })

  it('attaching any other file leaves that file alone', async () => {
    const { opus } = await withKept()
    const own = audioFile('own.wav')
    // A file in the downloads folder that was not kept by the app is the human's own business too.
    const loose = join(downloadsDirOf(library.libraryDir), 'loose.wav')
    writeFileSync(loose, Buffer.alloc(64, 3))
    await handlers.attachAudio(opus.id, own)
    await handlers.attachAudio(opus.id, loose)
    expect(existsSync(own)).toBe(true)
    expect(existsSync(loose)).toBe(true)
  })

  it('dismissing forgets the offer for good and keeps the file', async () => {
    const { glue, keptPath } = await withKept()
    await handlers.dismissKeptDownloads(glue.id)
    expect(await handlers.listKeptDownloads()).toEqual([])
    expect(existsSync(keptPath)).toBe(true)
    await expect((async () => handlers.dismissKeptDownloads('no-such-record'))()).rejects.toThrow()
  })
})

describe('library handlers: the remembered playlist', () => {
  it('is forgotten when that playlist is deleted, and only then', async () => {
    const kept = await library.createLocalPlaylist('Kept')
    const doomed = await library.createLocalPlaylist('Doomed')
    await settings.set({ lastPlaylistId: doomed.id })

    await handlers.deletePlaylist(kept.id)
    expect(settings.get().lastPlaylistId).toBe(doomed.id)
    expect(broadcasts).toEqual([])

    await handlers.deletePlaylist(doomed.id)
    expect(settings.get().lastPlaylistId).toBeUndefined()
    expect(broadcasts).toMatchObject([{ type: 'settings-changed' }])
    expect(library.getPlaylist(doomed.id)).toBeUndefined()
  })
})

describe('library handlers: choosing another library folder', () => {
  it('moves the library and remembers the new folder; cancelling changes nothing', async () => {
    const playlist = await library.createLocalPlaylist('Crate')
    const [record] = await library.importFiles(playlist.id, [audioFile('a.wav')])
    expect(await handlers.chooseDir()).toBeNull()
    expect(settings.hasCustomLibraryDir()).toBe(false)

    picker.path = join(root, 'elsewhere')
    const snapshot = await handlers.chooseDir()
    expect(snapshot?.libraryDir).toBe(join(root, 'elsewhere'))
    expect(library.libraryDir).toBe(join(root, 'elsewhere'))
    expect(settings.getLibraryDir()).toBe(join(root, 'elsewhere'))
    expect(existsSync(library.audioPathOf(record!.id)!)).toBe(true)
    // A fresh start reads the same place from settings.json.
    const reread = new SettingsStore(join(root, 'userData'), join(root, 'library'))
    await reread.load()
    expect(reread.getLibraryDir()).toBe(join(root, 'elsewhere'))
  })

  it('remembers the new folder before the old library is removed', async () => {
    const playlist = await library.createLocalPlaylist('Crate')
    const [record] = await library.importFiles(playlist.id, [audioFile('a.wav')])
    const oldAudio = library.audioPathOf(record!.id)!
    const target = join(root, 'elsewhere')
    const write = settings.setLibraryDir.bind(settings)
    let oldLibraryIntactWhenSaved = false
    settings.setLibraryDir = async (dir: string) => {
      await write(dir)
      // Had the process died right here, the next start would open `target`, which must already be complete.
      oldLibraryIntactWhenSaved = existsSync(oldAudio) && existsSync(join(root, 'library', 'library.json')) && existsSync(join(target, 'library.json'))
    }
    picker.path = target
    await handlers.chooseDir()
    expect(oldLibraryIntactWhenSaved).toBe(true)
    expect(existsSync(oldAudio)).toBe(false)
  })

  it('fails, and keeps using the old library, when the new folder cannot be remembered', async () => {
    const playlist = await library.createLocalPlaylist('Crate')
    const [record] = await library.importFiles(playlist.id, [audioFile('a.wav')])
    settings.setLibraryDir = async () => {
      throw new Error('settings.json could not be written')
    }
    picker.path = join(root, 'elsewhere')
    await expect(handlers.chooseDir()).rejects.toThrow(/settings\.json could not be written/)
    // Store and settings still agree, on the old folder, and it is intact.
    expect(library.libraryDir).toBe(join(root, 'library'))
    expect(settings.getLibraryDir()).toBe(join(root, 'library'))
    expect(existsSync(library.audioPathOf(record!.id)!)).toBe(true)
    expect(existsSync(join(root, 'elsewhere', 'library.json'))).toBe(false)
  })
})

describe('library handlers: importing your own music', () => {
  const options = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ importId: 'import-1', ...extra })

  it('resolves to null when the picker is cancelled, and imports what it returns', async () => {
    expect(await handlers.importPaths(null, options({ pick: 'folder' }))).toBeNull()
    mkdirSync(join(root, 'Crate'))
    // RIFF/WAVE magic is all the importer asks of a WAV.
    writeFileSync(join(root, 'Crate', 'Artist - Title.wav'), Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), Buffer.alloc(64, 1)]))
    picker.path = join(root, 'Crate')
    const result = await handlers.importPaths(null, options({ pick: 'folder' }))
    expect(result?.imported).toHaveLength(1)
    expect(library.snapshot().playlists.map((p) => p.name)).toEqual(['Crate'])
    expect(library.snapshot().records[0]).toMatchObject({ title: 'Title', artists: ['Artist'] })
    // Progress went out to the window under the id the renderer chose.
    const progress = broadcasts.filter((event) => event.type === 'import-progress')
    expect(progress.length).toBeGreaterThanOrEqual(2)
    expect(progress.every((event) => event.type === 'import-progress' && event.progress.importId === 'import-1')).toBe(true)
  })

  it('validates the options before touching anything', async () => {
    const synced = await library.upsertRemotePlaylist({ provider: 'spotify', remoteId: 'r', name: 'Synced' })
    await expect(handlers.importPaths([], {})).rejects.toThrow(/importId/)
    await expect(handlers.importPaths([], options({ importId: '../x' }))).rejects.toThrow(/importId/)
    await expect(handlers.importPaths([], options({ playlistId: 'nope' }))).rejects.toThrow(/Playlist not found/)
    await expect(handlers.importPaths([], options({ playlistId: synced.id }))).rejects.toThrow(/local playlist/)
    await expect(handlers.importPaths(null, options({ pick: 'everything' }))).rejects.toThrow(/pick/)
    await expect(handlers.importPaths(['relative.wav'], options())).rejects.toThrow(/absolute/)
    await expect(handlers.importPaths('C:/music', options())).rejects.toThrow()
    // Cancelling an import that is not running is not an error.
    await handlers.cancelImport('import-1')
    await expect(handlers.cancelImport('bad id')).rejects.toThrow(/importId/)
  })
})

describe('library handlers: what usage reporting is told', () => {
  const options = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ importId: 'import-1', ...extra })
  const WAV = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), Buffer.alloc(64, 1)])
  const source = (name: string, bytes: Buffer): string => {
    mkdirSync(join(root, 'sources'), { recursive: true })
    const path = join(root, 'sources', name)
    writeFileSync(path, bytes)
    return path
  }

  it('an import that ran is one import, and nothing else when every file was taken', async () => {
    const result = await handlers.importPaths([source('Good.wav', WAV)], options())
    expect(result?.imported).toHaveLength(1)
    expect(noted).toEqual(['import'])
  })

  it('a picker that was cancelled, and options that were refused, are no import', async () => {
    expect(await handlers.importPaths(null, options({ pick: 'files' }))).toBeNull()
    await expect(handlers.importPaths([], {})).rejects.toThrow(/importId/)
    expect(noted).toEqual([])
  })

  it('a file the import could not take is one failure, however many there were', async () => {
    // Named as audio, and not audio inside: damaged. Twice over, with a good file between.
    const result = await handlers.importPaths([source('Broken.wav', Buffer.alloc(64, 7)), source('Good.wav', WAV), source('Worse.mp3', Buffer.alloc(64, 9))], options())
    expect(result?.imported).toHaveLength(1)
    expect(result?.skipped.map((skip) => skip.reason).sort()).toEqual(['damaged', 'damaged'])
    expect(noted).toEqual(['import', 'import-failed'])
  })

  it('a file that is already in the library, or is not audio at all, is no failure', async () => {
    const good = source('Good.wav', WAV)
    await handlers.importPaths([good], options())
    noted.length = 0
    const again = await handlers.importPaths([good, source('notes.txt', Buffer.from('hello'))], options({ importId: 'import-2' }))
    expect(again?.imported).toEqual([])
    expect(noted).toEqual(['import'])
  })

  it('the demo edition: an import into a library with no room left says the library was full, and is no failure', async () => {
    const demoRoot = join(root, 'demo')
    const demo = await LibraryStore.open(join(demoRoot, 'library'), { edition: 'demo' })
    try {
      const demoHandlers = createLibraryHandlers({
        library: demo,
        settings,
        getMainWindow: () => null,
        broadcast: () => undefined,
        usage: { note: (fact: string) => void noted.push(fact) },
      } as unknown as MainContext)
      // Each file its own audio: the same bytes twice would be one track.
      const tracks = Array.from({ length: demo.trackLimit! + 2 }, (_, index) => source(`Track ${index}.wav`, Buffer.concat([WAV, Buffer.alloc(8, index + 1)])))
      const within = await demoHandlers.importPaths(tracks.slice(0, 3), options())
      expect(within?.imported).toHaveLength(3)
      expect(noted).toEqual(['import'])
      noted.length = 0
      const over = await demoHandlers.importPaths(tracks.slice(3), options({ importId: 'import-2' }))
      expect(over?.imported).toHaveLength(demo.trackLimit! - 3)
      expect(over?.skipped.some((skip) => skip.reason === 'demo-limit')).toBe(true)
      expect(noted).toEqual(['import', 'library-full'])
    } finally {
      await demo.flush()
    }
  })

  it('a record whose analysis failed is one failure; clearing the failure is none', async () => {
    const playlist = await library.createLocalPlaylist('Crate')
    const [record] = await library.importFiles(playlist.id, [audioFile('a.wav')])
    await handlers.setAnalysisFailure(record!.id, 'The file could not be decoded', record!.audio!.importedAt)
    expect(noted).toEqual(['analysis-failed'])
    await handlers.setAnalysisFailure(record!.id, null)
    expect(noted).toEqual(['analysis-failed'])
    // A failure that was refused (the record is gone) was not written down, and is not counted.
    await expect(handlers.setAnalysisFailure('00000000-0000-4000-8000-000000000000', 'x')).rejects.toThrow(/Record not found/)
    expect(noted).toEqual(['analysis-failed'])
  })
})
