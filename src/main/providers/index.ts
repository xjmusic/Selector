import { net, shell } from 'electron'
import type { SyncProvider } from '@shared/types'
import { forgetsOnDisconnect } from '@shared/disconnect'
import type { MainContext } from '../context'
import { SYNC_PROVIDERS } from '../store/sanitise'
import { asBoolean, asId, asOneOf, asString } from '../validate'
import { Beatport } from './beatport'
import { Connections } from './connections'
import type { FetchLike } from './http'
import { OAuthAccount, type Authorize, type OAuthSpec } from './oauth/account'
import { builtInClient } from './oauth/builtIn'
import { runLoopbackAuthorization } from './oauth/loopback'
import { SPOTIFY_SPEC, SpotifyClient } from './spotify'
import { PlaylistSync } from './sync'
import { YOUTUBE_SPEC, YoutubeClient } from './youtube'

const CONNECTION_PROVIDERS = [...SYNC_PROVIDERS, 'beatport'] as const

/** Long enough for the window to appear and settle before the network is touched. */
const STARTUP_SYNC_DELAY_MS = 5000

/** What index.ts needs of the providers once they run: control over the windows they own. */
export interface ProviderWindows {
  /** Closes every window a provider opened (the Beatport shop and its payment popups). */
  closeWindows(): void
  /** Resolves once file work the providers have in hand (placing a finished download) is done. */
  settled(): Promise<void>
}

/** Callers pass error messages only, never error objects: those can carry request details. */
const log = (message: string): void => console.warn(`[providers] ${message}`)

/**
 * Registers the `connections`, `playlists` and `acquire` namespaces
 * (README 4–7). Called once from index.ts after the stores are open and the
 * `app`/`library`/`settings` handlers are registered, before the window exists.
 */
export function registerProviders(ctx: MainContext): ProviderWindows {
  // Chromium's network stack: honours the system proxy and certificate store, unlike Node's fetch.
  const fetch: FetchLike = (url, init) => net.fetch(url, init)
  const authorize: Authorize = (request) =>
    runLoopbackAuthorization({ ...request, openBrowser: (url) => shell.openExternal(url) })

  // `connections` is created after the accounts it reports on; the hook only fires long after start-up.
  let connections: Connections | undefined
  const accountFor = (spec: OAuthSpec): OAuthAccount => {
    const builtIn = builtInClient(spec.provider, import.meta.env.MAIN_VITE_YOUTUBE_CLIENT_SECRET)
    return new OAuthAccount(spec, {
      secrets: ctx.secrets,
      fetch,
      authorize,
      onGrantLost: () => connections?.grantLost(spec.provider),
      ...(builtIn ? { builtInClient: builtIn } : {}),
    })
  }

  const spotifyAccount = accountFor(SPOTIFY_SPEC)
  const youtubeAccount = accountFor(YOUTUBE_SPEC)
  const spotify = new SpotifyClient({
    fetch,
    accessToken: (force) => spotifyAccount.accessToken(force),
    isConnected: () => spotifyAccount.isConnected(),
  })
  const youtube = new YoutubeClient({
    fetch,
    accessToken: (force) => youtubeAccount.accessToken(force),
    isConnected: () => youtubeAccount.isConnected(),
  })

  const sync = new PlaylistSync({
    library: ctx.library,
    sources: { spotify, youtube },
    broadcast: ctx.broadcast,
    log,
  })

  const beatport = new Beatport({
    library: ctx.library,
    secrets: ctx.secrets,
    userDataDir: ctx.userDataDir,
    emitAcquire: (status) => ctx.broadcast({ type: 'acquire-status', status }),
    notice: (message) => ctx.broadcast({ type: 'acquire-notice', message }),
    onStateChanged: () => void connections?.publish().catch(() => undefined),
  })

  connections = new Connections({
    sync: {
      spotify: { account: spotifyAccount, fetchAccountName: () => spotify.fetchAccountName() },
      youtube: { account: youtubeAccount, fetchAccountName: () => youtube.fetchAccountName() },
    },
    beatport,
    broadcast: ctx.broadcast,
    onAccountChanged: (provider) => sync.forgetListing(provider),
    forgetData: (provider) => (forgetsOnDisconnect(provider) ? sync.forgetData(provider) : Promise.resolve()),
    // Playlists chosen under an earlier sign-in catch up as soon as the account is back.
    onConnected: () => {
      sync.syncAllEnabled({ skipDisconnected: true }).catch((error: unknown) => {
        log(`sync after connecting failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    },
  })
  const registry = connections

  const syncProvider = (value: unknown): SyncProvider => asOneOf(value, 'provider', SYNC_PROVIDERS)

  ctx.handle('connections', {
    get: () => registry.get(),
    configure: (provider, config) => registry.configure(syncProvider(provider), config),
    connect: (provider) => registry.connect(asOneOf(provider, 'provider', CONNECTION_PROVIDERS)),
    disconnect: (provider) => registry.disconnect(asOneOf(provider, 'provider', CONNECTION_PROVIDERS)),
  })

  ctx.handle('playlists', {
    listRemote: (provider) => sync.listRemote(syncProvider(provider)),
    setSync: (provider, remoteId, enabled) =>
      sync.setSync(syncProvider(provider), asString(remoteId, 'remoteId', { max: 500 }), asBoolean(enabled, 'enabled')),
    syncNow: (playlistId) => sync.syncNow(playlistId === undefined || playlistId === null ? undefined : asId(playlistId, 'playlistId')),
  })

  ctx.handle('acquire', {
    findOnBeatport: (recordId) => beatport.findOnBeatport(asId(recordId, 'recordId')),
    cancel: (recordId) => beatport.cancel(asId(recordId, 'recordId')),
  })

  sync.scheduleStartupSync(STARTUP_SYNC_DELAY_MS)
  return { closeWindows: () => beatport.closeWindows(), settled: () => beatport.settled() }
}
