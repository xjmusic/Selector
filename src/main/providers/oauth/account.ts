import type { ProviderConfig, SyncProvider } from '@shared/types'
import { ValidationError, asObject, asOptionalString, asString } from '../../validate'
import { ProviderError, errorDetailOf, messageOf, readJson, type FetchLike } from '../http'
import { AuthFlowError, type LoopbackRequest, type LoopbackResult } from './loopback'
import { buildAuthorizeUrl, loopbackRedirectUri } from './pkce'

/** The slice of SecretStore an account needs; tests pass an in-memory map. */
export interface SecretsLike {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  getJson<T>(key: string): Promise<T | undefined>
  setJson(key: string, value: unknown): Promise<void>
}

export interface OAuthSpec {
  provider: SyncProvider
  /** Name used in messages, e.g. "Spotify". */
  label: string
  authorizeEndpoint: string
  tokenEndpoint: string
  scopes: readonly string[]
  extraAuthParams?: Readonly<Record<string, string>>
  /** Best-effort revocation on disconnect (Google only; Spotify has no revoke endpoint). */
  revokeEndpoint?: string
  port: number
  path: string
}

export type AuthorizeRequest = Omit<LoopbackRequest, 'openBrowser'>
/** In the app: `runLoopbackAuthorization` with `shell.openExternal`. */
export type Authorize = (request: AuthorizeRequest) => Promise<LoopbackResult>

interface StoredTokens {
  accessToken: string
  refreshToken: string
  /** Epoch ms after which the access token must not be used. */
  expiresAt: number
}

export interface OAuthAccountDeps {
  secrets: SecretsLike
  fetch: FetchLike
  authorize: Authorize
  now?: () => number
  /** The provider rejected the stored grant and it has been dropped; the UI should stop showing "connected". */
  onGrantLost?(): void
  /** XJ Music's own client (see builtIn.ts), used when the user has not configured one of their own. */
  builtInClient?: ProviderConfig
}

/** Refresh this long before the stated expiry, so a token never dies mid-request. */
const EXPIRY_MARGIN_MS = 60_000

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

function parseTokens(raw: unknown): StoredTokens | undefined {
  if (!isObject(raw)) return undefined
  const { accessToken, refreshToken, expiresAt } = raw
  if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || refreshToken === '') return undefined
  return { accessToken, refreshToken, expiresAt: typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : 0 }
}

/**
 * One user's OAuth client + grant for Spotify or YouTube. Everything secret
 * (client secret, tokens) lives only in the injected secret store; nothing
 * here logs or returns a token except `accessToken()` to the API client.
 */
export class OAuthAccount {
  private readonly now: () => number
  private refreshing: Promise<string> | null = null
  /** Bumped whenever the grant is replaced or dropped, so a refresh that was in flight cannot resurrect it. */
  private generation = 0

  constructor(
    readonly spec: OAuthSpec,
    private readonly deps: OAuthAccountDeps,
  ) {
    this.now = deps.now ?? Date.now
  }

  get provider(): SyncProvider {
    return this.spec.provider
  }

  /** What the user registers in their developer app. */
  get redirectUri(): string {
    return loopbackRedirectUri(this.spec.port, this.spec.path)
  }

  private key(name: 'clientId' | 'clientSecret' | 'tokens' | 'account'): string {
    return `${this.spec.provider}.${name}`
  }

  /** The user's own client if they set one up (it keeps working), else XJ Music's built-in one, if this build has it. */
  async config(): Promise<ProviderConfig | undefined> {
    return (await this.ownConfig()) ?? this.deps.builtInClient
  }

  /** True when sign-in uses XJ Music's client, so there is nothing for the user to set up. */
  async usesBuiltInClient(): Promise<boolean> {
    return this.deps.builtInClient !== undefined && (await this.ownConfig()) === undefined
  }

  private async ownConfig(): Promise<ProviderConfig | undefined> {
    const clientId = await this.deps.secrets.get(this.key('clientId'))
    if (!clientId) return undefined
    const clientSecret = await this.deps.secrets.get(this.key('clientSecret'))
    return { clientId, ...(clientSecret ? { clientSecret } : {}) }
  }

  /**
   * Stores the user's OAuth client. A different client id invalidates the
   * grant (tokens are bound to the client that obtained them). Omitting the
   * secret while keeping the client id keeps the stored secret, because the
   * renderer is never given the secret back to resubmit.
   */
  async configure(input: unknown): Promise<void> {
    const raw = asObject(input, 'config')
    const clientId = asString(raw.clientId, 'config.clientId', { max: 300 }).trim()
    if (/\s/.test(clientId)) throw new ValidationError('config.clientId must not contain spaces')
    const clientSecret = asOptionalString(raw.clientSecret, 'config.clientSecret', { max: 300 })?.trim()
    const previous = await this.config()
    const sameClient = previous?.clientId === clientId

    await this.deps.secrets.set(this.key('clientId'), clientId)
    if (clientSecret) await this.deps.secrets.set(this.key('clientSecret'), clientSecret)
    else if (!sameClient) await this.deps.secrets.delete(this.key('clientSecret'))
    if (!sameClient) await this.forget()
  }

  private async tokens(): Promise<StoredTokens | undefined> {
    return parseTokens(await this.deps.secrets.getJson<unknown>(this.key('tokens')))
  }

  async isConnected(): Promise<boolean> {
    return (await this.tokens()) !== undefined
  }

  accountName(): Promise<string | undefined> {
    return this.deps.secrets.get(this.key('account'))
  }

  async setAccountName(name: string | undefined): Promise<void> {
    if (name) await this.deps.secrets.set(this.key('account'), name.slice(0, 300))
    else await this.deps.secrets.delete(this.key('account'))
  }

  /** Runs the interactive sign-in and stores the resulting grant. */
  async connect(signal?: AbortSignal): Promise<void> {
    const { spec } = this
    const config = await this.config()
    if (!config) throw new ProviderError('not-connected', `Enter your ${spec.label} client ID first.`)
    const granted = await this.deps.authorize({
      providerLabel: spec.label,
      port: spec.port,
      path: spec.path,
      ...(signal ? { signal } : {}),
      buildAuthorizeUrl: (redirectUri, state, challenge) =>
        buildAuthorizeUrl({
          authorizeEndpoint: spec.authorizeEndpoint,
          clientId: config.clientId,
          redirectUri,
          scopes: spec.scopes,
          state,
          challenge,
          ...(spec.extraAuthParams ? { extra: spec.extraAuthParams } : {}),
        }),
    })
    if (signal?.aborted) throw new AuthFlowError('cancelled', `${spec.label} sign-in was cancelled.`)
    const body = await this.tokenRequest(config, {
      grant_type: 'authorization_code',
      code: granted.code,
      redirect_uri: granted.redirectUri,
      code_verifier: granted.codeVerifier,
    })
    const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : ''
    if (typeof body.access_token !== 'string' || refreshToken === '') {
      throw new ProviderError('http', `${spec.label} did not issue a refresh token. Remove XJ Selector's access in your ${spec.label} account and connect again.`)
    }
    this.generation++
    await this.store({ accessToken: body.access_token, refreshToken, expiresAt: this.expiryOf(body) })
  }

  /**
   * A usable access token, refreshing it when it is about to expire or when
   * the API has just rejected it (`forceRefresh`). Concurrent callers share
   * one refresh: providers rotate refresh tokens, and two parallel refreshes
   * would make the second one fail with invalid_grant.
   */
  async accessToken(forceRefresh = false): Promise<string> {
    if (this.refreshing) return this.refreshing
    const tokens = await this.tokens()
    if (!tokens) throw new ProviderError('not-connected', `${this.spec.label} is not connected.`)
    // Re-checked after the await above: another caller may have started the refresh meanwhile.
    if (this.refreshing) return this.refreshing
    if (!forceRefresh && tokens.expiresAt - EXPIRY_MARGIN_MS > this.now()) return tokens.accessToken
    this.refreshing = this.refresh(tokens).finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private async refresh(tokens: StoredTokens): Promise<string> {
    const { spec } = this
    const generation = this.generation
    const config = await this.config()
    if (!config) throw new ProviderError('not-connected', `${spec.label} is not connected.`)
    let body: Record<string, unknown>
    try {
      body = await this.tokenRequest(config, { grant_type: 'refresh_token', refresh_token: tokens.refreshToken })
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'auth-expired' && generation === this.generation) {
        // The grant is dead (revoked, expired or already rotated away); keeping it would fail every sync forever.
        await this.forget()
        this.deps.onGrantLost?.()
      }
      throw error
    }
    if (typeof body.access_token !== 'string') {
      throw new ProviderError('http', `${spec.label} answered the token refresh without an access token.`)
    }
    if (generation !== this.generation) throw new ProviderError('not-connected', `${spec.label} is not connected.`)
    // Rotation: when a new refresh token is issued the old one stops working, so persist before using the access token.
    const refreshToken = typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : tokens.refreshToken
    await this.store({ accessToken: body.access_token, refreshToken, expiresAt: this.expiryOf(body) })
    return body.access_token
  }

  private expiryOf(body: Record<string, unknown>): number {
    const seconds = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) ? body.expires_in : 3600
    return this.now() + seconds * 1000
  }

  private store(tokens: StoredTokens): Promise<void> {
    return this.deps.secrets.setJson(this.key('tokens'), tokens)
  }

  private async tokenRequest(config: ProviderConfig, params: Record<string, string>): Promise<Record<string, unknown>> {
    const { spec } = this
    const form = new URLSearchParams({ ...params, client_id: config.clientId })
    if (config.clientSecret) form.set('client_secret', config.clientSecret)
    let response
    try {
      response = await this.deps.fetch(spec.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
      })
    } catch (error) {
      throw new ProviderError('network', `Could not reach ${spec.label}: ${messageOf(error)}`)
    }
    const body = await readJson(response)
    if (response.ok && isObject(body)) return body
    const code = isObject(body) && typeof body.error === 'string' ? body.error : undefined
    const detail = errorDetailOf(body)
    if (code === 'invalid_grant') {
      throw new ProviderError(
        'auth-expired',
        `${spec.label} sign-in has expired or was revoked. Connect ${spec.label} again.`,
        response.status,
      )
    }
    if (code === 'invalid_client' || code === 'unauthorized_client') {
      throw new ProviderError(
        'forbidden',
        `${spec.label} rejected the client ID${config.clientSecret ? ' or client secret' : ''}${detail ? ` (${detail})` : ''}. Check it in the connection settings.`,
        response.status,
      )
    }
    throw new ProviderError(
      'http',
      `${spec.label} sign-in failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
      response.status,
    )
  }

  /** Drops the grant and the cached account name, keeping the client configuration. */
  private async forget(): Promise<void> {
    this.generation++
    await this.deps.secrets.delete(this.key('tokens'))
    await this.deps.secrets.delete(this.key('account'))
  }

  async disconnect(): Promise<void> {
    const tokens = await this.tokens()
    await this.forget()
    if (tokens && this.spec.revokeEndpoint) {
      // Best effort: the local grant is already gone, and the user can always revoke from their account page.
      await this.deps
        .fetch(this.spec.revokeEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokens.refreshToken }).toString(),
        })
        .catch(() => undefined)
    }
  }
}
