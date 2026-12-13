import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  LOOPBACK_HOST,
  createPkcePair,
  createState,
  describeDenial,
  loopbackRedirectUri,
  parseCallback,
  renderResultPage,
  type RandomSource,
} from './pkce'

/**
 * Fixed loopback ports, so the redirect URI shown in the connections panel is
 * exactly what the user registers in their developer app:
 *   Spotify  http://127.0.0.1:43821/callback
 *   YouTube  http://127.0.0.1:43822/callback
 * They sit below the Windows/macOS ephemeral range (49152+) but inside
 * Linux's (32768+), so another program can occasionally hold one: a busy
 * port falls back to any free one, see `listen`.
 */
export const LOOPBACK_PORTS = { spotify: 43821, youtube: 43822 } as const
export const LOOPBACK_PATH = '/callback'

export type AuthFailure = 'cancelled' | 'timeout' | 'denied' | 'failed'

export class AuthFlowError extends Error {
  constructor(
    readonly reason: AuthFailure,
    message: string,
  ) {
    super(message)
    this.name = 'AuthFlowError'
  }
}

export interface LoopbackRequest {
  /** Shown in the browser page and in error messages, e.g. "Spotify". */
  providerLabel: string
  port: number
  path: string
  buildAuthorizeUrl(redirectUri: string, state: string, challenge: string): string
  /** In the app: `shell.openExternal`. */
  openBrowser(url: string): Promise<void>
  /** How long the user has to finish signing in (default 5 minutes). */
  timeoutMs?: number
  signal?: AbortSignal
  random?: RandomSource
}

export interface LoopbackResult {
  code: string
  codeVerifier: string
  /** The exact redirect URI sent to the provider; the token exchange must repeat it. */
  redirectUri: string
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000

/**
 * Binds the preferred port, or any free one if it is taken. Both providers
 * accept that for PKCE requests: Spotify matches loopback redirect URIs on
 * path only, and Google desktop clients accept any loopback port.
 */
async function listen(server: Server, preferredPort: number): Promise<number> {
  const tryPort = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (error: Error): void => reject(error)
      server.once('error', onError)
      server.listen(port, LOOPBACK_HOST, () => {
        server.off('error', onError)
        resolve((server.address() as AddressInfo).port)
      })
    })
  try {
    return await tryPort(preferredPort)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || preferredPort === 0) throw error
    return tryPort(0)
  }
}

function respond(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // The page is static text; forbid everything so nothing can be injected into it.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Referrer-Policy': 'no-referrer',
    Connection: 'close',
  })
  res.end(html)
}

/**
 * Runs one authorization-code + PKCE round trip through the system browser:
 * starts a one-shot HTTP server on 127.0.0.1, opens the provider's consent
 * page, and resolves with the code delivered to the redirect. The server is
 * closed on every exit path (success, denial, timeout, abort, browser failure).
 */
export async function runLoopbackAuthorization(request: LoopbackRequest): Promise<LoopbackResult> {
  const { providerLabel, path, signal } = request
  if (signal?.aborted) throw new AuthFlowError('cancelled', `${providerLabel} sign-in was cancelled.`)

  const pkce = createPkcePair(request.random)
  const state = createState(request.random)
  const server = createServer()
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined

  try {
    const port = await listen(server, request.port).catch((error: unknown) => {
      throw new AuthFlowError(
        'failed',
        `Could not listen on ${LOOPBACK_HOST} for the ${providerLabel} sign-in: ${error instanceof Error ? error.message : String(error)}`,
      )
    })
    const redirectUri = loopbackRedirectUri(port, path)
    const expectedHost = `${LOOPBACK_HOST}:${port}`

    const outcome = new Promise<LoopbackResult>((resolve, reject) => {
      server.on('request', (req: IncomingMessage, res: ServerResponse) => {
        // A page on another origin can only reach this server under a foreign Host (DNS rebinding).
        if (req.headers.host !== expectedHost) {
          respond(res, 400, renderResultPage({ ok: false, providerLabel, message: 'Unexpected request.' }))
          return
        }
        const result = parseCallback(req.method, req.url, path, state)
        switch (result.kind) {
          case 'ignore':
            res.writeHead(404, { Connection: 'close' }).end()
            return
          case 'rejected':
            respond(res, 400, renderResultPage({ ok: false, providerLabel, message: result.reason }))
            return
          case 'denied': {
            const message = describeDenial(providerLabel, result.error, result.description)
            respond(res, 200, renderResultPage({ ok: false, providerLabel, message }))
            reject(new AuthFlowError('denied', message))
            return
          }
          case 'code':
            respond(res, 200, renderResultPage({ ok: true, providerLabel }))
            resolve({ code: result.code, codeVerifier: pkce.verifier, redirectUri })
        }
      })
      timer = setTimeout(
        () => reject(new AuthFlowError('timeout', `${providerLabel} sign-in timed out. Try connecting again.`)),
        request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      )
      onAbort = () => reject(new AuthFlowError('cancelled', `${providerLabel} sign-in was cancelled.`))
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    // The browser step below may fail first; this keeps a later rejection from being reported as unhandled.
    outcome.catch(() => undefined)

    try {
      await request.openBrowser(request.buildAuthorizeUrl(redirectUri, state, pkce.challenge))
    } catch (error) {
      throw new AuthFlowError(
        'failed',
        `Could not open the browser for the ${providerLabel} sign-in: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    return await outcome
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    // Let the response that settled the flow reach the browser, then drop keep-alive sockets so close() returns.
    await new Promise<void>((done) => {
      server.close(() => done())
      setImmediate(() => server.closeIdleConnections())
      setTimeout(() => server.closeAllConnections(), 1000).unref()
    })
  }
}
