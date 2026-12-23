import { describe, expect, it } from 'vitest'
import { MemorySecrets, fakeFetch, jsonResponse } from '../testSupport'
import { YOUTUBE_SPEC } from '../youtube'
import { OAuthAccount } from './account'
import { XJ_YOUTUBE_CLIENT_ID, builtInClient } from './builtIn'

describe('builtInClient', () => {
  it('is XJ Music\'s YouTube client when the build carries its secret', () => {
    expect(builtInClient('youtube', ' s3cret \n')).toEqual({ clientId: XJ_YOUTUBE_CLIENT_ID, clientSecret: 's3cret' })
    expect(XJ_YOUTUBE_CLIENT_ID).toMatch(/\.apps\.googleusercontent\.com$/)
  })

  it('is absent without the secret, so the YouTube card stays hidden in such a build', () => {
    expect(builtInClient('youtube', undefined)).toBeUndefined()
    expect(builtInClient('youtube', '  ')).toBeUndefined()
  })

  it('never exists for Spotify', () => {
    expect(builtInClient('spotify', 's3cret')).toBeUndefined()
  })
})

describe('OAuthAccount with a built-in client', () => {
  const make = () => {
    const secrets = new MemorySecrets()
    const { fetch, calls } = fakeFetch(() => jsonResponse(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }))
    const urls: string[] = []
    const account = new OAuthAccount(YOUTUBE_SPEC, {
      secrets,
      fetch,
      builtInClient: { clientId: XJ_YOUTUBE_CLIENT_ID, clientSecret: 'xj-secret' },
      authorize: async (request) => {
        urls.push(request.buildAuthorizeUrl('http://127.0.0.1:43822/callback', 'state', 'challenge'))
        return { code: 'code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:43822/callback' }
      },
    })
    return { account, calls, urls }
  }

  it('signs in with XJ Music\'s client when the user has none of their own', async () => {
    const { account, calls, urls } = make()
    expect(await account.usesBuiltInClient()).toBe(true)
    await account.connect()
    expect(new URL(urls[0] ?? '').searchParams.get('client_id')).toBe(XJ_YOUTUBE_CLIENT_ID)
    const form = new URLSearchParams(calls[0]?.init?.body as string)
    expect(form.get('client_id')).toBe(XJ_YOUTUBE_CLIENT_ID)
    expect(form.get('client_secret')).toBe('xj-secret')
    expect(await account.isConnected()).toBe(true)
  })

  it('keeps using a client the user set up themselves', async () => {
    const { account } = make()
    await account.configure({ clientId: 'own-client', clientSecret: 'own-secret' })
    expect(await account.usesBuiltInClient()).toBe(false)
    expect(await account.config()).toEqual({ clientId: 'own-client', clientSecret: 'own-secret' })
  })
})
