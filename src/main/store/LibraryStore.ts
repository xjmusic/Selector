import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  LibrarySnapshot,
  Playlist,
  PlaylistId,
  RecordAnalysis,
  RecordAudio,
  RecordId,
  RemoteTrack,
  SelectorRecord,
  SyncProvider,
  WaveformData,
} from '@shared/types'
import {
  ValidationError,
  asFiniteNumber,
  asId,
  asInteger,
  asObject,
  asOneOf,
  asString,
  asStringArray,
} from '../validate'
import { SerialQueue, backupPathOf, moveFile, pathExists, readJsonWithBackup, writeFileAtomic } from './atomicFile'
import { audioFormatOf, guessTagsFromFileName, sanitiseFileName } from './audioFiles'
import {
  LIBRARY_SCHEMA_VERSION,
  NewerSchemaError,
  SYNC_PROVIDERS,
  parseLibraryFile,
  sanitiseAnalysis,
  sanitiseBufferImport,
  sanitisePrep,
  sanitiseRemoteTrack,
  sanitiseWaveform,
  type LibraryFile,
} from './sanitise'
import { RecordMatcher } from './trackMatching'
import { decodeWaveform, encodeWaveform } from './waveformCodec'

const LIBRARY_FILE = 'library.json'
const RECORDS_DIR = 'records'
const ANALYSIS_FILE = 'analysis.json'
const WAVEFORM_FILE = 'waveform.bin'
const MAX_NAME = 200

/** How the library on disk was found when it was opened. */
export type LibraryRecovery =
  /** library.json was read normally (or the folder was new). */
  | 'none'
  /** library.json was missing or corrupt; library.json.bak was used. */
  | 'backup'
  /** Neither file was usable; the unusable file was set aside and an empty library started. */
  | 'reset'

export interface RemotePlaylistMeta {
  provider: SyncProvider
  remoteId: string
  name: string
  owner?: string
  imageUrl?: string
  url?: string
}

export interface MergeResult {
  /** Records created because the track had never been seen (README 7a/7b). */
  newRecords: number
  /** Existing records newly linked to this playlist instead of being duplicated. */
  linkedRecords: number
  /** Records no longer in the remote playlist that were kept (they have audio or another playlist). */
  unlinkedRecords: number
  /** Records no longer in any playlist and without audio, removed from the library. */
  removedRecords: number
}

export interface DownloadedAudioInfo {
  origin: 'beatport'
  beatportUrl?: string
  /** Name to store the file under; defaults to the temp file's own name. */
  fileName?: string
}

export interface MoveResult {
  snapshot: LibrarySnapshot
  /** True when the target already held a library, which was opened as-is. */
  adopted: boolean
}

export type RecordPatch = Partial<Pick<SelectorRecord, 'title' | 'artists' | 'album'>>
export type AudioInfo = Pick<RecordAudio, 'durationSec' | 'sampleRate' | 'channels'>

interface Transaction {
  lib: LibraryFile
  /**
   * File-system cleanup that must only happen once the new library.json is on
   * disk (deleting a folder before that could lose audio if the write fails).
   */
  afterCommit(task: () => Promise<void>): void
}

const emptyLibrary = (): LibraryFile => ({ schemaVersion: LIBRARY_SCHEMA_VERSION, records: [], playlists: [] })

const clone = <T>(value: T): T => structuredClone(value)

function requireRecord(lib: LibraryFile, recordId: RecordId): SelectorRecord {
  const record = lib.records.find((r) => r.id === recordId)
  if (!record) throw new ValidationError(`Record not found: ${recordId}`)
  return record
}

function requirePlaylist(lib: LibraryFile, playlistId: PlaylistId): Playlist {
  const playlist = lib.playlists.find((p) => p.id === playlistId)
  if (!playlist) throw new ValidationError(`Playlist not found: ${playlistId}`)
  return playlist
}

/** updatedAt must change on every mutation, even two within the same millisecond. */
function touch(record: SelectorRecord): void {
  const now = Date.now()
  const previous = Date.parse(record.updatedAt)
  record.updatedAt = new Date(Number.isFinite(previous) && previous >= now ? previous + 1 : now).toISOString()
}

const cleanName = (value: unknown, name: string): string => asString(value, name, { max: MAX_NAME }).trim()

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Drops references that point nowhere, so one bad edit of library.json cannot crash consumers. */
function repair(lib: LibraryFile): LibraryFile {
  const recordIds = new Set(lib.records.map((r) => r.id))
  const playlistIds = new Set(lib.playlists.map((p) => p.id))
  for (const playlist of lib.playlists) {
    playlist.recordIds = [...new Set(playlist.recordIds.filter((id) => recordIds.has(id)))]
    playlist.syncEnabled = playlist.provider !== 'local' && playlist.syncEnabled === true
  }
  for (const record of lib.records) {
    record.prep.confirmed = record.prep.confirmed === true && !!record.audio
    for (const source of record.sources) {
      source.playlistIds = Array.isArray(source.playlistIds) ? source.playlistIds.filter((id) => playlistIds.has(id)) : []
    }
  }
  lib.schemaVersion = LIBRARY_SCHEMA_VERSION
  return lib
}

async function removeQuietly(path: string): Promise<void> {
  // Retries cover Windows, where a file the renderer is still streaming cannot be deleted immediately.
  await fs.rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }).catch(() => undefined)
}

/** Relative path → size for every file under `root` (empty if it does not exist). */
async function listFiles(root: string): Promise<Map<string, number>> {
  const files = new Map<string, number>()
  const walk = async (dir: string): Promise<void> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else files.set(relative(root, full), (await fs.stat(full)).size)
    }
  }
  await walk(root)
  return files
}

/**
 * The music library on local disk (README 2):
 *
 *   <libraryDir>/library.json                    { schemaVersion, records, playlists }
 *   <libraryDir>/library.json.bak                previous good library.json
 *   <libraryDir>/records/<recordId>/<audio file>
 *   <libraryDir>/records/<recordId>/analysis.json
 *   <libraryDir>/records/<recordId>/waveform.bin (see waveformCodec.ts)
 *
 * The in-memory state is replaced wholesale by each mutation and only after
 * the new library.json has been written, so a failed mutation changes nothing.
 * Emits `changed` with a fresh LibrarySnapshot after every committed mutation.
 */
export class LibraryStore extends EventEmitter<{ changed: [LibrarySnapshot] }> {
  private readonly queue = new SerialQueue()

  private constructor(
    private dir: string,
    private state: LibraryFile,
    /** What happened to library.json when this store was opened. */
    readonly recovery: LibraryRecovery,
  ) {
    super()
  }

  /** Opens (creating if needed) the library in `libraryDir`. */
  static async open(libraryDir: string): Promise<LibraryStore> {
    const dir = resolve(libraryDir)
    const { state, recovery } = await LibraryStore.load(dir, { resetIfUnrecoverable: true })
    return new LibraryStore(dir, state, recovery)
  }

  private static async load(
    dir: string,
    options: { resetIfUnrecoverable: boolean },
  ): Promise<{ state: LibraryFile; recovery: LibraryRecovery }> {
    await fs.mkdir(join(dir, RECORDS_DIR), { recursive: true })
    const filePath = join(dir, LIBRARY_FILE)
    const read = await readJsonWithBackup(filePath, parseLibraryFile, (error) => error instanceof NewerSchemaError)
    const write = (state: LibraryFile): Promise<void> => writeFileAtomic(filePath, JSON.stringify(state, null, 2))

    if (read.value && read.source === 'primary') return { state: repair(read.value), recovery: 'none' }
    if (read.value) {
      // Rewrite the primary from the backup but leave the .bak alone: it is the only proven-good copy.
      const state = repair(read.value)
      await write(state)
      return { state, recovery: 'backup' }
    }
    if (read.unrecoverable) {
      if (!options.resetIfUnrecoverable) {
        throw new Error(`The library in ${dir} is damaged: neither library.json nor its backup can be read`)
      }
      // Never overwrite data we could not read; a human may still be able to rescue it.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      for (const path of [filePath, backupPathOf(filePath)]) {
        if (await pathExists(path)) await fs.rename(path, `${path}.corrupt-${stamp}`)
      }
    }
    const state = emptyLibrary()
    await write(state)
    return { state, recovery: read.unrecoverable ? 'reset' : 'none' }
  }

  // ------------------------------------------------------------------ reads

  get libraryDir(): string {
    return this.dir
  }

  /** A deep copy: callers may keep or modify it freely. */
  snapshot(): LibrarySnapshot {
    return { libraryDir: this.dir, records: clone(this.state.records), playlists: clone(this.state.playlists) }
  }

  getRecord(recordId: RecordId): SelectorRecord | undefined {
    const record = this.state.records.find((r) => r.id === recordId)
    return record ? clone(record) : undefined
  }

  getPlaylist(playlistId: PlaylistId): Playlist | undefined {
    const playlist = this.state.playlists.find((p) => p.id === playlistId)
    return playlist ? clone(playlist) : undefined
  }

  findRemotePlaylist(provider: SyncProvider, remoteId: string): Playlist | undefined {
    const playlist = this.state.playlists.find((p) => p.provider === provider && p.remoteId === remoteId)
    return playlist ? clone(playlist) : undefined
  }

  hasRecord(recordId: RecordId): boolean {
    return this.state.records.some((r) => r.id === recordId)
  }

  /** Folder of a record. Throws on ids that could escape the records folder. */
  recordDirOf(recordId: RecordId): string {
    return join(this.dir, RECORDS_DIR, asId(recordId, 'recordId'))
  }

  /** Absolute path of the record's audio file, or null if it has none (or the record is unknown). */
  audioPathOf(recordId: RecordId): string | null {
    const record = this.state.records.find((r) => r.id === recordId)
    const fileName = record?.audio?.fileName
    if (!record || !fileName) return null
    // library.json can be edited or adopted from elsewhere: never let a stored name point outside the record's folder.
    if (basename(fileName) !== fileName || fileName === '.' || fileName === '..') return null
    try {
      return join(this.recordDirOf(record.id), fileName)
    } catch {
      return null
    }
  }

  /** Resolves once every mutation queued so far has been written. */
  flush(): Promise<void> {
    return this.queue.idle()
  }

  // -------------------------------------------------------------- mutations

  private async persist(lib: LibraryFile, dir = this.dir): Promise<void> {
    await writeFileAtomic(join(dir, LIBRARY_FILE), JSON.stringify(lib, null, 2), { keepBackup: true })
  }

  private emitChanged(): void {
    this.emit('changed', this.snapshot())
  }

  /**
   * Runs `change` against a private copy of the library, one mutation at a
   * time, and commits it (write → swap → emit) only if it did not throw.
   * The result is cloned so callers never hold references into the state.
   */
  private mutate<T>(change: (tx: Transaction) => T | Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      const lib = clone(this.state)
      const cleanups: (() => Promise<void>)[] = []
      const result = await change({ lib, afterCommit: (task) => cleanups.push(task) })
      await this.persist(lib)
      this.state = lib
      for (const cleanup of cleanups) await cleanup().catch(() => undefined)
      this.emitChanged()
      return clone(result)
    })
  }

  /** Removes a record from the draft, its playlists, and (after commit) its folder. */
  private dropRecord(tx: Transaction, recordId: RecordId): void {
    tx.lib.records = tx.lib.records.filter((r) => r.id !== recordId)
    for (const playlist of tx.lib.playlists) {
      if (playlist.recordIds.includes(recordId)) playlist.recordIds = playlist.recordIds.filter((id) => id !== recordId)
    }
    const dir = this.recordDirOf(recordId)
    tx.afterCommit(() => removeQuietly(dir))
  }

  /**
   * Records `recordIds` have just left `playlistId`. Those with no audio and no
   * other playlist are removed (nothing of value is lost: they can be re-synced);
   * the rest only lose the link. Returns how many were removed.
   */
  private releaseFromPlaylist(tx: Transaction, playlistId: PlaylistId, recordIds: Iterable<RecordId>): number {
    const stillListed = new Set<RecordId>()
    for (const playlist of tx.lib.playlists) {
      if (playlist.id !== playlistId) for (const id of playlist.recordIds) stillListed.add(id)
    }
    let removed = 0
    for (const recordId of recordIds) {
      const record = tx.lib.records.find((r) => r.id === recordId)
      if (!record) continue
      if (!record.audio && !stillListed.has(recordId)) {
        this.dropRecord(tx, recordId)
        removed++
        continue
      }
      for (const source of record.sources) {
        source.playlistIds = source.playlistIds.filter((id) => id !== playlistId)
      }
      touch(record)
    }
    return removed
  }

  // -------------------------------------------------------------- playlists

  async createLocalPlaylist(name: string): Promise<Playlist> {
    const cleaned = cleanName(name, 'Playlist name')
    return this.mutate(({ lib }) => {
      const playlist: Playlist = { id: randomUUID(), provider: 'local', name: cleaned, recordIds: [], syncEnabled: false }
      lib.playlists.push(playlist)
      return playlist
    })
  }

  async renamePlaylist(playlistId: PlaylistId, name: string): Promise<void> {
    const cleaned = cleanName(name, 'Playlist name')
    return this.mutate(({ lib }) => {
      requirePlaylist(lib, playlistId).name = cleaned
    })
  }

  /** Removes the playlist; records in no other playlist and without audio go with it. */
  async deletePlaylist(playlistId: PlaylistId): Promise<void> {
    return this.mutate((tx) => {
      const playlist = requirePlaylist(tx.lib, playlistId)
      tx.lib.playlists = tx.lib.playlists.filter((p) => p.id !== playlistId)
      this.releaseFromPlaylist(tx, playlistId, playlist.recordIds)
    })
  }

  /** Creates or updates (name, owner, artwork, url) the Selector playlist mirroring a remote one. */
  async upsertRemotePlaylist(meta: RemotePlaylistMeta): Promise<Playlist> {
    const input = asObject(meta, 'meta')
    const provider = asOneOf(input.provider, 'meta.provider', SYNC_PROVIDERS)
    const remoteId = asString(input.remoteId, 'meta.remoteId', { max: 500 })
    const name = asString(input.name, 'meta.name', { max: 1000, allowEmpty: true }).trim().slice(0, MAX_NAME) || 'Untitled playlist'
    const optional = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim() !== '' ? value.slice(0, 4000) : undefined
    const owner = optional(input.owner)
    const imageUrl = optional(input.imageUrl)
    const url = optional(input.url)
    return this.mutate(({ lib }) => {
      let playlist = lib.playlists.find((p) => p.provider === provider && p.remoteId === remoteId)
      if (!playlist) {
        playlist = { id: randomUUID(), provider, remoteId, name, recordIds: [], syncEnabled: false }
        lib.playlists.push(playlist)
      }
      playlist.name = name
      // The remote is authoritative: a field it no longer reports is cleared.
      if (owner) playlist.owner = owner
      else delete playlist.owner
      if (imageUrl) playlist.imageUrl = imageUrl
      else delete playlist.imageUrl
      if (url) playlist.url = url
      else delete playlist.url
      return playlist
    })
  }

  async setPlaylistSync(playlistId: PlaylistId, enabled: boolean): Promise<Playlist> {
    return this.mutate(({ lib }) => {
      const playlist = requirePlaylist(lib, playlistId)
      if (playlist.provider === 'local') throw new ValidationError('Local playlists cannot be synced')
      playlist.syncEnabled = enabled === true
      return playlist
    })
  }

  /** Records the outcome of a sync: success stamps lastSyncedAt, failure keeps it and stores the error. */
  async markPlaylistSynced(playlistId: PlaylistId, error?: string): Promise<Playlist> {
    return this.mutate(({ lib }) => {
      const playlist = requirePlaylist(lib, playlistId)
      if (error !== undefined && error !== '') {
        playlist.lastSyncError = String(error).slice(0, 2000)
      } else {
        playlist.lastSyncedAt = new Date().toISOString()
        delete playlist.lastSyncError
      }
      return playlist
    })
  }

  /**
   * Makes the playlist mirror `tracks` (the complete, ordered remote listing).
   * README 7a/7b: an unseen track becomes a new record linked to the playlist;
   * a known one (same provider track, ISRC, or artist + title) is linked, not
   * duplicated. Records that left the remote playlist are unlinked, and removed
   * only if they have no audio and no other playlist.
   */
  async mergePlaylistTracks(playlistId: PlaylistId, tracks: RemoteTrack[]): Promise<MergeResult> {
    if (!Array.isArray(tracks)) throw new ValidationError('tracks must be an array')
    const cleaned = tracks.map(sanitiseRemoteTrack)
    return this.mutate((tx) => {
      const playlist = requirePlaylist(tx.lib, playlistId)
      if (playlist.provider === 'local') throw new ValidationError('Tracks can only be merged into a synced playlist')
      const before = new Set(playlist.recordIds)
      const matcher = new RecordMatcher(tx.lib.records)
      const ordered: RecordId[] = []
      const listed = new Set<RecordId>()
      const result: MergeResult = { newRecords: 0, linkedRecords: 0, unlinkedRecords: 0, removedRecords: 0 }

      for (const track of cleaned) {
        if (track.provider !== playlist.provider) {
          throw new ValidationError(`A ${track.provider} track cannot be merged into a ${playlist.provider} playlist`)
        }
        let record = matcher.find(track)
        if (!record) {
          const now = new Date().toISOString()
          record = {
            id: randomUUID(),
            title: track.title,
            artists: track.artists,
            ...(track.album ? { album: track.album } : {}),
            ...(track.durationMs !== undefined ? { providerDurationMs: track.durationMs } : {}),
            ...(track.isrc ? { isrc: track.isrc } : {}),
            ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
            sources: [],
            prep: { markers: [], confirmed: false },
            createdAt: now,
            updatedAt: now,
          }
          tx.lib.records.push(record)
          result.newRecords++
          linkTrack(record, track, playlistId)
        } else {
          if (!before.has(record.id) && !listed.has(record.id)) result.linkedRecords++
          if (linkTrack(record, track, playlistId)) touch(record)
        }
        // Re-index: the record may have gained a source or an ISRC that a later track matches.
        matcher.add(record)
        if (!listed.has(record.id)) {
          listed.add(record.id)
          ordered.push(record.id)
        }
      }

      playlist.recordIds = ordered
      const gone = [...before].filter((id) => !listed.has(id))
      result.removedRecords = this.releaseFromPlaylist(tx, playlistId, gone)
      result.unlinkedRecords = gone.length - result.removedRecords
      return result
    })
  }

  // ---------------------------------------------------------------- records

  /**
   * One new record per file in the given local playlist; the files are copied
   * into the library. All paths are checked before anything is copied.
   */
  async importFiles(playlistId: PlaylistId, filePaths: string[]): Promise<SelectorRecord[]> {
    const target = this.state.playlists.find((p) => p.id === playlistId)
    if (!target) throw new ValidationError(`Playlist not found: ${playlistId}`)
    if (target.provider !== 'local') throw new ValidationError('Files can only be imported into a local playlist')
    if (!Array.isArray(filePaths)) throw new ValidationError('filePaths must be an array')

    const sources = await Promise.all(filePaths.map((filePath) => this.inspectSourceFile(filePath)))
    const staged: { record: SelectorRecord; dir: string }[] = []
    try {
      for (const source of sources) {
        const id = randomUUID()
        const dir = this.recordDirOf(id)
        const fileName = sanitiseFileName(source.path)
        await fs.mkdir(dir, { recursive: true })
        const tags = guessTagsFromFileName(source.path)
        const now = new Date().toISOString()
        staged.push({
          dir,
          record: {
            id,
            title: tags.title,
            artists: tags.artists,
            sources: [{ provider: 'local', trackId: randomUUID(), playlistIds: [playlistId] }],
            audio: { fileName, format: source.format, sizeBytes: source.sizeBytes, importedAt: now, origin: 'manual' },
            prep: { markers: [], confirmed: false },
            createdAt: now,
            updatedAt: now,
          },
        })
        await fs.copyFile(source.path, join(dir, fileName))
      }
      return await this.mutate(({ lib }) => {
        // Re-checked inside the queue: the playlist may have been deleted while the files were copying.
        const playlist = requirePlaylist(lib, playlistId)
        if (playlist.provider !== 'local') throw new ValidationError('Files can only be imported into a local playlist')
        for (const { record } of staged) {
          lib.records.push(record)
          playlist.recordIds.push(record.id)
        }
        return staged.map(({ record }) => record)
      })
    } catch (error) {
      await Promise.all(staged.map(({ dir }) => removeQuietly(dir)))
      throw error
    }
  }

  /**
   * One new record in the given local playlist from audio bytes made inside the
   * app (the synthesized demo records). The file is complete on disk before the
   * record that refers to it exists, and is removed again if the commit fails.
   */
  async importBuffer(playlistId: PlaylistId, file: unknown): Promise<SelectorRecord> {
    const target = this.state.playlists.find((p) => p.id === playlistId)
    if (!target) throw new ValidationError(`Playlist not found: ${playlistId}`)
    if (target.provider !== 'local') throw new ValidationError('Files can only be imported into a local playlist')
    const { fileName, format, bytes, title, artists } = sanitiseBufferImport(file)

    const id = randomUUID()
    const dir = this.recordDirOf(id)
    try {
      await writeFileAtomic(join(dir, fileName), bytes)
      const now = new Date().toISOString()
      const record: SelectorRecord = {
        id,
        title,
        artists,
        sources: [{ provider: 'local', trackId: randomUUID(), playlistIds: [playlistId] }],
        audio: { fileName, format, sizeBytes: bytes.byteLength, importedAt: now, origin: 'manual' },
        prep: { markers: [], confirmed: false },
        createdAt: now,
        updatedAt: now,
      }
      return await this.mutate(({ lib }) => {
        // Re-checked inside the queue: the playlist may have been deleted while the file was being written.
        const playlist = requirePlaylist(lib, playlistId)
        if (playlist.provider !== 'local') throw new ValidationError('Files can only be imported into a local playlist')
        lib.records.push(record)
        playlist.recordIds.push(record.id)
        return record
      })
    } catch (error) {
      await removeQuietly(dir)
      throw error
    }
  }

  private async inspectSourceFile(filePath: string): Promise<{ path: string; format: RecordAudio['format']; sizeBytes: number }> {
    if (typeof filePath !== 'string' || filePath === '' || !isAbsolute(filePath)) {
      throw new ValidationError('Audio file path must be an absolute path')
    }
    const path = resolve(filePath)
    const format = audioFormatOf(path)
    const stat = await fs.stat(path).catch(() => null)
    if (!stat || !stat.isFile()) throw new ValidationError(`Audio file not found: ${path}`)
    if (stat.size === 0) throw new ValidationError(`Audio file is empty: ${path}`)
    return { path, format, sizeBytes: stat.size }
  }

  /** Copies `filePath` into the library as the record's audio, replacing any previous audio. */
  async attachAudio(recordId: RecordId, filePath: string): Promise<SelectorRecord> {
    const source = await this.inspectSourceFile(filePath)
    if (isInside(join(this.dir, RECORDS_DIR), source.path)) {
      throw new ValidationError('That file is already inside the library; choose the original file instead')
    }
    return this.installAudio(recordId, source.path, sanitiseFileName(source.path), 'copy', { origin: 'manual' })
  }

  /**
   * Moves a finished download into the library as the record's audio
   * (README 7c). The temp file is consumed on success and left alone on failure.
   */
  async attachDownloadedAudio(recordId: RecordId, tempFilePath: string, info: DownloadedAudioInfo): Promise<SelectorRecord> {
    const details = asObject(info, 'info')
    if (details.origin !== 'beatport') throw new ValidationError('info.origin must be "beatport"')
    const beatportUrl =
      typeof details.beatportUrl === 'string' && details.beatportUrl !== '' ? details.beatportUrl.slice(0, 4000) : undefined
    const fileName = sanitiseFileName(
      typeof details.fileName === 'string' && details.fileName !== '' ? details.fileName : tempFilePath,
    )
    audioFormatOf(fileName)
    if (typeof tempFilePath !== 'string' || !isAbsolute(tempFilePath)) {
      throw new ValidationError('Downloaded file path must be an absolute path')
    }
    const stat = await fs.stat(tempFilePath).catch(() => null)
    if (!stat || !stat.isFile() || stat.size === 0) throw new ValidationError(`Downloaded file not found: ${tempFilePath}`)
    return this.installAudio(recordId, resolve(tempFilePath), fileName, 'move', {
      origin: 'beatport',
      ...(beatportUrl ? { beatportUrl } : {}),
    })
  }

  private async installAudio(
    recordId: RecordId,
    sourcePath: string,
    fileName: string,
    transfer: 'copy' | 'move',
    provenance: Pick<RecordAudio, 'origin' | 'beatportUrl'>,
  ): Promise<SelectorRecord> {
    if (!this.hasRecord(recordId)) throw new ValidationError(`Record not found: ${recordId}`)
    const format = audioFormatOf(fileName)
    const dir = this.recordDirOf(recordId)
    await fs.mkdir(dir, { recursive: true })
    // Staged under a name no record refers to, so a failure leaves the current audio untouched.
    const stagedPath = join(dir, `.incoming-${randomUUID()}`)
    let placedPath = stagedPath
    if (transfer === 'copy') await fs.copyFile(sourcePath, stagedPath)
    else await moveFile(sourcePath, stagedPath)
    try {
      const sizeBytes = (await fs.stat(stagedPath)).size
      return await this.mutate(async (tx) => {
        const record = requireRecord(tx.lib, recordId)
        const previous = record.audio?.fileName
        // Never reuse the name of a file already there: the renderer may still be
        // streaming the old audio (Windows would refuse the replace), and a failed
        // commit must leave that old file intact.
        const finalName = await uniqueFileName(dir, fileName)
        await fs.rename(stagedPath, join(dir, finalName))
        placedPath = join(dir, finalName)
        record.audio = { fileName: finalName, format, sizeBytes, importedAt: new Date().toISOString(), ...provenance }
        // New audio invalidates everything derived from the old audio, and the
        // human must look at the grid again before the record may be played.
        delete record.analysisKey
        delete record.key
        record.prep.confirmed = false
        touch(record)
        tx.afterCommit(async () => {
          if (previous && previous !== finalName && basename(previous) === previous) await removeQuietly(join(dir, previous))
          await removeQuietly(join(dir, ANALYSIS_FILE))
          await removeQuietly(join(dir, WAVEFORM_FILE))
        })
        return record
      })
    } catch (error) {
      if (transfer === 'move' && (await pathExists(placedPath))) {
        // Hand the download back so the caller can retry instead of losing a purchase.
        await moveFile(placedPath, sourcePath).catch(() => undefined)
      }
      await removeQuietly(placedPath)
      throw error
    }
  }

  /** Removes the record's audio file, analysis and waveform; the record goes back to `wanted`. */
  async detachAudio(recordId: RecordId): Promise<void> {
    return this.mutate((tx) => {
      const record = requireRecord(tx.lib, recordId)
      const fileName = record.audio?.fileName
      const dir = this.recordDirOf(recordId)
      delete record.audio
      delete record.analysisKey
      delete record.key
      record.prep.confirmed = false
      touch(record)
      tx.afterCommit(async () => {
        if (fileName && basename(fileName) === fileName) await removeQuietly(join(dir, fileName))
        await removeQuietly(join(dir, ANALYSIS_FILE))
        await removeQuietly(join(dir, WAVEFORM_FILE))
      })
    })
  }

  async updateRecord(recordId: RecordId, patch: RecordPatch): Promise<SelectorRecord> {
    const input = asObject(patch, 'patch')
    const title = input.title === undefined ? undefined : asString(input.title, 'title', { max: 500 }).trim()
    const artists =
      input.artists === undefined
        ? undefined
        : asStringArray(input.artists, 'artists', { max: 300, allowEmpty: true }, 100)
            .map((artist) => artist.trim())
            .filter((artist) => artist !== '')
    // null or '' clears the album.
    const album =
      input.album === undefined ? undefined : input.album === null ? '' : asString(input.album, 'album', { max: 500, allowEmpty: true }).trim()
    return this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (title !== undefined) record.title = title
      if (artists !== undefined) record.artists = artists
      if (album !== undefined) {
        if (album === '') delete record.album
        else record.album = album
      }
      touch(record)
      return record
    })
  }

  /**
   * Replaces the record's preparation (README 8). A changed grid does not
   * delete the cached analysis: `analysisKey` no longer matches the grid, which
   * is how the renderer knows to rebuild it.
   */
  async savePrep(recordId: RecordId, prep: unknown): Promise<SelectorRecord> {
    return this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      record.prep = sanitisePrep(prep, { hasAudio: !!record.audio })
      touch(record)
      return record
    })
  }

  async setAudioInfo(recordId: RecordId, info: AudioInfo): Promise<SelectorRecord> {
    const input = asObject(info, 'info')
    const durationSec =
      input.durationSec === undefined ? undefined : asFiniteNumber(input.durationSec, 'durationSec', { min: 0, max: 360_000 })
    const sampleRate =
      input.sampleRate === undefined ? undefined : asFiniteNumber(input.sampleRate, 'sampleRate', { min: 1000, max: 768_000 })
    const channels = input.channels === undefined ? undefined : asInteger(input.channels, 'channels', { min: 1, max: 64 })
    return this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file')
      if (durationSec !== undefined) record.audio.durationSec = durationSec
      if (sampleRate !== undefined) record.audio.sampleRate = sampleRate
      if (channels !== undefined) record.audio.channels = channels
      touch(record)
      return record
    })
  }

  /** Removes the record, its folder and its playlist memberships. */
  async deleteRecord(recordId: RecordId): Promise<void> {
    return this.mutate((tx) => {
      requireRecord(tx.lib, recordId)
      this.dropRecord(tx, recordId)
    })
  }

  // ------------------------------------------------------ analysis/waveform

  /** Null when there is no cached analysis, or it cannot be read (it is only a cache). */
  async getAnalysis(recordId: RecordId): Promise<RecordAnalysis | null> {
    if (!this.hasRecord(recordId)) throw new ValidationError(`Record not found: ${recordId}`)
    try {
      const text = await fs.readFile(join(this.recordDirOf(recordId), ANALYSIS_FILE), 'utf8')
      return sanitiseAnalysis(JSON.parse(text), recordId)
    } catch {
      return null
    }
  }

  /**
   * Persists the analysis and stamps the record with what list views and
   * `recordStatus` need without loading it: `analysisKey` in the format of
   * `analysisKeyFor` (@shared/grid), built from the analysis's own version so a
   * stale analysis can never pass for a current one, and the musical key.
   */
  async saveAnalysis(recordId: RecordId, analysis: unknown): Promise<SelectorRecord> {
    const cleaned = sanitiseAnalysis(analysis, recordId)
    return this.mutate(async ({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file to analyse')
      await writeFileAtomic(join(this.recordDirOf(recordId), ANALYSIS_FILE), JSON.stringify(cleaned))
      record.analysisKey = `v${cleaned.version}:${cleaned.gridKey}`
      record.key = { tonic: cleaned.key.tonic, mode: cleaned.key.mode, camelot: cleaned.key.camelot }
      touch(record)
      return record
    })
  }

  async getWaveform(recordId: RecordId): Promise<WaveformData | null> {
    if (!this.hasRecord(recordId)) throw new ValidationError(`Record not found: ${recordId}`)
    try {
      return decodeWaveform(await fs.readFile(join(this.recordDirOf(recordId), WAVEFORM_FILE)))
    } catch {
      return null
    }
  }

  async saveWaveform(recordId: RecordId, waveform: unknown): Promise<void> {
    const bytes = encodeWaveform(sanitiseWaveform(waveform))
    // Queued (though library.json does not change) so it cannot race a detach or delete of the same record.
    return this.queue.run(async () => {
      const record = requireRecord(this.state, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file')
      await writeFileAtomic(join(this.recordDirOf(recordId), WAVEFORM_FILE), bytes)
    })
  }

  // ------------------------------------------------------------------- move

  /**
   * Points the store at another folder. If it already holds a library, that
   * library is adopted and the current one is left where it is. Otherwise the
   * current library is copied there, the copy is verified file by file, and
   * only then is the old one removed; any failure leaves the old library
   * intact and in use.
   */
  async moveTo(newDir: string): Promise<MoveResult> {
    if (typeof newDir !== 'string' || !isAbsolute(newDir)) throw new ValidationError('Library folder must be an absolute path')
    const target = resolve(newDir)
    return this.queue.run(async () => {
      const source = this.dir
      if (relative(source, target) === '') return { snapshot: this.snapshot(), adopted: false }
      if (isInside(source, target)) {
        throw new ValidationError('The new library folder cannot be inside the current library folder')
      }
      await fs.mkdir(target, { recursive: true })

      const targetFile = join(target, LIBRARY_FILE)
      if ((await pathExists(targetFile)) || (await pathExists(backupPathOf(targetFile)))) {
        const { state } = await LibraryStore.load(target, { resetIfUnrecoverable: false })
        this.dir = target
        this.state = state
        this.emitChanged()
        return { snapshot: this.snapshot(), adopted: true }
      }

      const targetRecords = join(target, RECORDS_DIR)
      if ((await listFiles(targetRecords)).size > 0) {
        throw new ValidationError(
          `${target} contains a "records" folder but no library.json; choose an empty folder or an existing library`,
        )
      }

      const created: string[] = []
      try {
        const expected = await listFiles(join(source, RECORDS_DIR))
        created.push(targetRecords)
        await fs.cp(join(source, RECORDS_DIR), targetRecords, { recursive: true, errorOnExist: false, force: true })
        const copied = await listFiles(targetRecords)
        for (const [file, size] of expected) {
          if (copied.get(file) !== size) throw new Error(`Copy verification failed for records${sep}${file}`)
        }
        // library.json is written last, from memory: its presence is what marks the copy as complete.
        created.push(targetFile, backupPathOf(targetFile))
        await this.persist(this.state, target)
        const written = parseLibraryFile(JSON.parse(await fs.readFile(targetFile, 'utf8')))
        if (written.records.length !== this.state.records.length || written.playlists.length !== this.state.playlists.length) {
          throw new Error('Copy verification failed for library.json')
        }
      } catch (error) {
        for (const path of created) await removeQuietly(path)
        throw new Error(`The library could not be moved (nothing was changed): ${error instanceof Error ? error.message : String(error)}`)
      }

      this.dir = target
      // Only the library's own entries are removed: the old folder may hold unrelated files.
      await removeQuietly(join(source, RECORDS_DIR))
      await removeQuietly(join(source, LIBRARY_FILE))
      await removeQuietly(backupPathOf(join(source, LIBRARY_FILE)))
      await fs.rmdir(source).catch(() => undefined)
      this.emitChanged()
      return { snapshot: this.snapshot(), adopted: false }
    })
  }
}

/** Adds the track as a source of the record and fills metadata the record lacks. Returns whether anything changed. */
function linkTrack(record: SelectorRecord, track: RemoteTrack, playlistId: PlaylistId): boolean {
  let changed = false
  let source = record.sources.find((s) => s.provider === track.provider && s.trackId === track.trackId)
  if (!source) {
    source = { provider: track.provider, trackId: track.trackId, playlistIds: [], ...(track.url ? { url: track.url } : {}) }
    record.sources.push(source)
    changed = true
  }
  if (!source.playlistIds.includes(playlistId)) {
    source.playlistIds.push(playlistId)
    changed = true
  }
  if (track.url && source.url !== track.url) {
    source.url = track.url
    changed = true
  }
  // Fill gaps only: what the human (or an earlier provider) set is never overwritten.
  if (!record.album && track.album) {
    record.album = track.album
    changed = true
  }
  if (!record.isrc && track.isrc) {
    record.isrc = track.isrc
    changed = true
  }
  if (!record.artworkUrl && track.artworkUrl) {
    record.artworkUrl = track.artworkUrl
    changed = true
  }
  if (record.providerDurationMs === undefined && track.durationMs !== undefined) {
    record.providerDurationMs = track.durationMs
    changed = true
  }
  if (record.artists.length === 0 && track.artists.length > 0) {
    record.artists = track.artists
    changed = true
  }
  return changed
}

async function uniqueFileName(dir: string, fileName: string): Promise<string> {
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const extension = dot > 0 ? fileName.slice(dot) : ''
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? fileName : `${stem} (${n})${extension}`
    if (!(await pathExists(join(dir, candidate)))) return candidate
  }
}
