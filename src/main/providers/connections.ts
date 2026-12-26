import type { AppEvent } from '@shared/ipc'
import type { ConnectionProvider, ConnectionState, ConnectionsState, SyncProvider } from '@shared/types'
import { messageOf } from './http'
import type { OAuthAccount } from './oauth/account'

/** What Connections needs from the Beatport window; tests substitute a fake. */
export interface BeatportConnection {
  state(): Promise<ConnectionState>
  connect(): Promise<void>
  disconnect(): Promise<void>
}

export interface SyncConnection {
  account: OAuthAccount
  /** Asks the provider who is signed in; shown next to "connected". */
  fetchAccountName(): Promise<string | undefined>
}

export interface ConnectionsDeps {
  sync: Record<SyncProvider, SyncConnection>
  beatport: BeatportConnection
  broadcast(event: AppEvent): void
  /** Lets the sync module drop what it cached for an account that changed. */
  onAccountChanged?(provider: SyncProvider): void
  /** Takes what was read from the account out of the library, before the account is disconnected. */
  forgetData?(provider: SyncProvider): Promise<void>
  /** Called after a sync provider has been connected, e.g. to start syncing. */
  onConnected?(provider: SyncProvider): void
}

/**
 * README 4 and 5: the three external accounts behind one state object.
 * Sign-in failures are reported in `ConnectionState.error` rather than as
 * rejections, so the panel that shows the state also shows why it is what it
 * is; only invalid arguments reject. Nothing secret ever enters the state.
 */
export class Connections {
  private readonly errors = new Map<SyncProvider, string>()
  /** The sign-in currently waiting on the browser, per provider; connecting again restarts it. */
  private readonly attempts = new Map<SyncProvider, AbortController>()

  constructor(private readonly deps: ConnectionsDeps) {}

  private async syncState(provider: SyncProvider): Promise<ConnectionState> {
    const { account } = this.deps.sync[provider]
    const config = await account.config()
    const builtIn = await account.usesBuiltInClient()
    const connected = config !== undefined && (await account.isConnected())
    const accountName = connected ? await account.accountName() : undefined
    const error = this.errors.get(provider)
    return {
      provider,
      configured: config !== undefined,
      connected,
      ...(accountName ? { accountName } : {}),
      // XJ Music's client is not the user's to see or change: no client id, no redirect URI to register.
      ...(builtIn ? { builtIn: true } : { ...(config ? { clientId: config.clientId } : {}), redirectUri: account.redirectUri }),
      ...(error && !connected ? { error } : {}),
    }
  }

  async get(): Promise<ConnectionsState> {
    const [spotify, youtube, beatport] = await Promise.all([
      this.syncState('spotify'),
      this.syncState('youtube'),
      this.deps.beatport.state(),
    ])
    return { spotify, youtube, beatport }
  }

  /** Reads the state and pushes it to the renderer. */
  async publish(): Promise<ConnectionsState> {
    const connections = await this.get()
    this.deps.broadcast({ type: 'connections-changed', connections })
    return connections
  }

  /** A background token refresh found the grant dead (revoked, or unused for too long). */
  grantLost(provider: SyncProvider): void {
    const { label } = this.deps.sync[provider].account.spec
    this.errors.set(provider, `${label} sign-in has expired or was revoked. Connect ${label} again.`)
    this.deps.onAccountChanged?.(provider)
    void this.publish().catch(() => undefined)
  }

  async configure(provider: SyncProvider, config: unknown): Promise<ConnectionsState> {
    this.attempts.get(provider)?.abort()
    await this.deps.sync[provider].account.configure(config)
    this.errors.delete(provider)
    this.deps.onAccountChanged?.(provider)
    return this.publish()
  }

  async connect(provider: ConnectionProvider): Promise<ConnectionsState> {
    if (provider === 'beatport') {
      await this.deps.beatport.connect()
      return this.publish()
    }
    const { account, fetchAccountName } = this.deps.sync[provider]
    // The user pressing Connect again means the earlier browser tab is gone or forgotten.
    this.attempts.get(provider)?.abort()
    const attempt = new AbortController()
    this.attempts.set(provider, attempt)
    this.errors.delete(provider)
    let connected = false
    try {
      await account.connect(attempt.signal)
      connected = true
      // Connected even if this fails: the name is decoration, the grant is what matters.
      await account.setAccountName(await fetchAccountName().catch(() => undefined))
    } catch (error) {
      // A superseded attempt must not overwrite the outcome of the one that replaced it.
      if (this.attempts.get(provider) === attempt && !connected) this.errors.set(provider, messageOf(error))
    } finally {
      if (this.attempts.get(provider) === attempt) this.attempts.delete(provider)
    }
    if (connected) {
      this.deps.onAccountChanged?.(provider)
      this.deps.onConnected?.(provider)
    }
    return this.publish()
  }

  async disconnect(provider: ConnectionProvider): Promise<ConnectionsState> {
    if (provider === 'beatport') {
      await this.deps.beatport.disconnect()
      return this.publish()
    }
    this.attempts.get(provider)?.abort()
    // First, while still connected: if the library cannot be written, Disconnect is still there to press again.
    await this.deps.forgetData?.(provider)
    await this.deps.sync[provider].account.disconnect()
    this.errors.delete(provider)
    this.deps.onAccountChanged?.(provider)
    return this.publish()
  }
}
