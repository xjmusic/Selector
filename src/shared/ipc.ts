/**
 * Selector — the bridge contract between the renderer and the main process.
 *
 * The preload script exposes exactly one object, `window.selector: SelectorApi`.
 * Every method is an `ipcRenderer.invoke` on the channel `selector:<namespace>.<method>`
 * (see `channelOf`). Main-process handlers are registered against the same names.
 * Push notifications from main arrive on the single channel `EVENT_CHANNEL`.
 */
import type {
  AcquireStatus,
  ConnectionProvider,
  ConnectionsState,
  KeptDownloadInfo,
  LibrarySnapshot,
  Playlist,
  PlaylistId,
  Preparation,
  ProviderConfig,
  RecordAnalysis,
  RecordAudio,
  RecordId,
  RemotePlaylist,
  SelectorRecord,
  Settings,
  SyncProgress,
  SyncProvider,
  WaveformData,
} from './types'

export const EVENT_CHANNEL = 'selector:event'

/** Custom protocol serving library audio to the renderer: `selector-media://audio/<recordId>`. */
export const MEDIA_SCHEME = 'selector-media'
export const audioUrl = (recordId: RecordId, cacheBust?: string): string =>
  `${MEDIA_SCHEME}://audio/${encodeURIComponent(recordId)}${cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : ''}`

/** Largest audio file `library.importBuffer` accepts: far above any real track, far below what would exhaust memory. */
export const MAX_IMPORT_BUFFER_BYTES = 512 * 1024 * 1024

/**
 * Why the bytes of a `library.importBuffer` call must not be sent, or null if
 * they may. Asked in the preload, before anything crosses IPC: copying half a
 * gigabyte to the main process only to have it refused there helps nobody.
 * The main process checks again; this is a courtesy, not the boundary.
 */
export function importBufferRefusal(file: unknown): string | null {
  const data = typeof file === 'object' && file !== null ? (file as { data?: unknown }).data : undefined
  const size = data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data.byteLength : null
  // Anything that is not bytes at all is left for the main process to name precisely.
  if (size === null) return null
  if (size === 0) return 'The audio to import is empty.'
  if (size > MAX_IMPORT_BUFFER_BYTES) {
    return `The audio to import is too large: ${(size / (1024 * 1024)).toFixed(0)} MB, and at most ${MAX_IMPORT_BUFFER_BYTES / (1024 * 1024)} MB can be imported this way.`
  }
  return null
}

/** Argument of `library.reveal` for the folder of kept downloads. Not a valid record id: ids are uuids. */
export const REVEAL_DOWNLOADS = 'downloads'

export type AppEvent =
  | { type: 'library-changed'; library: LibrarySnapshot }
  | { type: 'connections-changed'; connections: ConnectionsState }
  | { type: 'settings-changed'; settings: Settings }
  | { type: 'sync-progress'; progress: SyncProgress }
  | { type: 'acquire-status'; status: AcquireStatus }
  /** An item of the application menu that the renderer carries out. */
  | { type: 'menu-command'; command: MenuCommand }

/** Menu items handled in the renderer. `open-settings`: Settings… / Preferences… (Ctrl/Cmd+,). */
export type MenuCommand = 'open-settings'

export interface AppInfo {
  version: string
  platform: string
  /** True when launched by the automated smoke test. */
  smoke: boolean
  /**
   * True when the smoke test was launched with SELECTOR_SMOKE_NO_AUDIO=1: the
   * audio engine must not open an output and runs on its simulated clock, as it
   * would on a machine without an audio device. Never true outside a smoke run.
   */
  smokeNoAudio: boolean
  /** False when the OS keychain is unavailable and tokens are stored unencrypted. */
  secretsEncrypted: boolean
}

export interface SelectorApi {
  app: {
    getInfo(): Promise<AppInfo>
    openExternal(url: string): Promise<void>
    /**
     * Absolute path of a File dropped onto the window ('' if it has none).
     * Synchronous and implemented in the preload (webUtils), not over IPC.
     */
    getPathForFile(file: File): string
  }

  library: {
    get(): Promise<LibrarySnapshot>
    /** Shows a folder picker and moves the library there. Resolves to the new snapshot, or null if cancelled. */
    chooseDir(): Promise<LibrarySnapshot | null>
    /**
     * Opens a folder in the OS file manager: the record's folder, the library
     * folder (no argument), or with the literal `'downloads'` the folder
     * `<library>/downloads` where purchases that could not be attached are kept.
     */
    reveal(target?: RecordId | typeof REVEAL_DOWNLOADS): Promise<void>

    createLocalPlaylist(name: string): Promise<Playlist>
    renamePlaylist(playlistId: PlaylistId, name: string): Promise<void>
    /** Removes the playlist. Records that are in no other playlist and have no audio are removed too. */
    deletePlaylist(playlistId: PlaylistId): Promise<void>
    /**
     * Puts existing records into a LOCAL playlist as well (a record can be in
     * any number of playlists; nothing is copied). Records already in it are
     * left where they are. Resolves to the playlist as it is afterwards.
     */
    addToPlaylist(playlistId: PlaylistId, recordIds: RecordId[]): Promise<Playlist>
    /**
     * Takes records out of a LOCAL playlist. The records themselves stay in
     * the library, except those with no audio that are in no other playlist
     * (the same rule as `deletePlaylist`). Resolves to the playlist afterwards.
     */
    removeFromPlaylist(playlistId: PlaylistId, recordIds: RecordId[]): Promise<Playlist>

    /**
     * Shows a file picker (or uses `filePaths`), creates one record per audio
     * file in the given local playlist and copies the audio into the library.
     * Renderer-supplied paths are only ever copy sources and are validated
     * (absolute, existing, audio extension). Resolves to the created records.
     */
    importFiles(playlistId: PlaylistId, filePaths?: string[]): Promise<SelectorRecord[]>
    /**
     * Creates one record in a local playlist from audio bytes produced inside the
     * app (the synthesized demo records). `fileName` must carry an audio extension.
     */
    importBuffer(
      playlistId: PlaylistId,
      file: { fileName: string; data: ArrayBuffer; title: string; artists: string[] },
    ): Promise<SelectorRecord>
    /** Attaches an audio file to an existing record (picker if `filePath` omitted). Null if cancelled. */
    attachAudio(recordId: RecordId, filePath?: string): Promise<SelectorRecord | null>
    /**
     * Downloads kept in `<library>/downloads` because they could not be attached
     * to their record (README 7c), remembered across restarts. Attaching one with
     * `attachAudio(recordId, filePath)` removes the kept copy once it has succeeded.
     */
    listKeptDownloads(): Promise<KeptDownloadInfo[]>
    /** Stops offering the kept downloads of a record. The files stay in the downloads folder. */
    dismissKeptDownloads(recordId: RecordId): Promise<void>
    /** Removes the record's audio file and cached analysis; the record goes back to `wanted`. */
    detachAudio(recordId: RecordId): Promise<void>

    updateRecord(
      recordId: RecordId,
      patch: Partial<Pick<SelectorRecord, 'title' | 'artists' | 'album'>>,
    ): Promise<SelectorRecord>
    /** Replaces the record's preparation metadata (README 8). */
    savePrep(recordId: RecordId, prep: Preparation): Promise<SelectorRecord>
    /**
     * Stores facts learned on first decode (duration, sample rate, channels).
     *
     * `audioImportedAt`, here and on `saveAnalysis` / `saveWaveform`: the
     * `audio.importedAt` of the file the result was computed from. Pass it
     * whenever the result took time to compute. The call is then refused if the
     * record's audio has been replaced in the meantime, instead of attaching
     * the old file's result to the new file.
     */
    setAudioInfo(
      recordId: RecordId,
      info: Pick<RecordAudio, 'durationSec' | 'sampleRate' | 'channels'>,
      audioImportedAt?: string,
    ): Promise<SelectorRecord>
    deleteRecord(recordId: RecordId): Promise<void>

    getAnalysis(recordId: RecordId): Promise<RecordAnalysis | null>
    /** Persists analysis and sets `record.analysisKey`. */
    saveAnalysis(recordId: RecordId, analysis: RecordAnalysis, audioImportedAt?: string): Promise<SelectorRecord>
    getWaveform(recordId: RecordId): Promise<WaveformData | null>
    saveWaveform(recordId: RecordId, waveform: WaveformData, audioImportedAt?: string): Promise<void>
  }

  connections: {
    get(): Promise<ConnectionsState>
    /** Stores the user's OAuth client for Spotify or YouTube. */
    configure(provider: SyncProvider, config: ProviderConfig): Promise<ConnectionsState>
    /** Runs the interactive sign-in for the provider. */
    connect(provider: ConnectionProvider): Promise<ConnectionsState>
    disconnect(provider: ConnectionProvider): Promise<ConnectionsState>
  }

  playlists: {
    /** Lists the playlists on the connected account. */
    listRemote(provider: SyncProvider): Promise<RemotePlaylist[]>
    /** Starts/stops syncing a remote playlist. Enabling performs an initial sync. */
    setSync(provider: SyncProvider, remoteId: string, enabled: boolean): Promise<LibrarySnapshot>
    /** Re-syncs one playlist, or every sync-enabled playlist. */
    syncNow(playlistId?: PlaylistId): Promise<LibrarySnapshot>
  }

  acquire: {
    /**
     * README 7c. Opens the in-app Beatport window on a search for the record and
     * arms download capture: the next file downloaded from Beatport is imported
     * into the library and attached to this record. The human confirms the
     * purchase inside the Beatport window.
     */
    findOnBeatport(recordId: RecordId): Promise<void>
    cancel(recordId: RecordId): Promise<void>
  }

  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }

  /** Subscribes to push events from the main process. Returns an unsubscribe function. */
  onEvent(listener: (event: AppEvent) => void): () => void
}

/**
 * Namespaces of `SelectorApi` that map to invoke channels. Methods implemented
 * directly in the preload (`app.getPathForFile`) are not listed. The main
 * process derives its handler types from this list (`NamespaceHandlers`).
 *
 * Every mutating call must be followed by the matching `*-changed` event; the
 * renderer's stores rely on it instead of re-fetching.
 */
export const API_SHAPE = {
  app: ['getInfo', 'openExternal'],
  library: [
    'get',
    'chooseDir',
    'reveal',
    'createLocalPlaylist',
    'renamePlaylist',
    'deletePlaylist',
    'addToPlaylist',
    'removeFromPlaylist',
    'importFiles',
    'importBuffer',
    'attachAudio',
    'listKeptDownloads',
    'dismissKeptDownloads',
    'detachAudio',
    'updateRecord',
    'savePrep',
    'setAudioInfo',
    'deleteRecord',
    'getAnalysis',
    'saveAnalysis',
    'getWaveform',
    'saveWaveform',
  ],
  connections: ['get', 'configure', 'connect', 'disconnect'],
  playlists: ['listRemote', 'setSync', 'syncNow'],
  acquire: ['findOnBeatport', 'cancel'],
  settings: ['get', 'set'],
} as const satisfies { [K in Exclude<keyof SelectorApi, 'onEvent'>]: readonly (keyof SelectorApi[K])[] }

export const channelOf = (namespace: string, method: string): string => `selector:${namespace}.${method}`
