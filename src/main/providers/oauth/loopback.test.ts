import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthFlowError, runLoopbackAuthorization, type LoopbackRequest } from './loopback'
import { challengeOf } from './pkce'

interface Opened {
  redirectUri: string
  state: string
  challenge: string
}

/** A request whose "browser" is the given function; it gets what the authorize URL would carry. */
function request(browser: (opened: Opened) => Promise<void> | void, overrides: Partial<LoopbackRequest> = {}): LoopbackRequest {
  return {
    providerLabel: 'Spotify',
    port: 0,
    path: '/callback',
    buildAuthorizeUrl: (redirectUri, state, challenge) =>
      `https://provider.test/authorize?${new URLSearchParams({ redirectUri, state, challenge }).toString()}`,
    openBrowser: async (url) => {
      const params = new URL(url).searchParams
      await browser({
        redirectUri: params.get('redirectUri') ?? '',
        state: params.get('state') ?? '',
        challenge: params.get('challenge') ?? '',
      })
    },
    timeoutMs: 5000,
    ...overrides,
  }
}

const blockers: Server[] = []
afterEach(async () => {
  await Promise.all(blockers.splice(0).map((server) => new Promise((done) => server.close(done))))
})

async function expectClosed(redirectUri: string): Promise<void> {
  await expect(fetch(redirectUri)).rejects.toThrow()
}

describe('runLoopbackAuthorization', () => {
  it('resolves with the code, the verifier matching the challenge, and closes the server', async () => {
    let seen: Opened | undefined
    let page = ''
    const result = await runLoopbackAuthorization(
      request(async (opened) => {
        seen = opened
        const response = await fetch(`${opened.redirectUri}?code=the-code&state=${encodeURIComponent(opened.state)}`)
        page = await response.text()
      }),
    )
    expect(result.code).toBe('the-code')
    expect(result.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(result.redirectUri).toBe(seen?.redirectUri)
    expect(challengeOf(result.codeVerifier)).toBe(seen?.challenge)
    expect(page).toContain('Spotify connected')
    await expectClosed(result.redirectUri)
  })

  it('keeps waiting after a request with the wrong state or path', async () => {
    const statuses: number[] = []
    const result = await runLoopbackAuthorization(
      request(async ({ redirectUri, state }) => {
        statuses.push((await fetch(`${redirectUri}?code=evil&state=guess`)).status)
        statuses.push((await fetch(redirectUri.replace('/callback', '/favicon.ico'))).status)
        statuses.push((await fetch(`${redirectUri}?code=good&state=${state}`)).status)
      }),
    )
    expect(statuses).toEqual([400, 404, 200])
    expect(result.code).toBe('good')
  })

  it('rejects with the reason when the user refuses consent', async () => {
    let uri = ''
    const run = runLoopbackAuthorization(
      request(async ({ redirectUri, state }) => {
        uri = redirectUri
        const response = await fetch(`${redirectUri}?error=access_denied&state=${state}`)
        expect(await response.text()).toContain('was not connected')
      }),
    )
    await expect(run).rejects.toMatchObject({ name: 'AuthFlowError', reason: 'denied', message: 'Spotify sign-in was cancelled.' })
    await expectClosed(uri)
  })

  it('times out and closes the server', async () => {
    let uri = ''
    const run = runLoopbackAuthorization(
      request(
        ({ redirectUri }) => {
          uri = redirectUri
        },
        { timeoutMs: 40 },
      ),
    )
    await expect(run).rejects.toMatchObject({ reason: 'timeout' })
    await expectClosed(uri)
  })

  it('can be cancelled while waiting, and refuses to start when already cancelled', async () => {
    const controller = new AbortController()
    let uri = ''
    const run = runLoopbackAuthorization(
      request(
        ({ redirectUri }) => {
          uri = redirectUri
          setTimeout(() => controller.abort(), 10)
        },
        { signal: controller.signal },
      ),
    )
    await expect(run).rejects.toMatchObject({ reason: 'cancelled' })
    await expectClosed(uri)

    let opened = false
    const again = runLoopbackAuthorization(request(() => void (opened = true), { signal: controller.signal }))
    await expect(again).rejects.toBeInstanceOf(AuthFlowError)
    expect(opened).toBe(false)
  })

  it('closes the server when the browser cannot be opened', async () => {
    let uri = ''
    const run = runLoopbackAuthorization(
      request(({ redirectUri }) => {
        uri = redirectUri
        throw new Error('no browser')
      }),
    )
    await expect(run).rejects.toMatchObject({ reason: 'failed', message: expect.stringContaining('no browser') })
    await expectClosed(uri)
  })

  it('falls back to a free port when the preferred one is taken', async () => {
    const blocker = createServer()
    blockers.push(blocker)
    await new Promise<void>((done) => blocker.listen(0, '127.0.0.1', done))
    const taken = (blocker.address() as AddressInfo).port

    const result = await runLoopbackAuthorization(
      request(async ({ redirectUri, state }) => void (await fetch(`${redirectUri}?code=c&state=${state}`)), { port: taken }),
    )
    expect(result.redirectUri).not.toContain(`:${taken}/`)
    expect(result.code).toBe('c')
  })
})
