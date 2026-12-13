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

export type AppEvent =
  | { type: 'library-changed'; library: LibrarySnapshot }
  | { type: 'connections-changed'; connections: ConnectionsState }
  | { type: 'settings-changed'; settings: Settings }
  | { type: 'sync-progress'; progress: SyncProgress }
  | { type: 'acquire-status'; status: AcquireStatus }

export interface AppInfo {
  version: string
  platform: string
  /** True when launched by the automated smoke test. */
  smoke: boolean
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
    /** Opens the record's folder (or the library folder) in the OS file manager. */
    reveal(recordId?: RecordId): Promise<void>

    createLocalPlaylist(name: string): Promise<Playlist>
    renamePlaylist(playlistId: PlaylistId, name: string): Promise<void>
    /** Removes the playlist. Records that are in no other playlist and have no audio are removed too. */
    deletePlaylist(playlistId: PlaylistId): Promise<void>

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
    /** Removes the record's audio file and cached analysis; the record goes back to `wanted`. */
    detachAudio(recordId: RecordId): Promise<void>

    updateRecord(
      recordId: RecordId,
      patch: Partial<Pick<SelectorRecord, 'title' | 'artists' | 'album'>>,
    ): Promise<SelectorRecord>
    /** Replaces the record's preparation metadata (README 8). */
    savePrep(recordId: RecordId, prep: Preparation): Promise<SelectorRecord>
    /** Stores facts learned on first decode (duration, sample rate, channels). */
    setAudioInfo(
      recordId: RecordId,
      info: Pick<RecordAudio, 'durationSec' | 'sampleRate' | 'channels'>,
    ): Promise<SelectorRecord>
    deleteRecord(recordId: RecordId): Promise<void>

    getAnalysis(recordId: RecordId): Promise<RecordAnalysis | null>
    /** Persists analysis and sets `record.analysisKey`. */
    saveAnalysis(recordId: RecordId, analysis: RecordAnalysis): Promise<SelectorRecord>
    getWaveform(recordId: RecordId): Promise<WaveformData | null>
    saveWaveform(recordId: RecordId, waveform: WaveformData): Promise<void>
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
    'importFiles',
    'importBuffer',
    'attachAudio',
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
