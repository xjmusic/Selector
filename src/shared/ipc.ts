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
  ImportMode,
  ImportProgress,
  ImportResult,
  KeptDownloadInfo,
  LibrarySnapshot,
  OnboardingPatch,
  OnboardingState,
  Playlist,
  PlaylistId,
  Preparation,
  ProcessMemorySample,
  ProviderConfig,
  RecordAnalysis,
  RecordAudio,
  RecordId,
  RelocateResult,
  RemotePlaylist,
  SelectorRecord,
  Settings,
  SyncProgress,
  SyncProvider,
  WaveformData,
} from './types'
import type { UsageEvent, UsagePrivacy } from './usage'
import type { DecoderJob, DecoderRunResult } from './decoder'
import type { Edition, Store } from './edition'

export const EVENT_CHANNEL = 'selector:event'

/** Custom protocol serving library audio to the renderer: `selector-media://audio/<recordId>`. */
export const MEDIA_SCHEME = 'selector-media'
export const audioUrl = (recordId: RecordId, cacheBust?: string): string =>
  `${MEDIA_SCHEME}://audio/${encodeURIComponent(recordId)}${cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : ''}`

/**
 * Cover art of a record, taken from its audio file's tags at import:
 * `selector-media://art/<recordId>`. `version` only makes the URL change when the art does.
 */
export const artworkUrl = (recordId: RecordId, version?: string): string =>
  `${MEDIA_SCHEME}://art/${encodeURIComponent(recordId)}${version ? `?v=${encodeURIComponent(version)}` : ''}`

/** Most files one import takes; the rest are reported as skipped. A bound, not a target: every file is copied. */
export const MAX_IMPORT_FILES = 5000

/** Something chosen in the application menu that the renderer carries out. */
export type MenuCommand =
  | 'import-files'
  | 'import-folder'
  /** Settings… (Ctrl/Cmd+,). */
  | 'open-settings'
  /** Help → Show Welcome: the two welcome pages again (does not count as a first launch). */
  | 'show-welcome'
  /** Help → Resume Tutorial has been carried out by the main process; the renderer says so. */
  | 'tutorial-restarted'
  /** Help → Diagnostics…: the renderer shows its read-only diagnostics dialog. */
  | 'show-diagnostics'

export interface ImportOptions {
  /** Chosen by the renderer so progress events and `cancelImport` can refer to the import before it resolves. */
  importId: string
  /**
   * The local playlist everything goes into. Without it each top-level folder
   * becomes (or reuses) a local playlist of its own name, and loose files go to "Imports".
   */
  playlistId?: PlaylistId
  /** Which picker to show when `paths` is null. */
  pick?: 'files' | 'folder'
  /**
   * Leave the files where they are, or copy them into the library. Without it
   * the saved setting applies, and files are copied when nothing was ever chosen.
   */
  mode?: ImportMode
}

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
  /** About a Beatport download that belongs to no single record (a zip whose tracks matched nothing). */
  | { type: 'acquire-notice'; message: string }
  | { type: 'import-progress'; progress: ImportProgress }
  /** An item of the application menu that the renderer carries out. */
  | { type: 'menu-command'; command: MenuCommand }
  /** Tutorial progress changed (a milestone, hide/show from the menu, restart). */
  | { type: 'onboarding-changed'; onboarding: OnboardingState }
  /** Usage reporting changed state: an answer was given, the switch was moved, a summary was sent, local stats were reset. */
  | { type: 'usage-changed'; privacy: UsagePrivacy }
  /**
   * The app window was shown, hidden, minimised or restored (`app.isWindowShown`). With background throttling off
   * (a DJ's clock must keep running behind other windows) the page is told nothing else: it stays "visible".
   */
  | { type: 'window-shown'; shown: boolean }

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
  /**
   * True only when a measurement script launched the app with SELECTOR_MEMORY_PROBE=1 on a throwaway
   * SELECTOR_USER_DATA (scripts/verify-memory.mjs): the renderer then installs its memory probe
   * (renderer/src/diagnostics/memoryProbe.ts). Never true for someone's own library.
   */
  memoryProbe: boolean
  /**
   * Installed memory, bytes (`os.totalmem()` in the main process): sizes the renderer's audio-memory budget
   * (renderer/src/engine/memoryBudget.ts). `navigator.deviceMemory` is no substitute: it is rounded and capped.
   */
  systemMemoryBytes: number
  /**
   * The audio-memory tier forced with SELECTOR_MEMORY_TIER=low|standard, for tests and measurements of the low
   * tier on a large machine; null when the machine's memory decides. Honoured only for a smoke run or a throwaway
   * SELECTOR_USER_DATA, never for someone's own library.
   */
  memoryTier: 'low' | 'standard' | null
  /** Which edition of the app this is (./edition): the full one, or the demo with its limited library. Fixed at build time. */
  edition: Edition
  /** The store this build was made for; null for a direct build. */
  store: Store | null
  /** How many tracks the library holds in this edition (see `isLibraryTrack` in ./types); null when there is no limit. */
  trackLimit: number | null
  /** Where "Get the full version" leads: the full edition in this build's store, or xjmusic.com/selector. Always https. */
  fullVersionUrl: string
}

export interface SelectorApi {
  app: {
    getInfo(): Promise<AppInfo>
    openExternal(url: string): Promise<void>
    /**
     * Whether the app window can be seen at all: shown and not minimised. The Perform screen's animation-frame loop
     * stops while it cannot (issue #16 step 10d): frames painted into a window that is never presented were kept
     * waiting for their presentation time, which never comes, and the renderer grew by some 25 MB an hour.
     */
    isWindowShown(): Promise<boolean>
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
     * Imports the user's own music: `paths` may mix files and folders (folders
     * are walked recursively); null shows the picker named by `options.pick` and
     * resolves to null if it is cancelled. Never rejects because of a file: what
     * could not be imported is listed in the result with the reason. Progress
     * arrives as `import-progress` events carrying `options.importId`.
     */
    importPaths(paths: string[] | null, options: ImportOptions): Promise<ImportResult | null>
    /** Stops a running import. What was already copied is kept. */
    cancelImport(importId: string): Promise<void>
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
    /**
     * Removes the record's audio and cached analysis; the record goes back to `wanted`. A file the library copied
     * is deleted; a file left where the DJ keeps it is only forgotten, never touched.
     */
    detachAudio(recordId: RecordId): Promise<void>
    /**
     * Copies the files of records that were left in place into the library, so they no longer depend on where the
     * originals are. Each copy is checked before the record switches over; analysis and preparation are kept.
     * Resolves to the records that were copied.
     */
    copyIntoLibrary(recordIds: RecordId[]): Promise<RecordId[]>
    /**
     * Shows a folder picker and looks there for the files of records whose file is missing, by content, not by
     * name. Null if the picker was cancelled.
     */
    findMissingAudio(): Promise<RelocateResult | null>
    /**
     * Shows a file picker for one record whose file is missing. The same audio is taken at once; different audio
     * is refused with `differentAudio`; calling again with `acceptDifferent` takes that same file, which then replaces the record's
     * audio and its preparation has to be confirmed again. Null if the picker was cancelled.
     */
    locateAudio(recordId: RecordId, options?: { acceptDifferent?: boolean }): Promise<RelocateResult | null>
    /**
     * For a library whose records point at folders this installation was never shown (a library from another
     * computer): asks, with a native folder picker, for a folder to allow. Null if cancelled.
     */
    trustAudioFolder(): Promise<LibrarySnapshot | null>
    /** Looks again at where every file left in place is (a drive was plugged in). */
    refreshAudio(): Promise<LibrarySnapshot>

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
    /**
     * Remembers that the automatic analysis of the record's current audio failed
     * (`message`), or forgets it (null) so the record is tried again.
     */
    setAnalysisFailure(recordId: RecordId, message: string | null, audioImportedAt?: string): Promise<SelectorRecord>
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

  /** The welcome and the built-in tutorial: their progress, kept per install. */
  onboarding: {
    get(): Promise<OnboardingState>
    /** Validated and stamped by the main process; every change is followed by `onboarding-changed`. */
    update(patch: OnboardingPatch): Promise<OnboardingState>
  }

  /**
   * Opt-in usage reporting (src/shared/usage.ts; PRIVACY.md says what it is in plain words). The reporting itself is
   * in the main process; these five calls are all the window has of it.
   */
  usage: {
    /** Where reporting stands, the lines to show, what would be sent next and what was sent last. */
    getPrivacy(): Promise<UsagePrivacy>
    /** The person's answer to the question, or the switch in Settings › Privacy. Followed by `usage-changed`. */
    setConsent(share: boolean): Promise<UsagePrivacy>
    /** Clears what reporting keeps on this computer; the answer stays. Followed by `usage-changed`. */
    resetLocal(): Promise<UsagePrivacy>
    /** Settings › Privacy was opened. */
    privacyOpened(): Promise<void>
    /**
     * One thing happened, once, now. A name from the closed list and nothing else: no number, no text, so nothing
     * of a person's music can travel with it. The main process refuses any other value.
     */
    record(event: UsageEvent): Promise<void>
  }

  /** What the app knows about itself while it runs, for Help → Diagnostics and the measurement scripts. Read-only. */
  diagnostics: {
    /** Memory of every process of the app right now, read in the main process (`app.getAppMetrics()`). */
    getMemory(): Promise<ProcessMemorySample[]>
  }

  /**
   * The decode helper (issue #16, step 4b; src/shared/decoder.ts): audio is decoded, and decks prepared, in a
   * short-lived hidden window of its own. The result arrives over a MessagePort the main process hands the page
   * (DECODER_PORT_CHANNEL); `run` answers once the helper is gone.
   */
  decoder: {
    /** `test.crash`: smoke runs only (ignored otherwise), the helper is crashed once it has its job. */
    run(jobId: string, job: DecoderJob, test?: { crash?: boolean }): Promise<DecoderRunResult>
    /** Stops a job: drops it from the queue, or ends its helper. Its `run` answers `cancelled`. */
    cancel(jobId: string): Promise<void>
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
  app: ['getInfo', 'openExternal', 'isWindowShown'],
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
    'importPaths',
    'cancelImport',
    'importBuffer',
    'attachAudio',
    'listKeptDownloads',
    'dismissKeptDownloads',
    'detachAudio',
    'copyIntoLibrary',
    'findMissingAudio',
    'locateAudio',
    'trustAudioFolder',
    'refreshAudio',
    'updateRecord',
    'savePrep',
    'setAudioInfo',
    'deleteRecord',
    'getAnalysis',
    'saveAnalysis',
    'getWaveform',
    'saveWaveform',
    'setAnalysisFailure',
  ],
  connections: ['get', 'configure', 'connect', 'disconnect'],
  playlists: ['listRemote', 'setSync', 'syncNow'],
  acquire: ['findOnBeatport', 'cancel'],
  settings: ['get', 'set'],
  onboarding: ['get', 'update'],
  usage: ['getPrivacy', 'setConsent', 'resetLocal', 'privacyOpened', 'record'],
  diagnostics: ['getMemory'],
  decoder: ['run', 'cancel'],
} as const satisfies { [K in Exclude<keyof SelectorApi, 'onEvent'>]: readonly (keyof SelectorApi[K])[] }

export const channelOf = (namespace: string, method: string): string => `selector:${namespace}.${method}`
