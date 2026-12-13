import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * The pure half of the loopback OAuth flow (RFC 8252 + RFC 7636): everything
 * here is deterministic given its inputs (or given the injected random source)
 * so it can be unit-tested without sockets or a browser.
 */

export type RandomSource = (size: number) => Uint8Array

const defaultRandom: RandomSource = (size) => randomBytes(size)

const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

export interface PkcePair {
  verifier: string
  challenge: string
  method: 'S256'
}

export const challengeOf = (verifier: string): string => base64Url(createHash('sha256').update(verifier, 'ascii').digest())

/** 64 random bytes → an 86-character verifier, inside RFC 7636's 43..128 range. */
export function createPkcePair(random: RandomSource = defaultRandom): PkcePair {
  const verifier = base64Url(random(64))
  return { verifier, challenge: challengeOf(verifier), method: 'S256' }
}

export const createState = (random: RandomSource = defaultRandom): string => base64Url(random(24))

export interface AuthorizeUrlParams {
  authorizeEndpoint: string
  clientId: string
  redirectUri: string
  scopes: readonly string[]
  state: string
  challenge: string
  /** Provider-specific extras, e.g. Google's access_type=offline. */
  extra?: Readonly<Record<string, string>>
}

export function buildAuthorizeUrl(params: AuthorizeUrlParams): string {
  const url = new URL(params.authorizeEndpoint)
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('scope', params.scopes.join(' '))
  url.searchParams.set('state', params.state)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('code_challenge', params.challenge)
  for (const [key, value] of Object.entries(params.extra ?? {})) url.searchParams.set(key, value)
  return url.toString()
}

/** Spotify refuses `localhost`, and Google recommends the literal address, so the host is never a name. */
export const LOOPBACK_HOST = '127.0.0.1'

export const loopbackRedirectUri = (port: number, path: string): string => `http://${LOOPBACK_HOST}:${port}${path}`

export type CallbackResult =
  /** Not the redirect at all (favicon, a probe on another path…): answer 404 and keep waiting. */
  | { kind: 'ignore' }
  /**
   * The right path with the wrong `state`. Anything on this machine can hit a
   * loopback port, so this must not end the flow: answer 400 and keep waiting
   * for the genuine redirect.
   */
  | { kind: 'rejected'; reason: string }
  | { kind: 'code'; code: string }
  /** The provider reported a failure for our own request (state matched). */
  | { kind: 'denied'; error: string; description?: string }

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Classifies one HTTP request received by the loopback server. */
export function parseCallback(method: string | undefined, requestUrl: string | undefined, path: string, expectedState: string): CallbackResult {
  if (method !== 'GET' || !requestUrl) return { kind: 'ignore' }
  let url: URL
  try {
    url = new URL(requestUrl, `http://${LOOPBACK_HOST}`)
  } catch {
    return { kind: 'ignore' }
  }
  if (url.pathname !== path) return { kind: 'ignore' }
  const state = url.searchParams.get('state')
  if (state === null || !sameText(state, expectedState)) {
    return { kind: 'rejected', reason: 'This sign-in link does not belong to the sign-in XJ Selector is waiting for.' }
  }
  const error = url.searchParams.get('error')
  if (error) {
    const description = url.searchParams.get('error_description') ?? undefined
    return { kind: 'denied', error, ...(description ? { description } : {}) }
  }
  const code = url.searchParams.get('code')
  if (!code) return { kind: 'rejected', reason: 'The sign-in response carried no authorization code.' }
  return { kind: 'code', code }
}

/** What to tell the user for an OAuth `error` value from the redirect. */
export function describeDenial(providerLabel: string, error: string, description?: string): string {
  if (error === 'access_denied') return `${providerLabel} sign-in was cancelled.`
  return `${providerLabel} sign-in failed: ${description ?? error}`
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** The page left in the user's browser once the redirect has been handled. */
export function renderResultPage(outcome: { ok: boolean; providerLabel: string; message?: string }): string {
  const title = outcome.ok ? `${outcome.providerLabel} connected` : `${outcome.providerLabel} was not connected`
  const body = outcome.ok
    ? 'You can close this tab and return to XJ Selector.'
    : `${outcome.message ?? 'Something went wrong.'} Close this tab and try again from XJ Selector.`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — XJ Selector</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0d12; color: #e8eaf0;
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 28rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.4rem; margin: 0 0 .5rem; color: ${outcome.ok ? '#7be0a4' : '#ff8a80'}; }
  p { margin: 0; color: #a8aebd; }
</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></main></body>
</html>`
}
