import { dialog, shell, type OpenDialogOptions } from 'electron'
import { AUDIO_EXTENSIONS, IMPORT_MODES, type RelocateResult } from '@shared/types'
import { REVEAL_DOWNLOADS } from '@shared/ipc'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type { MainContext, NamespaceHandlers } from './context'
import { pathExists } from './store/atomicFile'
import { dismissKeptDownloadsOf, downloadsDirOf, forgetKeptDownload, isKeptDownload, listKeptDownloads } from './store/keptDownloads'
import { Importer } from './importer'
import { isImportFailure } from './usageReporting'
import { ValidationError, asArray, asId, asObject, asOneOf, asString, asStringArray } from './validate'

const MAX_IMPORT_FILES = 2000
/** Entries one drop may name (each may be a folder holding thousands of files; that bound is the importer's). */
const MAX_IMPORT_SOURCES = 10_000
/** More than any playlist holds; a bound so a broken caller cannot send an endless list. */
const MAX_PLAYLIST_EDIT = 10_000
const AUDIO_FILTERS = [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS] }]

/**
 * The `library` namespace. Ids are checked for shape here and for existence by
 * the store. File paths normally come from the pickers shown here; paths sent
 * by the renderer (drag and drop) are accepted only as sources to copy from
 * (files, or folders to search for audio files), and only what has an audio
 * extension and audio content is ever copied, or, when files are left where
 * they are, remembered and later served. The renderer can never name a
 * destination path, and no call returns a file's bytes or lists a folder.
 */
export function createLibraryHandlers(ctx: MainContext): NamespaceHandlers<'library'> {
  const { library, settings } = ctx

  const showOpenDialog = (options: OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> => {
    const parent = ctx.getMainWindow()
    return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
  }

  const recordId = (value: unknown): string => {
    const id = asId(value, 'recordId')
    if (!library.hasRecord(id)) throw new ValidationError(`Record not found: ${id}`)
    return id
  }

  const playlistId = (value: unknown): string => {
    const id = asId(value, 'playlistId')
    if (!library.getPlaylist(id)) throw new ValidationError(`Playlist not found: ${id}`)
    return id
  }

  const sourcePath = (value: unknown, name: string): string => asString(value, name, { max: 4096 })

  const importer = new Importer(library, (progress) => ctx.broadcast({ type: 'import-progress', progress }))
  /** Ids are made by the renderer (it needs one before the call resolves); only their shape matters here. */
  const importId = (value: unknown): string => {
    const id = asString(value, 'importId', { max: 64 })
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ValidationError('importId must be letters, digits, "-" or "_"')
    return id
  }

  /** A file offered for a record and found to be different audio, kept until the DJ says whether to take it anyway. */
  const differentPick = new Map<string, string>()

  /** A non-empty list of ids of records that exist, without repeats. */
  const recordIds = (value: unknown): string[] => {
    const ids = asArray(value, 'recordIds', MAX_PLAYLIST_EDIT)
    if (ids.length === 0) throw new ValidationError('recordIds must not be empty')
    return [...new Set(ids.map(recordId))]
  }

  return {
    get: () => library.snapshot(),

    chooseDir: async () => {
      const picked = await showOpenDialog({
        title: 'Choose the XJ Selector library folder',
        defaultPath: library.libraryDir,
        properties: ['openDirectory', 'createDirectory'],
      })
      const dir = picked.filePaths[0]
      if (picked.canceled || !dir) return null
      // The setting is written by the store at the one safe moment: after the new folder is complete, before the
      // old one is touched. If it cannot be written the move is undone and this call rejects.
      const { snapshot } = await library.moveTo(dir, (libraryDir) => settings.setLibraryDir(libraryDir))
      return snapshot
    },

    reveal: async (id) => {
      let target = library.libraryDir
      if (id === REVEAL_DOWNLOADS) {
        // The one folder name the renderer may ask for; the path is built here. It may not exist yet (nothing was
        // ever kept), and opening the library instead would leave the human looking for a folder that is not there.
        target = downloadsDirOf(library.libraryDir)
        await fs.mkdir(target, { recursive: true })
      } else if (id !== undefined && id !== null) {
        // A file left where the DJ keeps it: that is the place to show, with the file selected.
        const original = library.referencedPathOf(recordId(id))
        if (original) {
          shell.showItemInFolder(original)
          return
        }
        const dir = library.recordDirOf(recordId(id))
        // A record without audio has no folder yet; show the library instead of failing.
        if (await pathExists(dir)) target = dir
      }
      const failure = await shell.openPath(target)
      if (failure) throw new Error(`Could not open ${target}: ${failure}`)
    },

    createLocalPlaylist: (name) => library.createLocalPlaylist(asString(name, 'Playlist name', { max: 200 })),
    renamePlaylist: (id, name) => library.renamePlaylist(playlistId(id), asString(name, 'Playlist name', { max: 200 })),
    deletePlaylist: async (id) => {
      const deleted = playlistId(id)
      await library.deletePlaylist(deleted)
      // Readers tolerate a remembered playlist that is gone, but there is no reason to keep remembering it.
      if (settings.get().lastPlaylistId === deleted) {
        const next = await settings.set({ lastPlaylistId: undefined }).catch(() => null)
        if (next) ctx.broadcast({ type: 'settings-changed', settings: next })
      }
    },
    // That the playlist is a local one is checked by the store, inside the mutation.
    addToPlaylist: (id, ids) => library.addToPlaylist(playlistId(id), recordIds(ids)),
    removeFromPlaylist: (id, ids) => library.removeFromPlaylist(playlistId(id), recordIds(ids)),

    importFiles: async (id, filePaths) => {
      const target = playlistId(id)
      let paths: string[]
      if (filePaths === undefined || filePaths === null) {
        const picked = await showOpenDialog({
          title: 'Import audio files',
          filters: AUDIO_FILTERS,
          properties: ['openFile', 'multiSelections'],
        })
        if (picked.canceled) return []
        paths = picked.filePaths
      } else {
        paths = asStringArray(filePaths, 'filePaths', { max: 4096 }, MAX_IMPORT_FILES)
      }
      if (paths.length === 0) return []
      return library.importFiles(target, paths)
    },

    importPaths: async (given, rawOptions) => {
      const options = asObject(rawOptions, 'options')
      const id = importId(options.importId)
      let target: string | undefined
      if (options.playlistId !== undefined && options.playlistId !== null) {
        target = playlistId(options.playlistId)
        if (library.getPlaylist(target)?.provider !== 'local') throw new ValidationError('Files can only be imported into a local playlist')
      }
      let paths: string[]
      if (given === undefined || given === null) {
        const pick = options.pick === undefined ? 'files' : asOneOf(options.pick, 'options.pick', ['files', 'folder'] as const)
        // One dialog cannot offer files and folders together on Windows and Linux, hence two entries in the UI.
        const picked = await showOpenDialog(
          pick === 'folder'
            ? { title: 'Add a folder of music', properties: ['openDirectory', 'multiSelections'] }
            : { title: 'Add music files', filters: AUDIO_FILTERS, properties: ['openFile', 'multiSelections'] },
        )
        if (picked.canceled || picked.filePaths.length === 0) return null
        paths = picked.filePaths
      } else {
        paths = asStringArray(given, 'paths', { max: 4096 }, MAX_IMPORT_SOURCES)
      }
      // Asked for with this import, else as last chosen; copying, as before the choice existed, when nothing was.
      const mode = options.mode === undefined || options.mode === null ? (settings.get().importMode ?? 'copy') : asOneOf(options.mode, 'options.mode', IMPORT_MODES)
      const result = await importer.run(paths, { importId: id, mode, ...(target ? { playlistId: target } : {}) })
      // Usage reporting (a no-op unless the person said yes to it): that an import ran, whether a file in it could
      // not be taken, and whether the demo edition's library was full. Three yes-or-no facts; nothing of the files.
      ctx.usage.note('import')
      if (result.skipped.some((skip) => isImportFailure(skip.reason))) ctx.usage.note('import-failed')
      if (result.skipped.some((skip) => skip.reason === 'demo-limit')) ctx.usage.note('library-full')
      return result
    },
    cancelImport: async (id) => {
      importer.cancel(importId(id))
    },

    // The file object is validated field by field in the store (sanitiseBufferImport), like prep and analysis.
    importBuffer: (id, file) => library.importBuffer(playlistId(id), file),

    attachAudio: async (id, filePath) => {
      const target = recordId(id)
      let path: string
      if (filePath === undefined || filePath === null) {
        const picked = await showOpenDialog({
          title: 'Choose the audio file for this record',
          filters: AUDIO_FILTERS,
          properties: ['openFile'],
        })
        const first = picked.filePaths[0]
        if (picked.canceled || !first) return null
        path = first
      } else {
        path = sourcePath(filePath, 'filePath')
      }
      // Decided before the attach: afterwards the question would be asked of a library that has already changed.
      const kept = await isKeptDownload(library.libraryDir, path)
      // A download the app kept is always taken into the library: the kept copy is deleted afterwards, and a
      // record must never point at a file that is about to go.
      if (!kept && settings.get().importMode === 'reference') {
        await library.trust.add([dirname(path)])
        return library.attachReference(target, path)
      }
      const record = await library.attachAudio(target, path)
      // The library now holds its own copy, so the one kept for a manual attach has done its job. Failing to
      // remove it must not turn a successful attach into an error; it is merely offered again.
      if (kept) await forgetKeptDownload(library.libraryDir, path, true).catch(() => undefined)
      return record
    },

    listKeptDownloads: async () => {
      // Only downloads whose record still exists are on offer; the rest stay in the folder as plain files.
      return (await listKeptDownloads(library.libraryDir)).filter((kept) => library.hasRecord(kept.recordId))
    },
    dismissKeptDownloads: async (id) => {
      await dismissKeptDownloadsOf(library.libraryDir, recordId(id))
    },

    detachAudio: (id) => library.detachAudio(recordId(id)),

    copyIntoLibrary: (ids) => library.consolidate(recordIds(ids)),

    findMissingAudio: async () => {
      const picked = await showOpenDialog({ title: 'Where is the music now?', properties: ['openDirectory', 'multiSelections'] })
      if (picked.canceled || picked.filePaths.length === 0) return null
      // Chosen in a native dialog: these are folders the DJ wants music read from (the store trusts them).
      return library.findMissing(picked.filePaths)
    },

    locateAudio: async (id, rawOptions) => {
      const target = recordId(id)
      const acceptDifferent = rawOptions !== undefined && rawOptions !== null && asObject(rawOptions, 'options').acceptDifferent === true
      // Only a file this DJ picked a moment ago, in the dialog below, can be accepted as different audio.
      let path = acceptDifferent ? differentPick.get(target) : undefined
      differentPick.delete(target)
      if (!path) {
        const picked = await showOpenDialog({ title: "Where is this record's file now?", filters: AUDIO_FILTERS, properties: ['openFile'] })
        const first = picked.filePaths[0]
        if (picked.canceled || !first) return null
        path = first
      }
      await library.trust.add([dirname(path)])
      const outcome = await library.relocate(target, path, acceptDifferent)
      if (outcome === 'different') {
        differentPick.set(target, path)
        const result: RelocateResult = { found: [], stillMissing: [target], differentAudio: true }
        return result
      }
      return { found: [target], stillMissing: [] }
    },

    trustAudioFolder: async () => {
      const picked = await showOpenDialog({ title: 'Allow XJ Selector to read music from this folder', properties: ['openDirectory', 'multiSelections'] })
      if (picked.canceled || picked.filePaths.length === 0) return null
      await library.trust.add(picked.filePaths)
      await library.refreshAudio()
      return library.snapshot()
    },

    refreshAudio: async () => {
      await library.refreshAudio()
      return library.snapshot()
    },
    updateRecord: (id, patch) => library.updateRecord(recordId(id), asObject(patch, 'patch')),
    savePrep: (id, prep) => library.savePrep(recordId(id), prep),
    setAudioInfo: (id, info, audioImportedAt) => library.setAudioInfo(recordId(id), asObject(info, 'info'), audioImportedAt),
    deleteRecord: (id) => library.deleteRecord(recordId(id)),

    getAnalysis: (id) => library.getAnalysis(recordId(id)),
    saveAnalysis: (id, analysis, audioImportedAt) => library.saveAnalysis(recordId(id), analysis, audioImportedAt),
    getWaveform: (id) => library.getWaveform(recordId(id)),
    saveWaveform: (id, waveform, audioImportedAt) => library.saveWaveform(recordId(id), waveform, audioImportedAt),
    setAnalysisFailure: async (id, message, audioImportedAt) => {
      const record = await library.setAnalysisFailure(recordId(id), message, audioImportedAt)
      // Written down as failed (the row now says "Can't read file"), not cleared: one failure, for usage reporting.
      if (record.analysisError) ctx.usage.note('analysis-failed')
      return record
    },
  }
}
