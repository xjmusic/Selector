import { beforeEach, describe, expect, it } from 'vitest'
import type { AppEvent } from '@shared/ipc'
import type { ConnectionState, SyncProvider } from '@shared/types'
import { Connections, type BeatportConnection } from './connections'
import { OAuthAccount, type Authorize, type OAuthSpec } from './oauth/account'
import { AuthFlowError } from './oauth/loopback'
import { SPOTIFY_SPEC } from './spotify'
import { MemorySecrets, fakeFetch, jsonResponse } from './testSupport'
import { YOUTUBE_SPEC } from './youtube'

const SECRET_VALUES = ['yt-client-secret', 'access-secret-1', 'refresh-secret-1']

class FakeBeatport implements BeatportConnection {
  connected = false
  connects = 0
  async state(): Promise<ConnectionState> {
    return { provider: 'beatport', configured: true, connected: this.connected, ...(this.connected ? { accountName: 'djnick' } : {}) }
  }
  async connect(): Promise<void> {
    this.connects++
    this.connected = true
  }
  async disconnect(): Promise<void> {
    this.connected = false
  }
}

let secrets: MemorySecrets
let events: AppEvent[]
let beatport: FakeBeatport
let connections: Connections
let authorize: Authorize
let accountNames: Record<SyncProvider, () => Promise<string | undefined>>
let changed: SyncProvider[]
let connectedHook: SyncProvider[]
let forget: (provider: SyncProvider) => Promise<void>

beforeEach(() => {
  secrets = new MemorySecrets()
  events = []
  beatport = new FakeBeatport()
  changed = []
  connectedHook = []
  forget = async () => undefined
  authorize = async () => ({ code: 'code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:43821/callback' })
  accountNames = { spotify: async () => 'Nick', youtube: async () => 'Nick’s Channel' }
  const { fetch } = fakeFetch(() => jsonResponse(200, { access_token: 'access-secret-1', refresh_token: 'refresh-secret-1', expires_in: 3600 }))
  const account = (spec: OAuthSpec): OAuthAccount =>
    new OAuthAccount(spec, { secrets, fetch, authorize: (request) => authorize(request), onGrantLost: () => connections.grantLost(spec.provider) })
  connections = new Connections({
    sync: {
      spotify: { account: account(SPOTIFY_SPEC), fetchAccountName: () => accountNames.spotify() },
      youtube: { account: account(YOUTUBE_SPEC), fetchAccountName: () => accountNames.youtube() },
    },
    beatport,
    broadcast: (event) => void events.push(event),
    onAccountChanged: (provider) => void changed.push(provider),
    forgetData: (provider) => forget(provider),
    onConnected: (provider) => void connectedHook.push(provider),
  })
})

describe('Connections', () => {
  it('starts with nothing configured except Beatport, and shows the redirect URIs to register', async () => {
    expect(await connections.get()).toEqual({
      spotify: { provider: 'spotify', configured: false, connected: false, redirectUri: 'http://127.0.0.1:43821/callback' },
      youtube: { provider: 'youtube', configured: false, connected: false, redirectUri: 'http://127.0.0.1:43822/callback' },
      beatport: { provider: 'beatport', configured: true, connected: false },
    })
  })

  it('configure stores the client, exposes only the client id and broadcasts', async () => {
    const state = await connections.configure('youtube', { clientId: 'yt-client', clientSecret: 'yt-client-secret' })
    expect(state.youtube).toEqual({
      provider: 'youtube',
      configured: true,
      connected: false,
      clientId: 'yt-client',
      redirectUri: 'http://127.0.0.1:43822/callback',
    })
    expect(events).toEqual([{ type: 'connections-changed', connections: state }])
    expect(changed).toEqual(['youtube'])
    await expect(connections.configure('spotify', { clientId: '' })).rejects.toThrow()
  })

  it('connect signs in, learns the account name and never leaks secrets into state or events', async () => {
    await connections.configure('youtube', { clientId: 'yt-client', clientSecret: 'yt-client-secret' })
    const state = await connections.connect('youtube')
    expect(state.youtube).toMatchObject({ connected: true, accountName: 'Nick’s Channel', clientId: 'yt-client' })
    expect(state.youtube.error).toBeUndefined()
    expect(connectedHook).toEqual(['youtube'])
    const published = JSON.stringify([state, events])
    for (const secret of SECRET_VALUES) expect(published).not.toContain(secret)
    // …while the secret store does hold them.
    expect([...secrets.values.values()].join('|')).toContain('refresh-secret-1')
  })

  it('stays connected when the account name cannot be fetched', async () => {
    await connections.configure('spotify', { clientId: 'sp-client' })
    accountNames.spotify = async () => {
      throw new Error('profile unavailable')
    }
    const state = await connections.connect('spotify')
    expect(state.spotify).toMatchObject({ connected: true })
    expect(state.spotify.accountName).toBeUndefined()
    expect(state.spotify.error).toBeUndefined()
  })

  it('reports a failed or refused sign-in in the state instead of rejecting', async () => {
    const unconfigured = await connections.connect('spotify')
    expect(unconfigured.spotify).toMatchObject({ connected: false, error: 'Enter your Spotify client ID first.' })

    await connections.configure('spotify', { clientId: 'sp-client' })
    authorize = async () => {
      throw new AuthFlowError('denied', 'Spotify sign-in was cancelled.')
    }
    const refused = await connections.connect('spotify')
    expect(refused.spotify).toMatchObject({ connected: false, error: 'Spotify sign-in was cancelled.' })
    expect(events.at(-1)).toEqual({ type: 'connections-changed', connections: refused })
    expect(connectedHook).toEqual([])

    // A later success clears the error.
    authorize = async () => ({ code: 'c', codeVerifier: 'v', redirectUri: 'http://127.0.0.1:43821/callback' })
    expect((await connections.connect('spotify')).spotify.error).toBeUndefined()
  })

  it('connecting again cancels the sign-in that was still waiting', async () => {
    await connections.configure('spotify', { clientId: 'sp-client' })
    const signals: AbortSignal[] = []
    authorize = (request) =>
      new Promise((resolve, reject) => {
        const signal = request.signal!
        signals.push(signal)
        if (signals.length === 2) resolve({ code: 'c', codeVerifier: 'v', redirectUri: 'http://127.0.0.1:43821/callback' })
        else signal.addEventListener('abort', () => reject(new AuthFlowError('cancelled', 'Spotify sign-in was cancelled.')))
      })
    const first = connections.connect('spotify')
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = connections.connect('spotify')
    const [, final] = await Promise.all([first, second])
    expect(signals[0]!.aborted).toBe(true)
    expect(signals[1]!.aborted).toBe(false)
    expect(final.spotify).toMatchObject({ connected: true })
    // The superseded attempt must not leave a "cancelled" error behind.
    expect((await connections.get()).spotify.error).toBeUndefined()
  })

  it('disconnect forgets the grant but keeps the client configuration', async () => {
    await connections.configure('spotify', { clientId: 'sp-client' })
    await connections.connect('spotify')
    const state = await connections.disconnect('spotify')
    expect(state.spotify).toEqual({
      provider: 'spotify',
      configured: true,
      connected: false,
      clientId: 'sp-client',
      redirectUri: 'http://127.0.0.1:43821/callback',
    })
    expect(secrets.values.has('spotify.tokens')).toBe(false)
  })

  it('delegates Beatport and broadcasts its state', async () => {
    const connected = await connections.connect('beatport')
    expect(beatport.connects).toBe(1)
    expect(connected.beatport).toEqual({ provider: 'beatport', configured: true, connected: true, accountName: 'djnick' })
    const disconnected = await connections.disconnect('beatport')
    expect(disconnected.beatport.connected).toBe(false)
    expect(events).toHaveLength(2)
  })

  it('publishes the loss of a grant found dead in the background', async () => {
    await connections.configure('spotify', { clientId: 'sp-client' })
    await connections.connect('spotify')
    await secrets.delete('spotify.tokens')
    events.length = 0
    connections.grantLost('spotify')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(events).toHaveLength(1)
    const event = events[0]!
    expect(event.type === 'connections-changed' && event.connections.spotify).toMatchObject({
      connected: false,
      error: 'Spotify sign-in has expired or was revoked. Connect Spotify again.',
    })
  })
})

describe('Connections with XJ Music\'s built-in YouTube client', () => {
  it('reports YouTube as ready to connect, with no client id or redirect URI to show', async () => {
    const { fetch } = fakeFetch(() => jsonResponse(200, { access_token: 'access-secret-1', refresh_token: 'refresh-secret-1', expires_in: 3600 }))
    const store = new MemorySecrets()
    const account = (spec: OAuthSpec, builtIn?: boolean): OAuthAccount =>
      new OAuthAccount(spec, {
        secrets: store,
        fetch,
        authorize: async () => ({ code: 'code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:43822/callback' }),
        ...(builtIn ? { builtInClient: { clientId: 'xj.apps.googleusercontent.com', clientSecret: 'yt-client-secret' } } : {}),
      })
    const withBuiltIn = new Connections({
      sync: {
        spotify: { account: account(SPOTIFY_SPEC), fetchAccountName: async () => undefined },
        youtube: { account: account(YOUTUBE_SPEC, true), fetchAccountName: async () => 'XJ' },
      },
      beatport: new FakeBeatport(),
      broadcast: () => undefined,
    })
    const before = await withBuiltIn.get()
    expect(before.youtube).toEqual({ provider: 'youtube', configured: true, connected: false, builtIn: true })
    expect(before.spotify.builtIn).toBeUndefined()
    const after = await withBuiltIn.connect('youtube')
    expect(after.youtube).toMatchObject({ connected: true, builtIn: true, accountName: 'XJ' })
    for (const secret of SECRET_VALUES) expect(JSON.stringify(after)).not.toContain(secret)
  })

  it('disconnect takes the data out first, and stays connected if that fails so it can be tried again', async () => {
    await connections.configure('youtube', { clientId: 'yt-client', clientSecret: 'yt-client-secret' })
    await connections.connect('youtube')
    forget = async () => {
      throw new Error('disk full')
    }
    await expect(connections.disconnect('youtube')).rejects.toThrow('disk full')
    expect((await connections.get()).youtube.connected).toBe(true)
    const forgotten: SyncProvider[] = []
    forget = async (provider) => void forgotten.push(provider)
    expect((await connections.disconnect('youtube')).youtube.connected).toBe(false)
    expect(forgotten).toEqual(['youtube'])
  })
})
