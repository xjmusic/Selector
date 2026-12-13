/**
 * HTTP plumbing shared by the Spotify and YouTube clients. `fetch` and `sleep`
 * are injected so the retry rules below are unit-tested without a network.
 */

/** The slice of the WHATWG fetch API the providers use. */
export type FetchLike = (url: string, init?: FetchInit) => Promise<FetchResponse>

export interface FetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

export interface FetchResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}

export type Sleep = (ms: number) => Promise<void>

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export type ProviderErrorKind =
  /** No client configured or never signed in. */
  | 'not-connected'
  /** The stored grant no longer works; the user has to sign in again. */
  | 'auth-expired'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'network'
  | 'http'

/** An error whose message is safe and meaningful to show to the user (never contains tokens). */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Parses a JSON body, tolerating empty and non-JSON bodies (gateways answer errors in HTML). */
export async function readJson(response: FetchResponse): Promise<unknown> {
  const text = await response.text().catch(() => '')
  if (text === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * The human-readable part of an error body. Covers the Web API shape used by
 * both Spotify and Google (`{ error: { message } }`) and the OAuth token
 * endpoint shape (`{ error, error_description }`).
 */
export function errorDetailOf(body: unknown): string | undefined {
  if (!isObject(body)) return undefined
  const error = body.error
  if (isObject(error) && typeof error.message === 'string' && error.message !== '') return error.message
  if (typeof body.error_description === 'string' && body.error_description !== '') return body.error_description
  if (typeof error === 'string' && error !== '') return error
  return undefined
}

/** Google puts a machine-readable reason next to the message, e.g. `quotaExceeded`. */
export function errorReasonOf(body: unknown): string | undefined {
  if (!isObject(body) || !isObject(body.error)) return undefined
  const errors = body.error.errors
  if (!Array.isArray(errors)) return undefined
  const first: unknown = errors[0]
  return isObject(first) && typeof first.reason === 'string' ? first.reason : undefined
}

/** `Retry-After` is either delta-seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now: number): number | undefined {
  if (header === null || header.trim() === '') return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? undefined : Math.max(0, date - now)
}

export interface ApiClientOptions {
  /** e.g. "Spotify"; prefixes every error message. */
  label: string
  fetch: FetchLike
  /** Resolves a usable access token; `forceRefresh` after the API has rejected the current one. */
  accessToken(forceRefresh: boolean): Promise<string>
  sleep?: Sleep
  now?: () => number
  /** Turns a 403 into advice specific to the provider. */
  describeForbidden?(body: unknown): string | undefined
}

const MAX_ATTEMPTS = 4
/** A Retry-After longer than this is reported instead of waited out: the user is watching a spinner. */
const MAX_RETRY_AFTER_MS = 30_000
const DEFAULT_BACKOFF_MS = 1000

/**
 * Authenticated JSON GETs with the retry rules every provider call obeys:
 * - 401: refresh the token and retry, once.
 * - 429: wait for Retry-After (or back off exponentially) and retry.
 * - 5xx and network failures: back off and retry.
 */
export class ApiClient {
  private readonly sleep: Sleep
  private readonly now: () => number

  constructor(private readonly options: ApiClientOptions) {
    this.sleep = options.sleep ?? realSleep
    this.now = options.now ?? Date.now
  }

  async getJson(url: string): Promise<unknown> {
    const { label } = this.options
    let refreshed = false
    let token = await this.options.accessToken(false)

    for (let attempt = 1; ; attempt++) {
      const lastAttempt = attempt >= MAX_ATTEMPTS
      const backoff = DEFAULT_BACKOFF_MS * 2 ** (attempt - 1)
      let response: FetchResponse
      try {
        response = await this.options.fetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        })
      } catch (error) {
        if (lastAttempt) throw new ProviderError('network', `Could not reach ${label}: ${messageOf(error)}`)
        await this.sleep(backoff)
        continue
      }

      if (response.ok) return readJson(response)

      if (response.status === 401) {
        if (refreshed) {
          throw new ProviderError('auth-expired', `${label} no longer accepts this sign-in. Connect ${label} again.`, 401)
        }
        refreshed = true
        token = await this.options.accessToken(true)
        // A token refresh is not a failed attempt against the API's limits.
        attempt--
        continue
      }

      if (response.status === 429) {
        const wait = retryAfterMs(response.headers.get('retry-after'), this.now()) ?? backoff
        if (lastAttempt || wait > MAX_RETRY_AFTER_MS) {
          throw new ProviderError(
            'rate-limited',
            `${label} is rate-limiting Selector. Try again in ${Math.max(1, Math.ceil(wait / 1000))} seconds.`,
            429,
          )
        }
        await this.sleep(wait)
        continue
      }

      if (response.status >= 500 && !lastAttempt) {
        await this.sleep(backoff)
        continue
      }

      const body = await readJson(response)
      const detail = errorDetailOf(body)
      if (response.status === 403) {
        throw new ProviderError(
          'forbidden',
          this.options.describeForbidden?.(body) ?? `${label} refused the request${detail ? `: ${detail}` : '.'}`,
          403,
        )
      }
      if (response.status === 404) {
        throw new ProviderError('not-found', `${label} could not find that${detail ? `: ${detail}` : '.'}`, 404)
      }
      throw new ProviderError(
        'http',
        `${label} answered with an error (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
        response.status,
      )
    }
  }
}
