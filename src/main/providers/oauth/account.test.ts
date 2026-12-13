import { describe, expect, it } from 'vitest'
import { ProviderError } from '../http'
import { SPOTIFY_SPEC } from '../spotify'
import { MemorySecrets, fakeFetch, jsonResponse, type Route } from '../testSupport'
import { YOUTUBE_SPEC } from '../youtube'
import { OAuthAccount, type Authorize, type AuthorizeRequest, type OAuthSpec } from './account'

interface Harness {
  account: OAuthAccount
  secrets: MemorySecrets
  calls: ReturnType<typeof fakeFetch>['calls']
  clock: { now: number }
  authorizeRequests: AuthorizeRequest[]
  lost: { count: number }
}

function harness(spec: OAuthSpec, route: Route, authorize?: Authorize): Harness {
  const secrets = new MemorySecrets()
  const { fetch, calls } = fakeFetch(route)
  const clock = { now: 1_000_000 }
  const authorizeRequests: AuthorizeRequest[] = []
  const lost = { count: 0 }
  const account = new OAuthAccount(spec, {
    secrets,
    fetch,
    now: () => clock.now,
    onGrantLost: () => void lost.count++,
    authorize:
      authorize ??
      (async (request) => {
        authorizeRequests.push(request)
        return { code: 'auth-code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:43821/callback' }
      }),
  })
  return { account, secrets, calls, clock, authorizeRequests, lost }
}

const formOf = (body: string | undefined): Record<string, string> => Object.fromEntries(new URLSearchParams(body ?? ''))

const tokenAnswer = (extra: Record<string, unknown> = {}) =>
  jsonResponse(200, { access_token: 'access-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1', ...extra })

describe('OAuthAccount configuration', () => {
  it('reports the fixed redirect URI the user must register', () => {
    expect(harness(SPOTIFY_SPEC, () => tokenAnswer()).account.redirectUri).toBe('http://127.0.0.1:43821/callback')
    expect(harness(YOUTUBE_SPEC, () => tokenAnswer()).account.redirectUri).toBe('http://127.0.0.1:43822/callback')
  })

  it('stores a trimmed client id and rejects bad input', async () => {
    const { account } = harness(SPOTIFY_SPEC, () => tokenAnswer())
    expect(await account.config()).toBeUndefined()
    await account.configure({ clientId: '  abc123  ' })
    expect(await account.config()).toEqual({ clientId: 'abc123' })
    await expect(account.configure({ clientId: '' })).rejects.toThrow(/clientId/)
    await expect(account.configure({ clientId: 'a b' })).rejects.toThrow(/spaces/)
    await expect(account.configure('nope')).rejects.toThrow()
  })

  it('keeps the secret when the same client is saved without one, and drops the grant when the client changes', async () => {
    const { account, secrets } = harness(YOUTUBE_SPEC, () => tokenAnswer())
    await account.configure({ clientId: 'client-a', clientSecret: 'secret-a' })
    await account.connect()
    await account.setAccountName('My Channel')
    expect(await account.isConnected()).toBe(true)

    await account.configure({ clientId: 'client-a' })
    expect(await account.config()).toEqual({ clientId: 'client-a', clientSecret: 'secret-a' })
    expect(await account.isConnected()).toBe(true)

    await account.configure({ clientId: 'client-b' })
    expect(await account.config()).toEqual({ clientId: 'client-b' })
    expect(await account.isConnected()).toBe(false)
    expect(await account.accountName()).toBeUndefined()
    expect([...secrets.values.keys()]).toEqual(['youtube.clientId'])
  })
})

describe('OAuthAccount.connect', () => {
  it('refuses without a client id', async () => {
    const { account } = harness(SPOTIFY_SPEC, () => tokenAnswer())
    await expect(account.connect()).rejects.toMatchObject({ kind: 'not-connected' })
  })

  it('builds a PKCE authorize URL and exchanges the code without a secret (Spotify)', async () => {
    const h = harness(SPOTIFY_SPEC, () => tokenAnswer())
    await h.account.configure({ clientId: 'spotify-client' })
    await h.account.connect()

    const request = h.authorizeRequests[0]
    expect(request).toMatchObject({ providerLabel: 'Spotify', port: 43821, path: '/callback' })
    const url = new URL(request!.buildAuthorizeUrl('http://127.0.0.1:43821/callback', 'the-state', 'the-challenge'))
    expect(url.origin + url.pathname).toBe('https://accounts.spotify.com/authorize')
    expect(url.searchParams.get('scope')).toBe('playlist-read-private playlist-read-collaborative')
    expect(url.searchParams.get('code_challenge')).toBe('the-challenge')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('the-state')
    expect(url.searchParams.get('client_id')).toBe('spotify-client')

    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.url).toBe('https://accounts.spotify.com/api/token')
    expect(h.calls[0]!.init?.method).toBe('POST')
    expect(h.calls[0]!.init?.headers?.['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(formOf(h.calls[0]!.init?.body)).toEqual({
      grant_type: 'authorization_code',
      code: 'auth-code',
      redirect_uri: 'http://127.0.0.1:43821/callback',
      code_verifier: 'verifier',
      client_id: 'spotify-client',
    })
    expect(await h.account.isConnected()).toBe(true)
    expect(await h.account.accessToken()).toBe('access-1')
    expect(h.calls).toHaveLength(1)
  })

  it('asks Google for offline access with forced consent and sends the client secret', async () => {
    const h = harness(YOUTUBE_SPEC, () => tokenAnswer())
    await h.account.configure({ clientId: 'g-client', clientSecret: 'g-secret' })
    await h.account.connect()
    const url = new URL(h.authorizeRequests[0]!.buildAuthorizeUrl('http://127.0.0.1:43822/callback', 's', 'c'))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/youtube.readonly')
    expect(h.calls[0]!.url).toBe('https://oauth2.googleapis.com/token')
    expect(formOf(h.calls[0]!.init?.body)).toMatchObject({ client_id: 'g-client', client_secret: 'g-secret' })
  })

  it('fails clearly when no refresh token is issued', async () => {
    const h = harness(YOUTUBE_SPEC, () => jsonResponse(200, { access_token: 'a', expires_in: 3600 }))
    await h.account.configure({ clientId: 'g-client' })
    await expect(h.account.connect()).rejects.toThrow(/refresh token/)
    expect(await h.account.isConnected()).toBe(false)
  })

  it('maps token endpoint errors', async () => {
    const bad = harness(SPOTIFY_SPEC, () => jsonResponse(400, { error: 'invalid_client', error_description: 'Invalid client' }))
    await bad.account.configure({ clientId: 'x' })
    await expect(bad.account.connect()).rejects.toMatchObject({ kind: 'forbidden', message: expect.stringContaining('client ID') })

    const down = harness(SPOTIFY_SPEC, () => {
      throw new Error('getaddrinfo ENOTFOUND')
    })
    await down.account.configure({ clientId: 'x' })
    await expect(down.account.connect()).rejects.toMatchObject({ kind: 'network' })
  })

  it('propagates a cancelled sign-in without calling the token endpoint', async () => {
    const h = harness(SPOTIFY_SPEC, () => tokenAnswer(), async () => {
      throw new Error('cancelled')
    })
    await h.account.configure({ clientId: 'x' })
    await expect(h.account.connect()).rejects.toThrow('cancelled')
    expect(h.calls).toHaveLength(0)
  })
})

describe('OAuthAccount.accessToken', () => {
  async function connected(spec: OAuthSpec, route: Route): Promise<Harness> {
    let first = true
    const h = harness(spec, (url, init, index) => {
      if (first) {
        first = false
        return tokenAnswer()
      }
      return route(url, init, index)
    })
    await h.account.configure({ clientId: 'client', ...(spec.provider === 'youtube' ? { clientSecret: 'secret' } : {}) })
    await h.account.connect()
    return h
  }

  it('rejects when not connected', async () => {
    const { account } = harness(SPOTIFY_SPEC, () => tokenAnswer())
    await expect(account.accessToken()).rejects.toBeInstanceOf(ProviderError)
  })

  it('refreshes shortly before expiry and persists the rotated refresh token', async () => {
    const h = await connected(SPOTIFY_SPEC, () =>
      jsonResponse(200, { access_token: 'access-2', expires_in: 3600, refresh_token: 'refresh-2' }),
    )
    h.clock.now += 3600_000 - 30_000
    expect(await h.account.accessToken()).toBe('access-2')
    expect(formOf(h.calls[1]!.init?.body)).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'client' })
    expect(JSON.parse(h.secrets.values.get('spotify.tokens')!)).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' })

    // The next refresh must present the rotated token, not the original.
    expect(await h.account.accessToken(true)).toBe('access-2')
    expect(formOf(h.calls[2]!.init?.body).refresh_token).toBe('refresh-2')
  })

  it('keeps the old refresh token when none is returned (Google)', async () => {
    const h = await connected(YOUTUBE_SPEC, () => jsonResponse(200, { access_token: 'access-2', expires_in: 3600 }))
    expect(await h.account.accessToken(true)).toBe('access-2')
    expect(formOf(h.calls[1]!.init?.body)).toMatchObject({ client_secret: 'secret', refresh_token: 'refresh-1' })
    expect(JSON.parse(h.secrets.values.get('youtube.tokens')!)).toMatchObject({ refreshToken: 'refresh-1' })
  })

  it('shares one refresh between concurrent callers', async () => {
    const h = await connected(SPOTIFY_SPEC, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return jsonResponse(200, { access_token: 'access-2', expires_in: 3600, refresh_token: 'refresh-2' })
    })
    const tokens = await Promise.all([h.account.accessToken(true), h.account.accessToken(true), h.account.accessToken()])
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2'])
    expect(h.calls).toHaveLength(2)
  })

  it('drops a dead grant on invalid_grant and says to reconnect', async () => {
    const h = await connected(SPOTIFY_SPEC, () => jsonResponse(400, { error: 'invalid_grant', error_description: 'Refresh token revoked' }))
    await h.account.setAccountName('someone')
    await expect(h.account.accessToken(true)).rejects.toMatchObject({ kind: 'auth-expired', message: expect.stringContaining('Connect Spotify again') })
    expect(await h.account.isConnected()).toBe(false)
    expect(await h.account.accountName()).toBeUndefined()
    expect(await h.account.config()).toEqual({ clientId: 'client' })
    expect(h.lost.count).toBe(1)
  })

  it('keeps the grant when the refresh fails for a passing reason', async () => {
    const h = await connected(SPOTIFY_SPEC, () => jsonResponse(503, 'Service Unavailable'))
    await expect(h.account.accessToken(true)).rejects.toMatchObject({ kind: 'http', status: 503 })
    expect(await h.account.isConnected()).toBe(true)
    expect(h.lost.count).toBe(0)
  })

  it('does not resurrect a grant that was disconnected while refreshing', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const h = await connected(SPOTIFY_SPEC, async () => {
      await gate
      return jsonResponse(200, { access_token: 'access-2', expires_in: 3600, refresh_token: 'refresh-2' })
    })
    const pending = h.account.accessToken(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await h.account.disconnect()
    release()
    await expect(pending).rejects.toMatchObject({ kind: 'not-connected' })
    expect(await h.account.isConnected()).toBe(false)
  })
})

describe('OAuthAccount.disconnect', () => {
  it('forgets tokens and account, keeps the client, and revokes at Google', async () => {
    const h = harness(YOUTUBE_SPEC, (url) => (url.pathname === '/revoke' ? jsonResponse(200, {}) : tokenAnswer()))
    await h.account.configure({ clientId: 'g', clientSecret: 's' })
    await h.account.connect()
    await h.account.disconnect()
    expect(await h.account.isConnected()).toBe(false)
    expect(await h.account.config()).toEqual({ clientId: 'g', clientSecret: 's' })
    const revoke = h.calls.at(-1)!
    expect(revoke.url).toBe('https://oauth2.googleapis.com/revoke')
    expect(formOf(revoke.init?.body)).toEqual({ token: 'refresh-1' })
  })

  it('succeeds even when revocation fails', async () => {
    const h = harness(YOUTUBE_SPEC, (url) => {
      if (url.pathname === '/revoke') throw new Error('offline')
      return tokenAnswer()
    })
    await h.account.configure({ clientId: 'g' })
    await h.account.connect()
    await expect(h.account.disconnect()).resolves.toBeUndefined()
    expect(await h.account.isConnected()).toBe(false)
  })
})
