/**
 * Live mirror of everything the main process owns: library, settings,
 * connections, plus transient acquire / sync progress. The main process is the
 * source of truth; this store only ever replaces its copies from bridge
 * responses and push events, it never edits them optimistically.
 */
import { create } from 'zustand'
import type { AppEvent, AppInfo } from '@shared/ipc'
import {
  DEFAULT_SETTINGS,
  type AcquireStatus,
  type ConnectionsState,
  type KeptDownloadInfo,
  type LibrarySnapshot,
  type Playlist,
  type PlaylistId,
  type RecordId,
  type SelectorRecord,
  type Settings,
  type SyncProgress,
  type SyncProvider,
} from '@shared/types'
import { errorMessage, toast } from './toasts'

export * from './recordView'

/**
 * A Beatport download that could not be attached automatically and was kept
 * in `<library>/downloads` (AcquireStatus.filePath), remembered so the library
 * screen can offer to attach it.
 */
export interface KeptDownload {
  filePath: string
  message?: string
  /** `audio.importedAt` of the record when the download failed; a different value means its audio has changed since. */
  audioImportedAt?: string
}

export interface LibraryData {
  library: LibrarySnapshot
  settings: Settings
  connections: ConnectionsState | null
  appInfo: AppInfo | null
  /** In-flight Beatport acquisitions by record (README 7c). Terminal stages are removed. */
  acquire: Record<RecordId, AcquireStatus>
  /** Latest sync progress per `syncKey`. */
  sync: Record<string, SyncProgress>
  /** Kept downloads by the record they were meant for, until attached, superseded or dismissed. */
  keptDownloads: Record<RecordId, KeptDownload>
}

export interface LibraryState extends LibraryData {
  /** True once the first load finished (successfully or not). */
  loaded: boolean
  loadError?: string
  /** Why `connections` is null, when the main process could not report them. */
  connectionsError?: string
  /** Loads everything and subscribes to push events. Safe to call repeatedly. */
  init(): Promise<void>
  /** Re-fetches library, settings and connections (used after a failed first load). */
  reload(): Promise<void>
  setLibrary(library: LibrarySnapshot): void
  setSettings(settings: Settings): void
  setConnections(connections: ConnectionsState): void
  dismissKeptDownload(recordId: RecordId): void
}

/**
 * The kept downloads the main process remembers (read once, at start), as the
 * screen offers them: one per record, the newest, and only while the record
 * has not received audio since the file was kept.
 */
export function keptDownloadsFrom(listed: readonly KeptDownloadInfo[], library: LibrarySnapshot): Record<RecordId, KeptDownload> {
  const kept: Record<RecordId, KeptDownload> = {}
  for (const info of [...listed].sort((a, b) => a.keptAt.localeCompare(b.keptAt))) {
    const record = library.records.find((r) => r.id === info.recordId)
    if (!record) continue
    const audioImportedAt = record.audio?.importedAt
    if (audioImportedAt !== undefined && Date.parse(audioImportedAt) > Date.parse(info.keptAt)) continue
    kept[info.recordId] = {
      filePath: info.filePath,
      ...(info.message ? { message: info.message } : {}),
      ...(audioImportedAt ? { audioImportedAt } : {}),
    }
  }
  return kept
}

const EMPTY_LIBRARY: LibrarySnapshot = { libraryDir: '', records: [], playlists: [] }

export const syncKey = (progress: Pick<SyncProgress, 'playlistId' | 'provider'>): string =>
  progress.playlistId ?? `provider:${progress.provider}`

const ACQUIRE_TERMINAL: ReadonlySet<AcquireStatus['stage']> = new Set(['imported', 'cancelled', 'error'])

/** Pure reducer for push events, kept separate from side effects (toasts, IPC) so it can be unit-tested. */
export function applyEvent<T extends LibraryData>(state: T, event: AppEvent): T {
  switch (event.type) {
    case 'library-changed': {
      // A kept download stops being on offer once its record is gone or has received audio (this file or another).
      const kept = Object.entries(state.keptDownloads).filter(([recordId, download]) => {
        const record = event.library.records.find((r) => r.id === recordId)
        return record !== undefined && record.audio?.importedAt === download.audioImportedAt
      })
      const keptDownloads = kept.length === Object.keys(state.keptDownloads).length ? state.keptDownloads : Object.fromEntries(kept)
      return { ...state, library: event.library, keptDownloads }
    }
    case 'connections-changed':
      return { ...state, connections: event.connections }
    case 'settings-changed':
      return { ...state, settings: event.settings }
    case 'sync-progress':
      return { ...state, sync: { ...state.sync, [syncKey(event.progress)]: event.progress } }
    case 'acquire-status': {
      const acquire = { ...state.acquire }
      if (ACQUIRE_TERMINAL.has(event.status.stage)) delete acquire[event.status.recordId]
      else acquire[event.status.recordId] = event.status
      // Any newer status for the record (a fresh search, a successful import) supersedes the file kept earlier.
      // The object is only replaced when it changes: download progress arrives often and must not re-render its readers.
      let keptDownloads = state.keptDownloads
      const keepsFile = event.status.stage === 'error' && !!event.status.filePath
      if (keepsFile || event.status.recordId in keptDownloads) {
        keptDownloads = { ...keptDownloads }
        delete keptDownloads[event.status.recordId]
      }
      if (event.status.stage === 'error' && event.status.filePath) {
        const audioImportedAt = state.library.records.find((r) => r.id === event.status.recordId)?.audio?.importedAt
        keptDownloads[event.status.recordId] = {
          filePath: event.status.filePath,
          ...(event.status.message ? { message: event.status.message } : {}),
          ...(audioImportedAt ? { audioImportedAt } : {}),
        }
      }
      return { ...state, acquire, keptDownloads }
    }
    default:
      return state
  }
}

let explainedDownload = false

function announce(event: AppEvent, state: LibraryData): void {
  if (event.type === 'acquire-status') {
    const { stage, message, recordId } = event.status
    const title = state.library.records.find((r) => r.id === recordId)?.title ?? 'record'
    if (stage === 'imported') toast.success(`Downloaded "${title}"`)
    else if (stage === 'awaiting-purchase' && message && !explainedDownload) {
      // Once per run is enough: after that the row itself says what to do.
      explainedDownload = true
      toast.info(message)
    }
    else if (stage === 'error') toast.error(`Beatport: ${message ?? `could not acquire "${title}"`}`)
  } else if (event.type === 'acquire-notice') {
    toast.info(`Beatport: ${event.message}`)
  } else if (event.type === 'sync-progress') {
    const { stage, message, newRecords, provider } = event.progress
    if (stage === 'error') toast.error(`Sync (${provider}): ${message ?? 'failed'}`)
    else if (stage === 'done' && newRecords) toast.success(`Sync found ${newRecords} new record${newRecords === 1 ? '' : 's'}`)
  }
}

let initPromise: Promise<void> | null = null

export const useLibrary = create<LibraryState>((set, get) => {
  /**
   * Only the library is essential. Settings, connections and app info degrade
   * on their own (defaults / "unavailable") so one failing subsystem in the
   * main process cannot keep the user out of their records.
   */
  const fetchAll = async (): Promise<void> => {
    const [library, settings, connections, appInfo, kept] = await Promise.allSettled([
      window.selector.library.get(),
      window.selector.settings.get(),
      window.selector.connections.get(),
      window.selector.app.getInfo(),
      window.selector.library.listKeptDownloads(),
    ])
    if (library.status === 'rejected') {
      set({ loaded: true, loadError: errorMessage(library.reason) })
      return
    }
    set({
      library: library.value,
      loaded: true,
      loadError: undefined,
      connectionsError: connections.status === 'rejected' ? errorMessage(connections.reason) : undefined,
      ...(settings.status === 'fulfilled' ? { settings: settings.value } : {}),
      ...(connections.status === 'fulfilled' ? { connections: connections.value } : {}),
      ...(appInfo.status === 'fulfilled' ? { appInfo: appInfo.value } : {}),
    })
    // What was kept before this run, under anything the events of this run have already reported (those are newer).
    if (kept.status === 'fulfilled') set((state) => ({ keptDownloads: { ...keptDownloadsFrom(kept.value, library.value), ...state.keptDownloads } }))
    if (settings.status === 'rejected') toast.error(`Could not read settings, using defaults: ${errorMessage(settings.reason)}`)
  }

  return {
    library: EMPTY_LIBRARY,
    settings: DEFAULT_SETTINGS,
    connections: null,
    appInfo: null,
    acquire: {},
    sync: {},
    keptDownloads: {},
    loaded: false,
    loadError: undefined,
    connectionsError: undefined,

    init() {
      if (!initPromise) {
        // Subscribe before fetching so no event between the two is lost.
        window.selector.onEvent((event) => {
          announce(event, get())
          set((state) => applyEvent(state, event))
        })
        initPromise = fetchAll()
      }
      return initPromise
    },
    reload: fetchAll,
    setLibrary(library) {
      // Through the reducer, so a snapshot returned by a call prunes kept downloads exactly like the pushed one would.
      set((state) => applyEvent(state, { type: 'library-changed', library }))
    },
    setSettings(settings) {
      set({ settings })
    },
    setConnections(connections) {
      set({ connections, connectionsError: undefined })
    },
    dismissKeptDownload(recordId) {
      // Remembered on disk too, or the offer would be back after a restart. The file itself stays in the folder.
      void window.selector.library.dismissKeptDownloads(recordId).catch((error: unknown) => {
        toast.error(`Could not dismiss the kept download for good: ${errorMessage(error)}`)
      })
      set((state) => {
        if (!(recordId in state.keptDownloads)) return state
        const keptDownloads = { ...state.keptDownloads }
        delete keptDownloads[recordId]
        return { keptDownloads }
      })
    },
  }
})

// ---- Selectors -----------------------------------------------------------

export const selectPlaylist =
  (playlistId: PlaylistId | undefined) =>
  (state: LibraryState): Playlist | undefined =>
    playlistId ? state.library.playlists.find((p) => p.id === playlistId) : undefined

export const selectRecord =
  (recordId: RecordId | undefined) =>
  (state: LibraryState): SelectorRecord | undefined =>
    recordId ? state.library.records.find((r) => r.id === recordId) : undefined

export const isSyncActive = (progress: SyncProgress | undefined): boolean =>
  progress?.stage === 'fetching' || progress?.stage === 'merging'

/** Whether anything belonging to the provider (or the provider-wide sync) is in flight. */
export function isProviderSyncing(sync: Record<string, SyncProgress>, provider: SyncProvider): boolean {
  return Object.values(sync).some((p) => p.provider === provider && isSyncActive(p))
}
