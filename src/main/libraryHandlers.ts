import { dialog, shell, type OpenDialogOptions } from 'electron'
import { AUDIO_EXTENSIONS } from '@shared/types'
import type { MainContext, NamespaceHandlers } from './context'
import { pathExists } from './store/atomicFile'
import { ValidationError, asId, asObject, asString, asStringArray } from './validate'

const MAX_IMPORT_FILES = 2000
const AUDIO_FILTERS = [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS] }]

/**
 * The `library` namespace. Ids are checked for shape here and for existence by
 * the store. File paths normally come from the pickers shown here; paths sent
 * by the renderer (drag and drop) are accepted only as sources to copy from,
 * and the store insists on an absolute path to an existing, non-empty file
 * with an audio extension. The renderer can never name a destination path.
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

  return {
    get: () => library.snapshot(),

    chooseDir: async () => {
      const picked = await showOpenDialog({
        title: 'Choose the Selector library folder',
        defaultPath: library.libraryDir,
        properties: ['openDirectory', 'createDirectory'],
      })
      const dir = picked.filePaths[0]
      if (picked.canceled || !dir) return null
      const { snapshot } = await library.moveTo(dir)
      await settings.setLibraryDir(library.libraryDir)
      return snapshot
    },

    reveal: async (id) => {
      let target = library.libraryDir
      if (id !== undefined && id !== null) {
        const dir = library.recordDirOf(recordId(id))
        // A record without audio has no folder yet; show the library instead of failing.
        if (await pathExists(dir)) target = dir
      }
      const failure = await shell.openPath(target)
      if (failure) throw new Error(`Could not open ${target}: ${failure}`)
    },

    createLocalPlaylist: (name) => library.createLocalPlaylist(asString(name, 'Playlist name', { max: 200 })),
    renamePlaylist: (id, name) => library.renamePlaylist(playlistId(id), asString(name, 'Playlist name', { max: 200 })),
    deletePlaylist: (id) => library.deletePlaylist(playlistId(id)),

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
      return library.attachAudio(target, path)
    },

    detachAudio: (id) => library.detachAudio(recordId(id)),
    updateRecord: (id, patch) => library.updateRecord(recordId(id), asObject(patch, 'patch')),
    savePrep: (id, prep) => library.savePrep(recordId(id), prep),
    setAudioInfo: (id, info) => library.setAudioInfo(recordId(id), asObject(info, 'info')),
    deleteRecord: (id) => library.deleteRecord(recordId(id)),

    getAnalysis: (id) => library.getAnalysis(recordId(id)),
    saveAnalysis: (id, analysis) => library.saveAnalysis(recordId(id), analysis),
    getWaveform: (id) => library.getWaveform(recordId(id)),
    saveWaveform: (id, waveform) => library.saveWaveform(recordId(id), waveform),
  }
}
