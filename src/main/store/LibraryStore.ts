import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { leavingWith } from '@shared/disconnect'
import { BUILD_EDITION, trackLimitMessage, trackLimitOf, type Edition } from '@shared/edition'
import { MAX_IMPORT_FILES, MEDIA_SCHEME } from '@shared/ipc'
import { isLibraryTrack } from '@shared/types'
import type {
  AudioUnavailable,
  LibrarySnapshot,
  Playlist,
  PlaylistId,
  RecordAnalysis,
  RecordAudio,
  RecordId,
  RelocateResult,
  RemoteTrack,
  SelectorRecord,
  SeratoHints,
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
import { audioFormatOf, guessTagsFromFileName, isAudioFileName, sanitiseFileName } from './audioFiles'
import { audioKeyOf, contentKeyOf } from './audioKey'
import { TrustedFolders, foldPath, isForbiddenAudioPath, isWithin, volumeRootOf } from './audioLocation'
import { readAudioTags, readAudioTagsOfBytes, sniffAudio, type AudioTags } from './audioTags'
import { MAX_AUDIO_FILE_BYTES, scanSources } from './importScan'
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
import { downloadsDirOf, isSidecarName, listKeptDownloads, sidecarPathOf } from './keptDownloads'
import { RecordMatcher } from './trackMatching'
import { decodeWaveform, encodeWaveform } from './waveformCodec'

const LIBRARY_FILE = 'library.json'
const RECORDS_DIR = 'records'
const ANALYSIS_FILE = 'analysis.json'
const WAVEFORM_FILE = 'waveform.bin'
const MAX_FAILURE_MESSAGE = 1000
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

/** What `open` cleared away of an earlier run that was interrupted (see `sweepLeftovers`). */
export interface LibrarySweep {
  /** Record folders of imports that never reached library.json. */
  orphanFolders: number
  /** Temp files of interrupted writes and audio staged but never installed. */
  tempFiles: number
}

/** A record whose audio (and cover, if any) is already in its folder, waiting to be entered in library.json. */
export interface StagedImport {
  record: SelectorRecord
  /** An existing local playlist by id, or a local playlist by name that is reused or created with the commit. */
  target: { playlistId: PlaylistId } | { playlistName: string }
}

/** A record already in the library that an import met again: it only joins the target playlist. */
export interface ImportLink {
  recordId: RecordId
  target: StagedImport['target']
  /**
   * Serato's grid and cues read from the file that was met again. The record takes them when it has none:
   * that is how a library imported before the app read them gets them, by importing the same folder again.
   */
  serato?: SeratoHints
}

export interface ImportCommit {
  /** Records now in the library. */
  committed: RecordId[]
  /** Staged records that could not be entered because their playlist is gone; their folders were removed. */
  dropped: RecordId[]
  /** Staged records the demo edition's library had no room for (see `LibraryStore.trackLimit`); their folders were removed. */
  overLimit: RecordId[]
  /** Existing records that were (or already were) in the target playlist. */
  linked: RecordId[]
  /** Playlists that received something, in order of first use. */
  playlistIds: PlaylistId[]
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

/** The record's audio was left where the DJ keeps it (issue #13); the library holds no copy. */
const isReferenced = (record: SelectorRecord | undefined): record is SelectorRecord & { audio: RecordAudio & { reference: NonNullable<RecordAudio['reference']> } } =>
  record?.audio?.storage === 'referenced' && !!record.audio.reference

/**
 * library.json says schema 2 only while it holds a record whose audio was left
 * in place: a version of the app from before that would look for the file in
 * the record's folder and mark every such record unreadable, so it must refuse
 * the library instead. A library that never uses the feature stays at 1 and
 * opens in any version.
 */
const schemaVersionOf = (lib: LibraryFile): number => (lib.records.some((record) => record.audio?.storage === 'referenced') ? LIBRARY_SCHEMA_VERSION : 1)

const emptyLibrary = (): LibraryFile => ({ schemaVersion: 1, records: [], playlists: [] })

/**
 * The demo edition's library is full and something tried to add a track to it. A ValidationError, so its message
 * (one plain sentence, `trackLimitMessage`) is what the window shows, as for any other refusal.
 */
export class EditionLimitError extends ValidationError {
  constructor(limit: number) {
    super(trackLimitMessage(limit))
    this.name = 'EditionLimitError'
  }
}

/** Tracks in a library, as the demo edition's limit counts them (`isLibraryTrack`). */
const trackCountOf = (lib: LibraryFile): number => lib.records.reduce((count, record) => count + (isLibraryTrack(record) ? 1 : 0), 0)

/** Where a file left in place was found, or why it cannot be read. */
type Located = { status: 'ok'; path: string; sizeBytes: number; mtimeMs: number } | { status: AudioUnavailable; path: null }

/** Size or modification time differ from what the library saw last: the file was written to since. */
const hasChanged = (audio: RecordAudio, located: Extract<Located, { status: 'ok' }>): boolean =>
  located.sizeBytes !== audio.sizeBytes || Math.abs(located.mtimeMs - (audio.reference?.mtimeMs ?? 0)) > 1

/** What `consolidate`, `relocate` and the import need to know about a file to say whether it is the same audio. */
interface FileKeys {
  sizeBytes: number
  mtimeMs: number
  contentKey: string
  audioKey: string | null
}

async function fileKeysOf(path: string): Promise<FileKeys> {
  const stat = await fs.stat(path)
  return { sizeBytes: stat.size, mtimeMs: stat.mtimeMs, contentKey: await contentKeyOf(path, stat.size), audioKey: await audioKeyOf(path) }
}

/** The same recording, whatever was done to its tags. */
const sameAudio = (audio: RecordAudio, keys: FileKeys): boolean =>
  (audio.audioKey !== undefined && keys.audioKey !== null && audio.audioKey === keys.audioKey) || (audio.contentKey !== undefined && audio.contentKey === keys.contentKey)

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
function requireLocalPlaylist(lib: LibraryFile, playlistId: PlaylistId, refusal: string): Playlist {
  const playlist = requirePlaylist(lib, playlistId)
  if (playlist.provider !== 'local') throw new ValidationError(refusal)
  return playlist
}

function touch(record: SelectorRecord): void {
  const now = Date.now()
  const previous = Date.parse(record.updatedAt)
  record.updatedAt = new Date(Number.isFinite(previous) && previous >= now ? previous + 1 : now).toISOString()
}

/** The optional "computed from this audio" argument of the analysis calls: an `audio.importedAt`, or absent. */
const expectedAudio = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : asString(value, 'audioImportedAt', { max: 64 })

/** Refuses a result derived from audio the record no longer has (it was replaced while the result was computed). */
function requireSameAudio(audio: RecordAudio, expected: string | undefined): void {
  if (expected !== undefined && audio.importedAt !== expected) {
    throw new ValidationError('The audio of this record was replaced in the meantime; the result for the old file was discarded')
  }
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
  lib.schemaVersion = schemaVersionOf(lib)
  return lib
}

/** `analysisKey` as pre-release builds wrote it: "<version>:<gridKey>", without the "v". */
const LEGACY_ANALYSIS_KEY = /^\d+:/

/**
 * Brings a library written by a pre-release build up to date, in place.
 * Returns whether anything changed (the caller then writes library.json).
 *
 * - `analysisKey` "N:<gridKey>" becomes "vN:<gridKey>", the format of
 *   `analysisKeyFor`; without this every prepared record would read as
 *   "acquired" and be analysed again.
 * - A record with an analysis but no `key` (the list views read the musical
 *   key from the record, older builds only wrote it into analysis.json) gets
 *   it from its analysis.json. The same goes for `detectedBpm` (new in v0.1.1)
 *   of a record that has no grid of its own yet.
 *
 * Runs on every open and finds nothing to do after the first: the first step
 * is a string test per record, the second reads a file only for a record that
 * still lacks its key. An analysis that cannot be read is left alone; it is a
 * cache, and the next analysis of the record fills the key in.
 */
async function migrateLegacy(lib: LibraryFile, dir: string): Promise<boolean> {
  let changed = false
  for (const record of lib.records) {
    if (typeof record.analysisKey === 'string' && LEGACY_ANALYSIS_KEY.test(record.analysisKey)) {
      record.analysisKey = `v${record.analysisKey}`
      changed = true
    }
    if (!record.analysisKey || !record.audio) continue
    // The detected tempo is only shown for a record that has no grid of its own yet, so only those are looked up.
    const lacksBpm = record.detectedBpm === undefined && !record.prep.grid
    if (record.key && !lacksBpm) continue
    try {
      const text = await fs.readFile(join(dir, RECORDS_DIR, asId(record.id, 'recordId'), ANALYSIS_FILE), 'utf8')
      const { key, suggestedGrid } = sanitiseAnalysis(JSON.parse(text), record.id)
      if (!record.key) {
        record.key = { tonic: key.tonic, mode: key.mode, camelot: key.camelot }
        changed = true
      }
      if (lacksBpm && suggestedGrid && suggestedGrid.bpm > 0) {
        record.detectedBpm = suggestedGrid.bpm
        changed = true
      }
    } catch {
      // No readable analysis: nothing to take the key from.
    }
  }
  return changed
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
 *   <libraryDir>/downloads/                      kept purchases (keptDownloads.ts); only moved along by `moveTo`
 *
 * A record's audio is either a file in its folder ("managed") or a file left
 * where the DJ keeps it ("referenced", issue #13). Nothing here ever writes to,
 * moves or deletes a referenced file: the library only remembers where it is.
 *
 * The in-memory state is replaced wholesale by each mutation and only after
 * the new library.json has been written, so a failed mutation changes nothing.
 * Emits `changed` with a fresh LibrarySnapshot after every committed mutation.
 *
 * THE DEMO EDITION'S LIMIT (src/shared/edition.ts). In the demo edition the
 * library holds at most `trackLimit` tracks, a track being a record with audio
 * that is not one of the Demo Crate's (`isLibraryTrack`). The limit is kept
 * here and nowhere else, inside the write transaction of every path that gives
 * a record audio it did not have: `commitImports`, `importFiles`,
 * `importBuffer`, `attachAudio` / `attachDownloadedAudio` (through
 * `installAudio`) and `attachReference`. Checked there, against the draft the
 * transaction is about to write, two paths racing cannot both take the last
 * place. The checks before a file is copied (`requireRoomFor`, and the
 * importer's own count) only save the copy; they decide nothing.
 *
 * A library that already holds more than the limit (made by the full edition,
 * or adopted with `moveTo`) is left exactly as it is: nothing is removed,
 * hidden or kept from playing, and replacing the audio of a record that has
 * audio is still allowed. Only adding is refused, until the library is back
 * under the limit. The limit never deletes anything.
 */
export class LibraryStore extends EventEmitter<{ changed: [LibrarySnapshot] }> {
  private readonly queue = new SerialQueue()
  /** Where each referenced record's file was found when last looked at. Never written to disk. */
  private readonly located = new Map<RecordId, Located>()
  /** Whether each drive that referenced records live on was there when last looked at. */
  private readonly drivesSeen = new Map<string, boolean>()
  private refreshTail: Promise<unknown> = Promise.resolve()
  /** Files already found to hold audio, by path, size and time, so a file is sniffed once per change. */
  private readonly sniffed = new Map<string, boolean>()
  private libraryRealDir: { dir: string; real: string } | null = null

  private constructor(
    private dir: string,
    private state: LibraryFile,
    /** What happened to library.json when this store was opened. */
    readonly recovery: LibraryRecovery,
    /** Leftovers of an interrupted earlier run that were removed on opening. */
    readonly swept: LibrarySweep,
    /** Folders outside the library that audio may be read from. */
    readonly trust: TrustedFolders,
    /** Which edition of the app this library is opened by: decides `trackLimit`, and nothing else. */
    readonly edition: Edition,
  ) {
    super()
  }

  /**
   * Opens (creating if needed) the library in `libraryDir`. `trust` is the list of folders outside the library
   * that audio may be read from; without one the list starts empty and lives in memory. `edition` is the edition
   * of the app the library is opened by: the build's own unless given, which is how the unit tests cover both
   * editions in one run.
   */
  static async open(libraryDir: string, options: { trust?: TrustedFolders; edition?: Edition } = {}): Promise<LibraryStore> {
    const dir = resolve(libraryDir)
    const { state, recovery, intact } = await LibraryStore.load(dir, { resetIfUnrecoverable: true })
    // Only when library.json itself was read: after a recovery, or in a folder whose index is new, the index is no
    // authority on which record folders are abandoned, and their audio may be all that is left to rescue.
    const swept = intact ? await sweepLeftovers(dir, state) : { orphanFolders: 0, tempFiles: 0 }
    return new LibraryStore(dir, state, recovery, swept, options.trust ?? new TrustedFolders(), options.edition ?? BUILD_EDITION)
  }

  private static async load(
    dir: string,
    options: { resetIfUnrecoverable: boolean },
  ): Promise<{ state: LibraryFile; recovery: LibraryRecovery; /** library.json existed and was read as it is. */ intact: boolean }> {
    await fs.mkdir(join(dir, RECORDS_DIR), { recursive: true })
    const filePath = join(dir, LIBRARY_FILE)
    const read = await readJsonWithBackup(filePath, parseLibraryFile, (error) => error instanceof NewerSchemaError)
    const write = (state: LibraryFile): Promise<void> => writeFileAtomic(filePath, JSON.stringify(state, null, 2))

    if (read.value && read.source === 'primary') {
      const state = repair(read.value)
      // The library as it was before the migration is kept as library.json.bak, like before any other change.
      if (await migrateLegacy(state, dir)) await writeFileAtomic(filePath, JSON.stringify(state, null, 2), { keepBackup: true })
      return { state, recovery: 'none', intact: true }
    }
    if (read.value) {
      // Rewrite the primary from the backup but leave the .bak alone: it is the only proven-good copy.
      const state = repair(read.value)
      await migrateLegacy(state, dir)
      await write(state)
      return { state, recovery: 'backup', intact: false }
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
    return { state, recovery: read.unrecoverable ? 'reset' : 'none', intact: false }
  }

  // ------------------------------------------------------------------ reads

  get libraryDir(): string {
    return this.dir
  }

  /** A deep copy: callers may keep or modify it freely. */
  snapshot(): LibrarySnapshot {
    const audioStatus = this.audioStatus()
    return {
      libraryDir: this.dir,
      records: clone(this.state.records),
      playlists: clone(this.state.playlists),
      ...(Object.keys(audioStatus).length > 0 ? { audioStatus } : {}),
    }
  }

  /** Referenced records whose file cannot be read right now, and why. */
  private audioStatus(): Record<RecordId, AudioUnavailable> {
    const status: Record<RecordId, AudioUnavailable> = {}
    for (const [recordId, located] of this.located) if (located.status !== 'ok') status[recordId] = located.status
    return status
  }

  /** Why a record's file cannot be read right now; undefined when it can, or when it has not been looked at yet. */
  audioStatusOf(recordId: RecordId): AudioUnavailable | undefined {
    const located = this.located.get(recordId)
    return located && located.status !== 'ok' ? located.status : undefined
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
    if (record.audio?.storage === 'referenced') {
      // Where it was last found. Whether it may be served is decided by `openAudio`, which looks again.
      const located = this.located.get(record.id)
      return located?.status === 'ok' ? located.path : null
    }
    // library.json can be edited or adopted from elsewhere: never let a stored name point outside the record's folder.
    if (basename(fileName) !== fileName || fileName === '.' || fileName === '..') return null
    try {
      return join(this.recordDirOf(record.id), fileName)
    } catch {
      return null
    }
  }

  /**
   * Absolute path of the cover art stored with the record, or null. Like
   * `audioPathOf`, the only thing a caller supplies is a record id: the file
   * name comes from the library and may not lead out of the record's folder.
   */
  artworkPathOf(recordId: RecordId): string | null {
    const record = this.state.records.find((r) => r.id === recordId)
    const fileName = record?.artworkFile
    if (!record || typeof fileName !== 'string' || !isCoverFileName(fileName)) return null
    try {
      return join(this.recordDirOf(record.id), fileName)
    } catch {
      return null
    }
  }

  /**
   * What is needed to recognise a file that is already in the library:
   * the content keys of records that have one, and, for records imported
   * before content keys existed, their size and audio path so a key can be
   * computed for the few whose size matches a candidate.
   */
  importIndex(): { byKey: Map<string, RecordId>; byAudioKey: Map<string, RecordId>; unkeyed: { recordId: RecordId; sizeBytes: number; path: string }[] } {
    const byKey = new Map<string, RecordId>()
    /** Keys of the audio alone: how the original of a copy that was retagged since is recognised. */
    const byAudioKey = new Map<string, RecordId>()
    const unkeyed: { recordId: RecordId; sizeBytes: number; path: string }[] = []
    for (const record of this.state.records) {
      if (!record.audio) continue
      if (record.audio.audioKey) byAudioKey.set(record.audio.audioKey, record.id)
      if (record.audio.contentKey) byKey.set(record.audio.contentKey, record.id)
      else {
        const path = this.audioPathOf(record.id)
        if (path) unkeyed.push({ recordId: record.id, sizeBytes: record.audio.sizeBytes, path })
      }
    }
    return { byKey, byAudioKey, unkeyed }
  }

  /** Resolves once every mutation queued so far has been written. */
  flush(): Promise<void> {
    return this.queue.idle()
  }

  // ---------------------------------------------------- the edition's limit

  /** How many tracks this library may hold; null when the edition has no limit (the full edition). */
  get trackLimit(): number | null {
    return trackLimitOf(this.edition)
  }

  /** Tracks in the library now, counted as the limit counts them. */
  trackCount(): number {
    return trackCountOf(this.state)
  }

  /**
   * How many more tracks fit right now: null when there is no limit, 0 when the library is full or already over
   * (a library made by the full edition). A reading, for callers that want to avoid work that would be refused;
   * the transaction of each adding path is what decides.
   */
  trackRoom(): number | null {
    return roomIn(this.state, this.trackLimit)
  }

  /**
   * Refuses, with the sentence every such refusal uses, when giving this record audio would need a place the demo
   * edition's library does not have. For a caller about to start something on the record's behalf that should not
   * begin in vain: the Beatport window, where a purchase would follow.
   */
  requireRoomForAudio(recordId: RecordId): void {
    this.requireRoomFor({ recordId })
  }

  /**
   * Before a file is copied for a record: refuses when the copy would only be removed again. `recordId` is the
   * record about to receive audio; `newTracks` is a number of records about to be made.
   */
  private requireRoomFor(target: { recordId: RecordId } | { newTracks: number }): void {
    const room = this.trackRoom()
    if (room === null) return
    const needed = 'newTracks' in target ? target.newTracks : wouldAddTrack(this.state.records.find((r) => r.id === target.recordId)) ? 1 : 0
    if (needed > room) throw new EditionLimitError(this.trackLimit ?? 0)
  }

  // -------------------------------------------------------------- mutations

  private async persist(lib: LibraryFile, dir = this.dir): Promise<void> {
    lib.schemaVersion = schemaVersionOf(lib)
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
    // The record's folder holds what the library made (analysis, waveform, cover) and, for managed audio, its copy
    // of the file. A file left in place is not in it, and is not touched.
    const dir = this.recordDirOf(recordId)
    tx.afterCommit(async () => {
      this.located.delete(recordId)
      await removeQuietly(dir)
    })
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

  /**
   * Puts existing records into a local playlist too, after the ones already
   * there and in the order given. Records already in the playlist are skipped;
   * an unknown record refuses the whole call. A synced playlist mirrors its
   * remote listing and cannot be edited by hand.
   */
  async addToPlaylist(playlistId: PlaylistId, recordIds: RecordId[]): Promise<Playlist> {
    return this.mutate(({ lib }) => {
      const playlist = requireLocalPlaylist(lib, playlistId, 'Records can only be added by hand to a local playlist')
      const present = new Set(playlist.recordIds)
      for (const recordId of recordIds) {
        const record = requireRecord(lib, recordId)
        if (present.has(recordId)) continue
        present.add(recordId)
        playlist.recordIds.push(recordId)
        // A record imported by hand keeps track of its local playlists in its local source; a synced record has
        // none, and the playlist's own list is what counts.
        const local = record.sources.find((source) => source.provider === 'local')
        if (local && !local.playlistIds.includes(playlistId)) local.playlistIds.push(playlistId)
        touch(record)
      }
      return playlist
    })
  }

  /**
   * Takes records out of a local playlist. Ids that are not in it are ignored.
   * The orphan rule of `deletePlaylist` applies: a record without audio that
   * is in no other playlist is removed, everything else stays in the library.
   */
  async removeFromPlaylist(playlistId: PlaylistId, recordIds: RecordId[]): Promise<Playlist> {
    return this.mutate((tx) => {
      const playlist = requireLocalPlaylist(tx.lib, playlistId, 'Records can only be removed by hand from a local playlist')
      const leaving = new Set(recordIds)
      const removed = playlist.recordIds.filter((id) => leaving.has(id))
      playlist.recordIds = playlist.recordIds.filter((id) => !leaving.has(id))
      this.releaseFromPlaylist(tx, playlistId, removed)
      return playlist
    })
  }

  /**
   * Takes everything read from a provider's account out of the library: its
   * playlists, and the records known only from it that have no music of the
   * DJ's. The others stay and lose their link to the provider, its artwork and
   * its duration; title and artists stay, as they name the DJ's own file.
   */
  async forgetProvider(provider: SyncProvider): Promise<void> {
    return this.mutate(async (tx) => {
      const purchased = new Set((await listKeptDownloads(this.dir)).map((kept) => kept.recordId))
      const { playlists, removed, kept } = leavingWith(provider, tx.lib, purchased)
      if (playlists.length === 0 && removed.length === 0 && kept.length === 0) return
      const gone = new Set(playlists.map((p) => p.id))
      tx.lib.playlists = tx.lib.playlists.filter((p) => !gone.has(p.id))
      for (const record of removed) this.dropRecord(tx, record.id)
      for (const record of kept) {
        record.sources = record.sources.filter((source) => source.provider !== provider)
        if (provider === 'youtube' && isGoogleImage(record.artworkUrl)) delete record.artworkUrl
        if (!record.sources.some((source) => source.provider !== 'local')) delete record.providerDurationMs
        touch(record)
      }
      // The backup beside library.json is the version before this one, which still holds all of it: write once more.
      tx.afterCommit(() => this.persist(this.state))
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
    // All of these files or none, as for any other refusal of this call: asked before the first copy.
    this.requireRoomFor({ newTracks: sources.length })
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
        // The demo edition's limit, decided here: the library may have filled up while the files were copying.
        requireRoom(lib, this.trackLimit, staged.filter(({ record }) => isLibraryTrack(record)).length)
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
   * Enters a batch of imported records in the library with ONE write: a large
   * import commits a few dozen files at a time, so rows appear as they are
   * copied without rewriting library.json (and re-sending the whole library to
   * the window) once per file. Playlists named by `playlistName` are reused
   * (by name, ignoring case) or created in the same write, so an import in
   * which nothing succeeds leaves no empty playlist behind.
   *
   * A staged record whose playlist has been deleted in the meantime is not
   * entered; its folder is removed and its id returned in `dropped`.
   *
   * In the demo edition, staged records are entered in the order given until
   * the library is full; the rest are not entered, their folders are removed
   * like those of dropped records, and their ids come back in `overLimit`.
   * (A folder holds the library's copy of the file, or for a file left in
   * place only its cover: the DJ's own file is never touched.) Links are not
   * tracks: a record already in the library still joins the playlist.
   */
  async commitImports(staged: readonly StagedImport[], links: readonly ImportLink[] = []): Promise<ImportCommit> {
    if (staged.length === 0 && links.length === 0) return { committed: [], dropped: [], overLimit: [], linked: [], playlistIds: [] }
    const droppedDirs: string[] = []
    const result = await this.mutate((tx) => {
      const commit: ImportCommit = { committed: [], dropped: [], overLimit: [], linked: [], playlistIds: [] }
      let room = roomIn(tx.lib, this.trackLimit)
      const byName = new Map<string, Playlist>()
      const resolveTarget = (target: StagedImport['target']): Playlist | undefined => {
        if ('playlistId' in target) {
          const playlist = tx.lib.playlists.find((p) => p.id === target.playlistId)
          return playlist?.provider === 'local' ? playlist : undefined
        }
        const name = cleanName(target.playlistName, 'Playlist name') || 'Imports'
        const key = name.toLowerCase()
        let playlist = byName.get(key) ?? tx.lib.playlists.find((p) => p.provider === 'local' && p.name.toLowerCase() === key)
        if (!playlist) {
          playlist = { id: randomUUID(), provider: 'local', name, recordIds: [], syncEnabled: false }
          tx.lib.playlists.push(playlist)
        }
        byName.set(key, playlist)
        return playlist
      }
      const used = (playlist: Playlist): void => {
        if (!commit.playlistIds.includes(playlist.id)) commit.playlistIds.push(playlist.id)
      }
      for (const { record, target } of staged) {
        // Asked before the playlist is resolved: a record that will not be entered must not leave a new, empty
        // playlist behind.
        const takesRoom = room !== null && isLibraryTrack(record)
        if (takesRoom && room !== null && room <= 0) {
          commit.overLimit.push(record.id)
          droppedDirs.push(this.recordDirOf(record.id))
          continue
        }
        const playlist = resolveTarget(target)
        if (!playlist) {
          commit.dropped.push(record.id)
          droppedDirs.push(this.recordDirOf(record.id))
          continue
        }
        if (takesRoom && room !== null) room--
        for (const source of record.sources) if (source.provider === 'local') source.playlistIds = [playlist.id]
        tx.lib.records.push(record)
        playlist.recordIds.push(record.id)
        commit.committed.push(record.id)
        used(playlist)
      }
      for (const { recordId, target, serato } of links) {
        const record = tx.lib.records.find((r) => r.id === recordId)
        const playlist = record && resolveTarget(target)
        if (!record || !playlist) continue
        commit.linked.push(recordId)
        used(playlist)
        if (serato && record.audio && !record.serato) {
          record.serato = serato
          touch(record)
        }
        if (playlist.recordIds.includes(recordId)) continue
        playlist.recordIds.push(recordId)
        const local = record.sources.find((source) => source.provider === 'local')
        if (local && !local.playlistIds.includes(playlist.id)) local.playlistIds.push(playlist.id)
        touch(record)
      }
      return commit
    })
    await Promise.all(droppedDirs.map((dir) => removeQuietly(dir)))
    const referenced = staged.filter(({ record }) => record.audio?.storage === 'referenced').map(({ record }) => record.id)
    if (referenced.length > 0) await this.refreshAudio(referenced).catch(() => undefined)
    return result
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
    // The Demo Crate's records come this way, and are not tracks (`isLibraryTrack`): the demo edition makes them
    // whatever its library holds. Any other audio made in the app counts like a file would.
    const isTrack = isLibraryTrack({ artists, audio: PLACEHOLDER_AUDIO })
    if (isTrack) this.requireRoomFor({ newTracks: 1 })

    const id = randomUUID()
    const dir = this.recordDirOf(id)
    try {
      await writeFileAtomic(join(dir, fileName), bytes)
      // Bytes made in the app carry no tags worth reading, except what a check puts there on purpose: Serato's objects.
      const { serato } = await readAudioTagsOfBytes(bytes)
      const now = new Date().toISOString()
      const record: SelectorRecord = {
        id,
        title,
        artists,
        ...(serato ? { serato } : {}),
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
        if (isTrack) requireRoom(lib, this.trackLimit, 1)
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
    // Before the file is copied or moved: a download that cannot be attached stays where the caller has it.
    this.requireRoomFor({ recordId })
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
        // The demo edition's limit: only a record that had no audio becomes a track by this. Replacing the audio
        // of a record that has some adds nothing, and stays possible in a library that is full or over.
        if (wouldAddTrack(record)) requireRoom(tx.lib, this.trackLimit, 1)
        // Only a file the library holds itself is removed afterwards; one left in place is merely forgotten.
        const previous = record.audio?.storage === 'referenced' ? undefined : record.audio?.fileName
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
        const cover = forgetDerivedFromAudio(record)
        record.prep.confirmed = false
        touch(record)
        tx.afterCommit(async () => {
          if (cover) await removeQuietly(join(dir, cover))
          if (previous && previous !== finalName && basename(previous) === previous) await removeQuietly(join(dir, previous))
          await removeQuietly(join(dir, ANALYSIS_FILE))
          await removeQuietly(join(dir, WAVEFORM_FILE))
          this.located.delete(recordId)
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
      // A file left in place stays where it is: only what the library made for it goes.
      const fileName = record.audio?.storage === 'referenced' ? undefined : record.audio?.fileName
      const dir = this.recordDirOf(recordId)
      delete record.audio
      delete record.analysisKey
      delete record.key
      const cover = forgetDerivedFromAudio(record)
      record.prep.confirmed = false
      touch(record)
      tx.afterCommit(async () => {
        if (cover) await removeQuietly(join(dir, cover))
        if (fileName && basename(fileName) === fileName) await removeQuietly(join(dir, fileName))
        await removeQuietly(join(dir, ANALYSIS_FILE))
        await removeQuietly(join(dir, WAVEFORM_FILE))
        this.located.delete(recordId)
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

  async setAudioInfo(recordId: RecordId, info: AudioInfo, audioImportedAt?: unknown): Promise<SelectorRecord> {
    const input = asObject(info, 'info')
    const expected = expectedAudio(audioImportedAt)
    const durationSec =
      input.durationSec === undefined ? undefined : asFiniteNumber(input.durationSec, 'durationSec', { min: 0, max: 360_000 })
    const sampleRate =
      input.sampleRate === undefined ? undefined : asFiniteNumber(input.sampleRate, 'sampleRate', { min: 1000, max: 768_000 })
    const channels = input.channels === undefined ? undefined : asInteger(input.channels, 'channels', { min: 1, max: 64 })
    return this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file')
      requireSameAudio(record.audio, expected)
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
   *
   * `audioImportedAt` is the `audio.importedAt` of the file the analysis was
   * computed from. An analysis takes seconds, and the audio can be replaced in
   * the meantime; the check is made here, inside the queued mutation, because
   * only here is it certain which audio the record has when the analysis lands.
   * (The same goes for `saveWaveform` and `setAudioInfo`.)
   */
  async saveAnalysis(recordId: RecordId, analysis: unknown, audioImportedAt?: unknown): Promise<SelectorRecord> {
    const cleaned = sanitiseAnalysis(analysis, recordId)
    const expected = expectedAudio(audioImportedAt)
    return this.mutate(async ({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file to analyse')
      requireSameAudio(record.audio, expected)
      await writeFileAtomic(join(this.recordDirOf(recordId), ANALYSIS_FILE), JSON.stringify(cleaned))
      record.analysisKey = `v${cleaned.version}:${cleaned.gridKey}`
      record.key = { tonic: cleaned.key.tonic, mode: cleaned.key.mode, camelot: cleaned.key.camelot }
      // The tempo the analysis found by itself, whatever grid it was then computed against.
      if (cleaned.suggestedGrid && cleaned.suggestedGrid.bpm > 0) record.detectedBpm = cleaned.suggestedGrid.bpm
      delete record.analysisError
      touch(record)
      return record
    })
  }

  /**
   * Remembers (or, with null, forgets) that the automatic analysis of the
   * record's current audio failed, so the Library can mark the record after a
   * restart instead of trying the same file again on every launch. Tied to the
   * audio file: a failure reported for a file that has since been replaced is refused.
   */
  async setAnalysisFailure(recordId: RecordId, message: unknown, audioImportedAt?: unknown): Promise<SelectorRecord> {
    const text = message === null || message === undefined ? null : asString(message, 'message', { max: 20_000 }).trim().slice(0, MAX_FAILURE_MESSAGE)
    const expected = expectedAudio(audioImportedAt)
    return this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (text === null || text === '') {
        delete record.analysisError
      } else {
        if (!record.audio) throw new ValidationError('This record has no audio file')
        requireSameAudio(record.audio, expected)
        record.analysisError = { message: text, audioImportedAt: record.audio.importedAt }
      }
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

  async saveWaveform(recordId: RecordId, waveform: unknown, audioImportedAt?: unknown): Promise<void> {
    const bytes = encodeWaveform(sanitiseWaveform(waveform))
    const expected = expectedAudio(audioImportedAt)
    // Queued (though library.json does not change) so it cannot race a detach or delete of the same record.
    return this.queue.run(async () => {
      const record = requireRecord(this.state, recordId)
      if (!record.audio) throw new ValidationError('This record has no audio file')
      requireSameAudio(record.audio, expected)
      await writeFileAtomic(join(this.recordDirOf(recordId), WAVEFORM_FILE), bytes)
    })
  }

  // ------------------------------------------------- audio left in place

  private async isTrusted(realPath: string): Promise<boolean> {
    if (this.libraryRealDir?.dir !== this.dir) {
      this.libraryRealDir = { dir: this.dir, real: await fs.realpath(this.dir).catch(() => this.dir) }
    }
    return isWithin(this.libraryRealDir.real, realPath) || this.trust.covers(realPath)
  }

  /**
   * Looks for a referenced record's file. The path comes out of library.json,
   * which can be edited or brought from another computer, so every rule that
   * decides whether the file may be read is applied here, each time:
   * an absolute path with an audio extension and no device or stream syntax;
   * a regular file no larger than an import would take; and its real path
   * (links and junctions followed) inside the library or a trusted folder.
   */
  private async locate(record: SelectorRecord): Promise<Located> {
    const path = record.audio?.reference?.path
    if (!path || isForbiddenAudioPath(path) || !isAudioFileName(path)) return { status: 'untrusted', path: null }
    const stat = await fs.stat(path).catch(() => null)
    if (!stat || !stat.isFile()) {
      // The drive is there and the file is not: it was moved, renamed or deleted. No drive: it is only unplugged.
      return { status: (await pathExists(volumeRootOf(path))) ? 'missing' : 'offline', path: null }
    }
    const real = await fs.realpath(path).catch(() => null)
    if (!real || !isAudioFileName(real) || stat.size > MAX_AUDIO_FILE_BYTES || !(await this.isTrusted(real))) return { status: 'untrusted', path: null }
    return { status: 'ok', path: real, sizeBytes: stat.size, mtimeMs: stat.mtimeMs }
  }

  /**
   * Looks again at where the files of referenced records are (all of them, or
   * `recordIds`), and takes in what changed on disk since they were last seen:
   *
   * - a file that is gone is marked offline or missing; nothing is written;
   * - a file whose tags were edited (the same audio: a title fixed elsewhere, a
   *   cue set in Serato) keeps its analysis, waveform and preparation, and the
   *   Serato hints are read again;
   * - a file whose audio is different is treated as newly attached audio: its
   *   analysis goes and its preparation has to be confirmed again.
   *
   * Calls run one after another. `changed` is emitted when anything differs.
   */
  refreshAudio(recordIds?: readonly RecordId[]): Promise<void> {
    const run = this.refreshTail.then(() => this.refreshNow(recordIds))
    this.refreshTail = run.catch(() => undefined)
    return run
  }

  private async refreshNow(recordIds?: readonly RecordId[]): Promise<void> {
    const wanted = recordIds ? new Set(recordIds) : null
    const records = this.state.records.filter((record) => isReferenced(record) && (!wanted || wanted.has(record.id)))
    const before = JSON.stringify(this.audioStatus())
    const written: { recordId: RecordId; path: string; located: Extract<Located, { status: 'ok' }> }[] = []
    const BATCH = 16
    for (let i = 0; i < records.length; i += BATCH) {
      await Promise.all(
        records.slice(i, i + BATCH).map(async (record) => {
          const located = await this.locate(record)
          if (located.status === 'ok' && record.audio && hasChanged(record.audio, located)) written.push({ recordId: record.id, path: record.audio.reference?.path ?? '', located })
          else this.located.set(record.id, located)
        }),
      )
    }
    if (!wanted) {
      const known = new Set(records.map((record) => record.id))
      for (const recordId of this.located.keys()) if (!known.has(recordId)) this.located.delete(recordId)
      for (const record of records) {
        const root = volumeRootOf(record.audio?.reference?.path ?? '')
        if (!this.drivesSeen.has(root)) this.drivesSeen.set(root, await pathExists(root))
      }
    }
    if (written.length > 0) await this.takeInWrittenFiles(written)
    else if (JSON.stringify(this.audioStatus()) !== before) this.emitChanged()
  }

  private async takeInWrittenFiles(written: readonly { recordId: RecordId; path: string; located: Extract<Located, { status: 'ok' }> }[]): Promise<void> {
    const read: { recordId: RecordId; path: string; located: Extract<Located, { status: 'ok' }>; keys: FileKeys; tags: AudioTags | null }[] = []
    for (const entry of written) {
      try {
        read.push({ ...entry, keys: await fileKeysOf(entry.located.path), tags: await readAudioTags(entry.located.path).catch(() => null) })
      } catch {
        // It went away while being read: the next look says so.
        this.located.set(entry.recordId, { status: 'missing', path: null })
      }
    }
    await this.mutate((tx) => {
      for (const { recordId, path, located, keys, tags } of read) {
        const record = tx.lib.records.find((r) => r.id === recordId)
        // Detached, relocated or copied into the library while the file was being read: not this file's business any more.
        if (!isReferenced(record) || record.audio.reference.path !== path) continue
        const audio = record.audio
        const same = sameAudio(audio, keys)
        audio.sizeBytes = keys.sizeBytes
        audio.contentKey = keys.contentKey
        if (keys.audioKey) audio.audioKey = keys.audioKey
        else delete audio.audioKey
        audio.reference = { path, mtimeMs: keys.mtimeMs, verifiedAt: new Date().toISOString() }
        if (!same) {
          // Different audio under the same name: everything derived from the old audio goes, as when a file is attached.
          audio.importedAt = new Date().toISOString()
          delete audio.durationSec
          delete audio.sampleRate
          delete audio.channels
          delete record.analysisKey
          delete record.key
          const cover = forgetDerivedFromAudio(record)
          record.prep.confirmed = false
          const dir = this.recordDirOf(recordId)
          tx.afterCommit(async () => {
            if (cover) await removeQuietly(join(dir, cover))
            await removeQuietly(join(dir, ANALYSIS_FILE))
            await removeQuietly(join(dir, WAVEFORM_FILE))
          })
        }
        // What the file's tags say now. Title and artists are the DJ's to keep; the hints are only ever hints.
        if (tags) {
          const tagHints = { ...(tags.bpm !== undefined ? { bpm: tags.bpm } : {}), ...(tags.key ? { key: tags.key.slice(0, 32) } : {}) }
          if (Object.keys(tagHints).length > 0) record.tagHints = tagHints
          if (tags.serato) record.serato = tags.serato
        }
        touch(record)
        tx.afterCommit(async () => void this.located.set(recordId, { ...located, sizeBytes: keys.sizeBytes, mtimeMs: keys.mtimeMs }))
      }
    })
  }

  /**
   * The quick look a timer can afford: whether the drives that referenced
   * records live on have come or gone, and whether files that were missing are
   * back. Only records on a drive whose state changed are looked at again.
   */
  async refreshDrives(): Promise<void> {
    const byRoot = new Map<string, RecordId[]>()
    for (const record of this.state.records) {
      if (!isReferenced(record)) continue
      const root = volumeRootOf(record.audio.reference.path)
      byRoot.set(root, [...(byRoot.get(root) ?? []), record.id])
    }
    const again = new Set<RecordId>()
    for (const [root, recordIds] of byRoot) {
      const present = await pathExists(root)
      if (this.drivesSeen.get(root) === present) continue
      this.drivesSeen.set(root, present)
      for (const recordId of recordIds) again.add(recordId)
    }
    for (const [recordId, located] of this.located) if (located.status === 'missing') again.add(recordId)
    // Records never looked at (imported by another route, or the first look has not happened).
    for (const recordIds of byRoot.values()) for (const recordId of recordIds) if (!this.located.has(recordId)) again.add(recordId)
    if (again.size > 0) await this.refreshAudio([...again])
  }

  /**
   * The file to serve for a record, or null. For the media protocol: unlike
   * `audioPathOf` it looks at the disk, so a drive pulled a second ago, or a
   * file written to since, is noticed before a byte is sent.
   *
   * `version` is the `audio.importedAt` the caller believes the record has (the
   * `v` of the media URL). A file is never served under another one: if the
   * audio turned out to be different, the caller's analysis of the old audio
   * must not be fed the new bytes.
   */
  async openAudio(recordId: RecordId, version?: string): Promise<string | null> {
    let record = this.state.records.find((r) => r.id === recordId)
    if (!isReferenced(record)) return this.audioPathOf(recordId)
    let located = await this.locate(record)
    if (located.status === 'ok' && hasChanged(record.audio, located)) {
      await this.refreshAudio([recordId])
      record = this.state.records.find((r) => r.id === recordId)
      if (!isReferenced(record)) return this.audioPathOf(recordId)
      located = await this.locate(record)
      if (located.status === 'ok' && hasChanged(record.audio, located)) return null
    }
    const previous = this.located.get(recordId)?.status
    this.located.set(recordId, located)
    if (previous !== located.status && (previous !== undefined || located.status !== 'ok')) this.emitChanged()
    if (located.status !== 'ok') return null
    if (version !== undefined && version !== record.audio.importedAt) return null
    // The extension is a claim; what is served must really be audio.
    const sniffKey = `${located.path}|${located.sizeBytes}|${located.mtimeMs}`
    let isAudio = this.sniffed.get(sniffKey)
    if (isAudio === undefined) {
      isAudio = (await sniffAudio(located.path).catch(() => ({ container: null }))).container !== null
      if (this.sniffed.size > 20_000) this.sniffed.clear()
      this.sniffed.set(sniffKey, isAudio)
    }
    return isAudio ? located.path : null
  }

  /** Where a referenced record's file is right now, for showing it in the file manager; null if it cannot be found. */
  referencedPathOf(recordId: RecordId): string | null {
    const record = this.state.records.find((r) => r.id === recordId)
    if (!isReferenced(record)) return null
    const located = this.located.get(recordId)
    return located?.status === 'ok' ? located.path : null
  }

  /**
   * Makes a file, left where it is, the record's audio, replacing any previous
   * audio (the counterpart of `attachAudio`, which copies). A previous copy in
   * the library is removed; a previous file left in place is only forgotten.
   */
  async attachReference(recordId: RecordId, filePath: string): Promise<SelectorRecord> {
    const source = await this.inspectSourceFile(filePath)
    if (isInside(join(this.dir, RECORDS_DIR), source.path)) {
      throw new ValidationError('That file is already inside the library; choose the original file instead')
    }
    // Before the file is read through for its keys.
    this.requireRoomFor({ recordId })
    const keys = await fileKeysOf(source.path)
    const dir = this.recordDirOf(recordId)
    const record = await this.mutate((tx) => {
      const record = requireRecord(tx.lib, recordId)
      // The demo edition's limit, as in `installAudio`: only a record without audio becomes a track by this.
      if (wouldAddTrack(record)) requireRoom(tx.lib, this.trackLimit, 1)
      const previous = record.audio?.storage === 'referenced' ? undefined : record.audio?.fileName
      const now = new Date().toISOString()
      record.audio = {
        fileName: basename(source.path),
        format: source.format,
        sizeBytes: keys.sizeBytes,
        importedAt: now,
        origin: 'manual',
        contentKey: keys.contentKey,
        ...(keys.audioKey ? { audioKey: keys.audioKey } : {}),
        storage: 'referenced',
        reference: { path: source.path, mtimeMs: keys.mtimeMs, verifiedAt: now },
      }
      delete record.analysisKey
      delete record.key
      const cover = forgetDerivedFromAudio(record)
      record.prep.confirmed = false
      touch(record)
      tx.afterCommit(async () => {
        if (cover) await removeQuietly(join(dir, cover))
        if (previous && basename(previous) === previous) await removeQuietly(join(dir, previous))
        await removeQuietly(join(dir, ANALYSIS_FILE))
        await removeQuietly(join(dir, WAVEFORM_FILE))
      })
      return record
    })
    await this.refreshAudio([recordId])
    return record
  }

  /**
   * Points a referenced record at where its file is now. The same audio (by
   * content, whatever the name or the tags) is taken at once and everything
   * the DJ did to the record is kept. Different audio is refused with
   * `'different'` unless `acceptDifferent`, and then counts as new audio.
   * A file that is already another record's audio is always refused.
   */
  async relocate(recordId: RecordId, filePath: string, acceptDifferent = false): Promise<'same' | 'different' | 'replaced'> {
    const source = await this.inspectSourceFile(filePath)
    const current = this.state.records.find((r) => r.id === recordId)
    if (!current) throw new ValidationError(`Record not found: ${recordId}`)
    if (!isReferenced(current)) throw new ValidationError('Only a record whose file was left where it is can be pointed at another file')
    const folded = foldPath(source.path)
    const other = this.state.records.find((r) => r.id !== recordId && isReferenced(r) && foldPath(r.audio.reference.path) === folded)
    if (other) throw new ValidationError(`This file is already the audio of "${other.title}".`)
    const keys = await fileKeysOf(source.path)
    if (!sameAudio(current.audio, keys)) {
      if (!acceptDifferent) return 'different'
      await this.attachReference(recordId, source.path)
      return 'replaced'
    }
    await this.mutate(({ lib }) => {
      const record = requireRecord(lib, recordId)
      if (!isReferenced(record)) throw new ValidationError('The record changed in the meantime')
      record.audio.reference = { path: source.path, mtimeMs: keys.mtimeMs, verifiedAt: new Date().toISOString() }
      record.audio.fileName = basename(source.path)
      record.audio.sizeBytes = keys.sizeBytes
      record.audio.contentKey = keys.contentKey
      if (keys.audioKey) record.audio.audioKey = keys.audioKey
      touch(record)
    })
    await this.refreshAudio([recordId])
    return 'same'
  }

  /**
   * Looks in `folders` for the files of referenced records that cannot be
   * found, and points each record at its file. A file is matched by its
   * content only (the audio key, else the whole-file key): a name and a size
   * decide which files are read first, never which file is taken. So a renamed
   * or retagged file is found, and a different recording under the old name is not.
   * `folders` must come from the DJ, never from the window: they become trusted.
   */
  async findMissing(folders: readonly string[], signal?: AbortSignal): Promise<RelocateResult> {
    // The folders are the DJ's choice (a native dialog): music may be read from them from now on.
    await this.trust.add(folders)
    await this.refreshAudio()
    const missing = this.state.records.filter((record) => isReferenced(record) && this.audioStatusOf(record.id) !== undefined)
    if (missing.length === 0) return { found: [], stillMissing: [] }
    const scan = await scanSources(folders, { maxFiles: MAX_IMPORT_FILES * 4, exclude: [join(this.dir, RECORDS_DIR), downloadsDirOf(this.dir)], ...(signal ? { signal } : {}) })
    const inUse = new Set(this.state.records.filter((record) => isReferenced(record) && this.audioStatusOf(record.id) === undefined).map((record) => foldPath(record.audio?.reference?.path ?? '')))
    const byAudioKey = new Map<string, RecordId>()
    const byContentKey = new Map<string, RecordId>()
    const likely = new Set<string>()
    for (const record of missing) {
      if (record.audio?.audioKey) byAudioKey.set(record.audio.audioKey, record.id)
      if (record.audio?.contentKey) byContentKey.set(record.audio.contentKey, record.id)
      likely.add(`${record.audio?.fileName.toLowerCase()}|${record.audio?.sizeBytes}`)
    }
    const isLikely = (file: { path: string; sizeBytes: number }): boolean => likely.has(`${basename(file.path).toLowerCase()}|${file.sizeBytes}`)
    const candidates = [...scan.files.filter(isLikely), ...scan.files.filter((file) => !isLikely(file))]
    const matches = new Map<RecordId, { path: string; keys: FileKeys }>()
    for (const file of candidates) {
      if (matches.size === missing.length || signal?.aborted) break
      if (inUse.has(foldPath(file.path))) continue
      const keys = await fileKeysOf(file.path).catch(() => null)
      if (!keys) continue
      const recordId = byContentKey.get(keys.contentKey) ?? (keys.audioKey ? byAudioKey.get(keys.audioKey) : undefined)
      if (recordId && !matches.has(recordId)) matches.set(recordId, { path: file.path, keys })
    }
    if (matches.size > 0) {
      await this.mutate(({ lib }) => {
        for (const [recordId, { path, keys }] of matches) {
          const record = lib.records.find((r) => r.id === recordId)
          if (!isReferenced(record)) continue
          record.audio.reference = { path, mtimeMs: keys.mtimeMs, verifiedAt: new Date().toISOString() }
          record.audio.fileName = basename(path)
          record.audio.sizeBytes = keys.sizeBytes
          record.audio.contentKey = keys.contentKey
          if (keys.audioKey) record.audio.audioKey = keys.audioKey
          touch(record)
        }
      })
      await this.refreshAudio([...matches.keys()])
    }
    const found = [...matches.keys()].filter((recordId) => this.audioStatusOf(recordId) === undefined)
    return { found, stillMissing: missing.map((record) => record.id).filter((recordId) => !found.includes(recordId)) }
  }

  /**
   * "Copy into library": the files of these referenced records are copied into
   * their record folders and the records switch to the copies. Each copy is
   * compared with its original before the switch, and the switch is one write
   * of library.json, so a record is at every instant either wholly referenced
   * or wholly in the library. The audio is the same, so analysis, waveform and
   * preparation are kept. The originals are not touched. Records that are not
   * referenced, or whose file cannot be found, are passed over.
   */
  async consolidate(recordIds: readonly RecordId[]): Promise<RecordId[]> {
    const staged: { recordId: RecordId; from: string; stagedPath: string; sizeBytes: number; contentKey: string }[] = []
    try {
      for (const recordId of recordIds) {
        const record = this.state.records.find((r) => r.id === recordId)
        if (!isReferenced(record)) continue
        const from = await this.openAudio(recordId)
        if (!from) continue
        const dir = this.recordDirOf(recordId)
        await fs.mkdir(dir, { recursive: true })
        const stagedPath = join(dir, `.incoming-${randomUUID()}`)
        staged.push({ recordId, from: record.audio.reference.path, stagedPath, sizeBytes: 0, contentKey: '' })
        await fs.copyFile(from, stagedPath)
        const entry = staged[staged.length - 1]
        entry.sizeBytes = (await fs.stat(stagedPath)).size
        entry.contentKey = await contentKeyOf(stagedPath, entry.sizeBytes)
        const original = await fs.stat(from)
        if (original.size !== entry.sizeBytes || (await contentKeyOf(from, original.size)) !== entry.contentKey) {
          throw new Error(`The copy of "${record.title}" does not match its original`)
        }
      }
      if (staged.length === 0) return []
      const placed: string[] = []
      try {
        return await this.mutate(async (tx) => {
          const copied: RecordId[] = []
          for (const entry of staged) {
            const record = tx.lib.records.find((r) => r.id === entry.recordId)
            // Changed under our hands (detached, relocated): its copy is a leftover, removed below.
            if (!isReferenced(record) || record.audio.reference.path !== entry.from) continue
            const dir = this.recordDirOf(entry.recordId)
            const finalName = await uniqueFileName(dir, sanitiseFileName(record.audio.fileName))
            await fs.rename(entry.stagedPath, join(dir, finalName))
            placed.push(join(dir, finalName))
            const { storage: _storage, reference: _reference, ...rest } = record.audio
            const switched: SelectorRecord = record
            switched.audio = { ...rest, fileName: finalName, sizeBytes: entry.sizeBytes, contentKey: entry.contentKey }
            touch(switched)
            copied.push(entry.recordId)
            tx.afterCommit(async () => void this.located.delete(entry.recordId))
          }
          return copied
        })
      } catch (error) {
        await Promise.all(placed.map((path) => removeQuietly(path)))
        throw error
      }
    } finally {
      // Whatever was not renamed into place is a leftover of this call.
      await Promise.all(staged.map((entry) => removeQuietly(entry.stagedPath)))
    }
  }

  // ------------------------------------------------------------------- move

  /**
   * Points the store at another folder. If it already holds a library, that
   * library is adopted and the current one is left where it is. Otherwise the
   * current library is copied there, the copy is verified file by file, and
   * only then is the old one removed; any failure leaves the old library
   * intact and in use. Kept downloads (`<library>/downloads`) move along.
   *
   * `commit` is where the caller records the new location for the next start
   * (settings.json). It runs once the target is complete and before the store
   * switches to it or removes anything from the old folder; if it throws, the
   * move is undone and the old library stays in use. Without that ordering a
   * crash while the old folder is being removed would reopen a library whose
   * index is intact and whose audio is half gone.
   */
  async moveTo(newDir: string, commit?: (libraryDir: string) => Promise<void>): Promise<MoveResult> {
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
        // The demo edition adopts a library of any size, as it is (see the class comment): the limit only ever
        // refuses adding, so a library of the full edition opens whole and plays whole.
        const { state } = await LibraryStore.load(target, { resetIfUnrecoverable: false })
        await commit?.(target)
        this.dir = target
        this.state = state
        // A library from elsewhere names its own files: none is served until it has been looked at, against the
        // folders this installation trusts.
        this.located.clear()
        this.drivesSeen.clear()
        this.emitChanged()
        void this.refreshAudio().catch(() => undefined)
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
        await copyDownloads(downloadsDirOf(source), downloadsDirOf(target), created)
        // library.json is written last, from memory: its presence is what marks the copy as complete.
        created.push(targetFile, backupPathOf(targetFile))
        await this.persist(this.state, target)
        const written = parseLibraryFile(JSON.parse(await fs.readFile(targetFile, 'utf8')))
        if (written.records.length !== this.state.records.length || written.playlists.length !== this.state.playlists.length) {
          throw new Error('Copy verification failed for library.json')
        }
        // The point of no return is the caller remembering the new place, and it comes before anything is removed
        // from the old one: whenever the process dies, the folder the settings name holds a complete library.
        await commit?.(target)
      } catch (error) {
        for (const path of created) await removeQuietly(path)
        throw new Error(`The library could not be moved (nothing was changed): ${error instanceof Error ? error.message : String(error)}`)
      }

      this.dir = target
      // Only the library's own entries are removed: the old folder may hold unrelated files. library.json goes
      // first, so that an interrupted clean-up leaves loose files behind rather than something that still opens as
      // a library with half its audio missing.
      await removeQuietly(join(source, LIBRARY_FILE))
      await removeQuietly(backupPathOf(join(source, LIBRARY_FILE)))
      await removeQuietly(join(source, RECORDS_DIR))
      await removeQuietly(downloadsDirOf(source))
      await fs.rmdir(source).catch(() => undefined)
      this.emitChanged()
      return { snapshot: this.snapshot(), adopted: false }
    })
  }
}

/**
 * Copies the kept downloads (keptDownloads.ts) of a library being moved, each
 * file together with the note beside it. The target may already have a
 * downloads folder of its own: nothing in it is overwritten, a copied file
 * whose name is taken gets a numbered one (and its note follows it). Every
 * path created is appended to `created`, so the caller can undo the copy.
 */
async function copyDownloads(sourceDir: string, targetDir: string, created: string[]): Promise<void> {
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true })
  } catch {
    return
  }
  if (entries.length === 0) return
  if (!(await pathExists(targetDir))) created.push(targetDir)
  await fs.mkdir(targetDir, { recursive: true })
  const names = new Set(entries.map((entry) => entry.name))
  for (const entry of entries) {
    // A note travels with its file (below); one whose file is gone describes nothing.
    if (isSidecarName(entry.name)) continue
    const from = join(sourceDir, entry.name)
    const dot = entry.isDirectory() ? -1 : entry.name.lastIndexOf('.')
    const stem = dot > 0 ? entry.name.slice(0, dot) : entry.name
    const extension = dot > 0 ? entry.name.slice(dot) : ''
    let to = join(targetDir, entry.name)
    for (let n = 2; (await pathExists(to)) || (await pathExists(sidecarPathOf(to))); n++) to = join(targetDir, `${stem} (${n})${extension}`)
    created.push(to)
    if (entry.isDirectory()) {
      // Not something the app puts there, but a human may have extracted a zip archive in place.
      await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false })
      const copied = await listFiles(to)
      for (const [file, size] of await listFiles(from)) {
        if (copied.get(file) !== size) throw new Error(`Copy verification failed for downloads${sep}${entry.name}${sep}${file}`)
      }
    } else {
      await fs.copyFile(from, to)
      if ((await fs.stat(to)).size !== (await fs.stat(from)).size) throw new Error(`Copy verification failed for downloads${sep}${entry.name}`)
    }
    if (names.has(sidecarPathOf(entry.name))) {
      created.push(sidecarPathOf(to))
      await fs.copyFile(sidecarPathOf(from), sidecarPathOf(to))
    }
  }
}

/** How many more tracks fit in `lib` under `limit`: null without a limit, never negative. */
function roomIn(lib: LibraryFile, limit: number | null): number | null {
  return limit === null ? null : Math.max(0, limit - trackCountOf(lib))
}

/** Inside a transaction: refuses `needed` more tracks when the draft has no room for them. */
function requireRoom(lib: LibraryFile, limit: number | null, needed: number): void {
  const room = roomIn(lib, limit)
  if (room !== null && limit !== null && needed > room) throw new EditionLimitError(limit)
}

/** Stands for "some audio" where only its presence is asked (`isLibraryTrack`). */
const PLACEHOLDER_AUDIO: RecordAudio = { fileName: '', format: 'wav', sizeBytes: 0, importedAt: '', origin: 'manual' }

/**
 * Whether giving this record audio adds a track to the library: it has none yet, and it is not a Demo Crate
 * record. A record that already has audio is a track already (or never one), so replacing its audio adds nothing.
 */
const wouldAddTrack = (record: SelectorRecord | undefined): boolean =>
  record !== undefined && record.audio === undefined && isLibraryTrack({ artists: record.artists, audio: PLACEHOLDER_AUDIO })

/** Thumbnails as YouTube reports them (see providers/youtube.ts); artwork from anywhere else is not Google's. */
const isGoogleImage = (url: string | undefined): boolean => {
  if (!url || !URL.canParse(url)) return false
  return /(^|\.)(ytimg|ggpht|googleusercontent|youtube)\.com$/.test(new URL(url).hostname)
}

/** The only names cover art is ever stored under (see the importer); anything else in library.json is not served. */
export const isCoverFileName = (fileName: string): boolean => /^cover\.(jpg|png|webp|gif)$/.test(fileName)

/**
 * A record's audio is going away or being replaced: everything that was read
 * from or computed for the old file goes with it. Returns the cover file to
 * delete after the commit, if the record had one of its own.
 */
function forgetDerivedFromAudio(record: SelectorRecord): string | undefined {
  delete record.detectedBpm
  delete record.analysisError
  delete record.tagHints
  delete record.serato
  const cover = record.artworkFile
  if (cover === undefined) return undefined
  delete record.artworkFile
  // Only the URL that pointed at that file; artwork reported by a streaming service stays.
  if (record.artworkUrl?.startsWith(`${MEDIA_SCHEME}:`)) delete record.artworkUrl
  return isCoverFileName(cover) ? cover : undefined
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Temp files of `writeFileAtomic` ("<name>.tmp-<pid>-<n>") and audio staged by `installAudio`. */
const isLeftoverFile = (name: string): boolean => /\.tmp-\d+-\d+$/.test(name) || name.startsWith('.incoming-')

/**
 * Removes what a run that was killed mid-operation left in the library folder:
 * temp files of interrupted writes, staged audio that was never installed, and
 * record folders whose import never reached library.json (`importFiles` copies
 * every file before its one commit, so a kill during a large import can leave
 * gigabytes that no record refers to and nothing would ever reclaim).
 *
 * Only safe while nothing else is using the library, hence only called from
 * `open`. A folder is taken for an abandoned import only if it is named like
 * the ids this store generates, no record refers to it, and it holds no
 * analysis or waveform: an import that never committed was never analysed,
 * whereas a folder with those files once belonged to a real record and is left
 * for a human to judge. Anything else in records/ is not ours to touch.
 */
async function sweepLeftovers(dir: string, lib: LibraryFile): Promise<LibrarySweep> {
  const sweep: LibrarySweep = { orphanFolders: 0, tempFiles: 0 }
  const removeLeftoverFiles = async (folder: string, names: readonly string[]): Promise<void> => {
    for (const name of names) {
      if (!isLeftoverFile(name)) continue
      await removeQuietly(join(folder, name))
      sweep.tempFiles++
    }
  }
  const namesIn = (folder: string): Promise<string[]> => fs.readdir(folder).catch(() => [])

  await removeLeftoverFiles(dir, (await namesIn(dir)).filter((name) => name.startsWith(`${LIBRARY_FILE}.`)))

  const recordsDir = join(dir, RECORDS_DIR)
  const known = new Set(lib.records.map((record) => record.id))
  const folders = (await fs.readdir(recordsDir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory())
  const visit = async (name: string): Promise<void> => {
    const folder = join(recordsDir, name)
    const names = await namesIn(folder)
    if (known.has(name)) {
      await removeLeftoverFiles(folder, names)
    } else if (UUID.test(name) && !names.includes(ANALYSIS_FILE) && !names.includes(WAVEFORM_FILE)) {
      await removeQuietly(folder)
      sweep.orphanFolders++
    }
  }
  // A few at a time: a large library has thousands of folders, possibly on a slow external drive.
  const BATCH = 16
  for (let i = 0; i < folders.length; i += BATCH) {
    await Promise.all(folders.slice(i, i + BATCH).map((entry) => visit(entry.name)))
  }
  return sweep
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
