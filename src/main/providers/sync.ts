import type { AppEvent } from '@shared/ipc'
import type { LibrarySnapshot, Playlist, PlaylistId, RemotePlaylist, SyncProgress, SyncProvider } from '@shared/types'
import type { LibraryStore } from '../store/LibraryStore'
import { ValidationError } from '../validate'
import { ProviderError, messageOf } from './http'
import type { RemotePlaylistInfo, SyncSource } from './syncSource'

export interface PlaylistSyncDeps {
  library: LibraryStore
  sources: Record<SyncProvider, SyncSource>
  broadcast(event: AppEvent): void
  /** Receives one line per background failure; never given anything secret. */
  log?(message: string): void
  /** Clock for the rate-limit memory; injected by tests. */
  now?(): number
}

export interface SyncAllResult {
  synced: number
  failed: number
}

const PROVIDERS: readonly SyncProvider[] = ['spotify', 'youtube']

/**
 * README 6, 7a, 7b: mirrors chosen Spotify/YouTube playlists into the library.
 * The store does the matching and record creation; this class decides when to
 * fetch, keeps one sync per playlist in flight, and reports progress.
 */
export class PlaylistSync {
  /** One entry per playlist being synced; a second request joins the first instead of racing it. */
  private readonly inFlight = new Map<PlaylistId, Promise<void>>()
  /** Last listing per provider, so enabling a playlist the user just saw costs no extra request. */
  private readonly listings = new Map<SyncProvider, Map<string, RemotePlaylistInfo>>()
  private startupTimer: NodeJS.Timeout | undefined
  /** Counts `forgetData` per provider: a sync that began before it must not put anything back. */
  private readonly forgotten = new Map<SyncProvider, number>()
  /**
   * Providers that answered "rate-limited", and until when they asked to be left
   * alone. Kept in memory only: it stops the remaining playlists of a run, and
   * the runs that follow in this session, from sending more requests into a
   * blocked account. A restart tries once more and learns the limit again.
   */
  private readonly blocked = new Map<SyncProvider, { until: number; message: string }>()

  constructor(private readonly deps: PlaylistSyncDeps) {}

  private source(provider: SyncProvider): SyncSource {
    return this.deps.sources[provider]
  }

  private progress(progress: SyncProgress): void {
    this.deps.broadcast({ type: 'sync-progress', progress })
  }

  private async refreshListing(provider: SyncProvider): Promise<Map<string, RemotePlaylistInfo>> {
    const epoch = this.epoch(provider)
    const listing = new Map<string, RemotePlaylistInfo>()
    for (const playlist of await this.source(provider).listPlaylists()) listing.set(playlist.remoteId, playlist)
    if (epoch === this.epoch(provider)) this.listings.set(provider, listing)
    return listing
  }

  /** Forgets what was listed for an account that has been disconnected or replaced. */
  forgetListing(provider: SyncProvider): void {
    this.listings.delete(provider)
  }

  private epoch(provider: SyncProvider): number {
    return this.forgotten.get(provider) ?? 0
  }

  /**
   * Takes everything synced from this account out of the library. Library
   * writes run in order, so whatever a running sync wrote before this call is
   * removed with the rest, and the new epoch stops it from writing after.
   */
  async forgetData(provider: SyncProvider): Promise<void> {
    this.forgotten.set(provider, this.epoch(provider) + 1)
    this.forgetListing(provider)
    await this.deps.library.forgetProvider(provider)
  }

  async listRemote(provider: SyncProvider): Promise<RemotePlaylist[]> {
    const listing = await this.refreshListing(provider)
    return [...listing.values()].map((info) => {
      const local = this.deps.library.findRemotePlaylist(provider, info.remoteId)
      return {
        provider,
        ...info,
        ...(local ? { playlistId: local.id } : {}),
        syncEnabled: local?.syncEnabled ?? false,
      }
    })
  }

  /** Enabling creates the Selector playlist if needed and performs the initial sync; disabling keeps what was synced. */
  async setSync(provider: SyncProvider, remoteId: string, enabled: boolean): Promise<LibrarySnapshot> {
    const { library } = this.deps
    if (!enabled) {
      const existing = library.findRemotePlaylist(provider, remoteId)
      if (existing?.syncEnabled) await library.setPlaylistSync(existing.id, false)
      return library.snapshot()
    }
    const epoch = this.epoch(provider)
    const info = this.listings.get(provider)?.get(remoteId) ?? (await this.refreshListing(provider)).get(remoteId)
    if (!info) throw new ValidationError(`That playlist is not on the connected ${this.source(provider).label} account`)
    if (epoch !== this.epoch(provider)) throw new ValidationError(`${this.source(provider).label} was disconnected`)
    const playlist = await this.upsert(provider, info)
    await library.setPlaylistSync(playlist.id, true)
    await this.syncPlaylist(playlist.id)
    return library.snapshot()
  }

  private upsert(provider: SyncProvider, info: RemotePlaylistInfo): Promise<Playlist> {
    return this.deps.library.upsertRemotePlaylist({
      provider,
      remoteId: info.remoteId,
      name: info.name,
      ...(info.owner ? { owner: info.owner } : {}),
      ...(info.imageUrl ? { imageUrl: info.imageUrl } : {}),
      ...(info.url ? { url: info.url } : {}),
    })
  }

  /**
   * One playlist: rejects if its sync fails (the failure is also recorded on
   * the playlist). All playlists: resolves even if some fail, because each
   * failure is recorded on its playlist and broadcast.
   */
  async syncNow(playlistId?: PlaylistId): Promise<LibrarySnapshot> {
    if (playlistId === undefined) await this.syncAllEnabled({ skipDisconnected: false })
    else await this.syncPlaylist(playlistId)
    return this.deps.library.snapshot()
  }

  /** Syncs one playlist, or joins the sync of it that is already running. */
  syncPlaylist(playlistId: PlaylistId): Promise<void> {
    const running = this.inFlight.get(playlistId)
    if (running) return running
    const run = this.runSync(playlistId).finally(() => {
      if (this.inFlight.get(playlistId) === run) this.inFlight.delete(playlistId)
    })
    this.inFlight.set(playlistId, run)
    return run
  }

  private async runSync(playlistId: PlaylistId): Promise<void> {
    const { library } = this.deps
    const playlist = library.getPlaylist(playlistId)
    if (!playlist) throw new ValidationError(`Playlist not found: ${playlistId}`)
    if (playlist.provider === 'local' || !playlist.remoteId) throw new ValidationError('Local playlists cannot be synced')
    const provider = playlist.provider
    const epoch = this.epoch(provider)
    try {
      this.progress({ playlistId, provider, stage: 'fetching', message: playlist.name })
      const tracks = await this.source(provider).listTracks(playlist.remoteId)
      this.progress({ playlistId, provider, stage: 'merging', message: playlist.name })
      const merged = await library.mergePlaylistTracks(playlistId, tracks)
      await library.markPlaylistSynced(playlistId)
      this.progress({ playlistId, provider, stage: 'done', message: playlist.name, newRecords: merged.newRecords })
    } catch (error) {
      // Disconnected meanwhile: the playlist left with the account, so there is no failure to tell anyone about.
      if (epoch !== this.epoch(provider)) {
        this.progress({ playlistId, provider, stage: 'done', message: playlist.name })
        return
      }
      const message = messageOf(error)
      // The playlist may have been deleted while its tracks were being fetched; then there is nothing to mark.
      await library.markPlaylistSynced(playlistId, message).catch(() => undefined)
      this.progress({ playlistId, provider, stage: 'error', message })
      throw error
    }
  }

  /**
   * Syncs every sync-enabled playlist, one at a time (the providers
   * rate-limit per account, and the user is not waiting on any single one).
   */
  async syncAllEnabled(options: { skipDisconnected: boolean }): Promise<SyncAllResult> {
    const result: SyncAllResult = { synced: 0, failed: 0 }
    for (const provider of PROVIDERS) {
      const enabled = this.deps.library.snapshot().playlists.filter((p) => p.provider === provider && p.syncEnabled)
      if (enabled.length === 0) continue
      if (options.skipDisconnected && !(await this.source(provider).isConnected().catch(() => false))) continue

      const epoch = this.epoch(provider)
      const now = (this.deps.now ?? Date.now)()
      const block = this.blocked.get(provider)
      if (block && block.until <= now) this.blocked.delete(provider)
      // Once the provider has said "rate-limited", every further request only digs the hole deeper (Spotify asks
      // outright that clients stop). The playlists not reached are marked with the provider's answer, not fetched.
      let limited = block && block.until > now ? block.message : undefined

      // Pick up renames and new artwork. If the listing itself fails, the per-playlist fetch below reports why.
      const listing =
        limited === undefined
          ? await this.refreshListing(provider).catch((error: unknown) => {
              limited = this.noteRateLimit(provider, error)
              return undefined
            })
          : undefined
      for (const playlist of enabled) {
        if (epoch !== this.epoch(provider)) break
        if (limited !== undefined) {
          result.failed++
          await this.deps.library.markPlaylistSynced(playlist.id, limited).catch(() => undefined)
          this.progress({ playlistId: playlist.id, provider, stage: 'error', message: limited })
          continue
        }
        const info = playlist.remoteId ? listing?.get(playlist.remoteId) : undefined
        try {
          if (info && differs(playlist, info)) await this.upsert(provider, info)
          if (epoch !== this.epoch(provider)) break
          await this.syncPlaylist(playlist.id)
          result.synced++
        } catch (error) {
          result.failed++
          this.deps.log?.(`sync of ${provider} playlist "${playlist.name}" failed: ${messageOf(error)}`)
          limited = this.noteRateLimit(provider, error)
        }
      }
    }
    return result
  }

  /** If `error` is the provider saying "rate-limited", remembers for how long and returns its message. */
  private noteRateLimit(provider: SyncProvider, error: unknown): string | undefined {
    if (!(error instanceof ProviderError) || error.kind !== 'rate-limited') return undefined
    // Without a Retry-After only the rest of this run is skipped; the next run may ask again.
    if (error.retryAfterMs !== undefined) {
      this.blocked.set(provider, { until: (this.deps.now ?? Date.now)() + error.retryAfterMs, message: error.message })
    }
    return error.message
  }

  /**
   * Catches up with the remote playlists shortly after launch, without
   * delaying the window. Failures are logged and broadcast, never thrown.
   */
  scheduleStartupSync(delayMs: number): void {
    if (this.startupTimer) clearTimeout(this.startupTimer)
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined
      this.syncAllEnabled({ skipDisconnected: true }).catch((error: unknown) => {
        this.deps.log?.(`startup sync failed: ${messageOf(error)}`)
      })
    }, delayMs)
    // A pending catch-up must never keep the app alive after its windows are closed.
    this.startupTimer.unref()
  }

  cancelStartupSync(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer)
    this.startupTimer = undefined
  }
}

const differs = (playlist: Playlist, info: RemotePlaylistInfo): boolean =>
  playlist.name !== info.name ||
  (playlist.owner ?? '') !== (info.owner ?? '') ||
  (playlist.imageUrl ?? '') !== (info.imageUrl ?? '') ||
  (playlist.url ?? '') !== (info.url ?? '')
