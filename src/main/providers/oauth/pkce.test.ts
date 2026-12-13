import { describe, expect, it } from 'vitest'
import {
  buildAuthorizeUrl,
  challengeOf,
  createPkcePair,
  createState,
  describeDenial,
  loopbackRedirectUri,
  parseCallback,
  renderResultPage,
} from './pkce'

describe('PKCE', () => {
  it('derives the S256 challenge of RFC 7636 appendix B', () => {
    expect(challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('creates a verifier of legal length and alphabet with a matching challenge', () => {
    const pair = createPkcePair()
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/)
    expect(pair.challenge).toBe(challengeOf(pair.verifier))
    expect(pair.method).toBe('S256')
    expect(createPkcePair().verifier).not.toBe(pair.verifier)
  })

  it('uses the injected random source', () => {
    const zeros = (size: number): Uint8Array => new Uint8Array(size)
    expect(createPkcePair(zeros).verifier).toBe('A'.repeat(86))
    expect(createState(zeros)).toBe('A'.repeat(32))
  })
})

describe('buildAuthorizeUrl', () => {
  it('encodes every parameter, including provider extras', () => {
    const url = new URL(
      buildAuthorizeUrl({
        authorizeEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        clientId: 'abc.apps.googleusercontent.com',
        redirectUri: loopbackRedirectUri(43822, '/callback'),
        scopes: ['https://www.googleapis.com/auth/youtube.readonly', 'openid'],
        state: 'st&te',
        challenge: 'chal',
        extra: { access_type: 'offline', prompt: 'consent' },
      }),
    )
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'abc.apps.googleusercontent.com',
      response_type: 'code',
      redirect_uri: 'http://127.0.0.1:43822/callback',
      scope: 'https://www.googleapis.com/auth/youtube.readonly openid',
      state: 'st&te',
      code_challenge_method: 'S256',
      code_challenge: 'chal',
      access_type: 'offline',
      prompt: 'consent',
    })
  })

  it('never uses the name localhost', () => {
    expect(loopbackRedirectUri(43821, '/callback')).toBe('http://127.0.0.1:43821/callback')
  })
})

describe('parseCallback', () => {
  const parse = (url: string | undefined, method = 'GET') => parseCallback(method, url, '/callback', 'expected')

  it('accepts the code when the state matches', () => {
    expect(parse('/callback?code=abc%2F123&state=expected')).toEqual({ kind: 'code', code: 'abc/123' })
  })

  it('ignores other paths, other methods and malformed requests', () => {
    expect(parse('/favicon.ico')).toEqual({ kind: 'ignore' })
    expect(parse('/callback/extra?code=a&state=expected')).toEqual({ kind: 'ignore' })
    expect(parse('/callback?code=a&state=expected', 'POST')).toEqual({ kind: 'ignore' })
    expect(parse(undefined)).toEqual({ kind: 'ignore' })
  })

  it('rejects a missing or wrong state without treating it as the answer', () => {
    expect(parse('/callback?code=abc').kind).toBe('rejected')
    expect(parse('/callback?code=abc&state=other').kind).toBe('rejected')
    expect(parse('/callback?error=access_denied&state=other').kind).toBe('rejected')
  })

  it('rejects a matching state without a code', () => {
    expect(parse('/callback?state=expected').kind).toBe('rejected')
  })

  it('reports a provider error for our own request', () => {
    expect(parse('/callback?error=access_denied&state=expected')).toEqual({ kind: 'denied', error: 'access_denied' })
    expect(parse('/callback?error=invalid_scope&error_description=Bad+scope&state=expected')).toEqual({
      kind: 'denied',
      error: 'invalid_scope',
      description: 'Bad scope',
    })
  })
})

describe('result page', () => {
  it('words a refusal as a cancellation and other errors with their description', () => {
    expect(describeDenial('Spotify', 'access_denied')).toBe('Spotify sign-in was cancelled.')
    expect(describeDenial('Spotify', 'server_error', 'Try later')).toBe('Spotify sign-in failed: Try later')
    expect(describeDenial('Spotify', 'server_error')).toBe('Spotify sign-in failed: server_error')
  })

  it('escapes provider-supplied text', () => {
    const html = renderResultPage({ ok: false, providerLabel: 'YouTube', message: '<script>alert(1)</script>' })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&#60;script&#62;')
    expect(html).toContain('YouTube was not connected')
  })

  it('tells the user to return to the app on success', () => {
    const html = renderResultPage({ ok: true, providerLabel: 'Spotify' })
    expect(html).toContain('Spotify connected')
    expect(html).toContain('return to XJ Selector')
  })
})
