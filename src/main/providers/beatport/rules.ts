/**
 * The pure decisions behind the Beatport window: which URLs it may show, what
 * the search URL for a record is, and what counts as "signed in". Kept free of
 * Electron so they are unit-tested.
 */

import { normaliseText } from '../../store/trackMatching'

export const BEATPORT_HOME = 'https://www.beatport.com/'
/**
 * Where Connect sends the window. Beatport has no sign-in page that can be
 * linked to: its sign-in is started by the "Login" button in the page header
 * (`/account/login` merely redirects to the home page, checked December 2026),
 * so the window opens the store and the human presses that button. The
 * Connections screen says so.
 */
export const BEATPORT_SIGN_IN_START = BEATPORT_HOME
export const BEATPORT_PARTITION = 'persist:beatport'

/**
 * Hosts the Beatport window may navigate its top-level page to: the store and
 * its identity service, plus the payment providers a checkout can hand the
 * whole page (or a popup) over to. Bank 3-D Secure challenges run in iframes,
 * which are not restricted. Anything else opens in the user's own browser.
 */
const ALLOWED_DOMAINS = [
  'beatport.com',
  'paypal.com',
  'braintreegateway.com',
  'braintree-api.com',
  'stripe.com',
  'adyen.com',
  'cardinalcommerce.com',
] as const

const BEATPORT_DOMAIN = 'beatport.com'

const hostWithin = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`)

function httpsHostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    // Credentials are typed into this window, so plain http is never acceptable.
    return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : undefined
  } catch {
    return undefined
  }
}

export function isAllowedNavigation(url: string): boolean {
  const host = httpsHostOf(url)
  return host !== undefined && ALLOWED_DOMAINS.some((domain) => hostWithin(host, domain))
}

export function isBeatportUrl(url: string): boolean {
  const host = httpsHostOf(url)
  return host !== undefined && hostWithin(host, BEATPORT_DOMAIN)
}

/**
 * The title of a window showing `url`. The window has no address bar of its own, and the title bar is
 * drawn by the operating system, so a page cannot fake it: putting the real host there is how someone
 * signing in can check they are on Beatport (or PayPal during a checkout) and not somewhere else.
 */
export function addressTitle(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'Beatport — XJ Selector'
  }
  if (parsed.protocol === 'https:') return `🔒 ${parsed.hostname.toLowerCase()} — XJ Selector`
  if (parsed.protocol === 'http:') return `Not secure: ${parsed.hostname.toLowerCase()} — XJ Selector`
  return 'Beatport — XJ Selector'
}

/** True for URLs that may be handed to the OS browser when the window refuses them. */
export const isExternallyOpenable = (url: string): boolean => /^https?:\/\//i.test(url)

/** Beatport's track search, pre-filled with what a human would type: the artists, then the title. */
export function beatportSearchUrl(record: { title: string; artists: readonly string[] }): string {
  const query = [...record.artists, record.title]
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' ')
    .replace(/\s+/g, ' ')
  return `https://www.beatport.com/search/tracks?q=${encodeURIComponent(query)}`
}

/** Words that say which version a track is, or nothing at all; sharing one of them does not make two tracks alike. */
const GENERIC_WORDS = new Set([
  'original', 'extended', 'radio', 'club', 'dub', 'mix', 'remix', 'edit', 'version', 'instrumental', 'feat', 'ft',
  'featuring', 'vs', 'the', 'and', 'of', 'in', 'on', 'to',
])

const significantWords = (text: string): string[] =>
  normaliseText(text)
    .split(' ')
    .filter((word) => word.length >= 2 && !GENERIC_WORDS.has(word))

/**
 * Whether a downloaded file's name could plausibly be the given record: it
 * shares at least one significant word with the record's title or artists.
 * Deliberately weak. Beatport builds the name from a pattern the user chose,
 * which may leave the title out, so "no" only ever means "ask the human"
 * (the file is kept and offered for a one-click attach), never "reject". A
 * record or file name without any significant word cannot be judged and passes.
 */
export function downloadNameMatches(fileName: string, record: { title: string; artists: readonly string[] }): boolean {
  const inName = new Set(significantWords(fileName.replace(/\.[^.]*$/, '')))
  const wanted = [record.title, ...record.artists].flatMap(significantWords)
  if (inName.size === 0 || wanted.length === 0) return true
  return wanted.some((word) => inName.has(word))
}

/**
 * The one record a downloaded file plainly is, or undefined. Stronger than
 * `downloadNameMatches`, because here nobody pointed at a record first: the
 * file name must hold every significant word of the title, and either the
 * title has two such words or the name also holds one of the artists. Among
 * several such records the one sharing the most words wins; a tie is nobody's.
 */
export function matchDownload<T extends { title: string; artists: readonly string[] }>(fileName: string, records: readonly T[]): T | undefined {
  const inName = new Set(significantWords(fileName.replace(/\.[^.]*$/, '')))
  let best: T | undefined
  let bestScore = 0
  let tied = false
  for (const record of records) {
    const title = new Set(significantWords(record.title))
    if (title.size === 0 || ![...title].every((word) => inName.has(word))) continue
    const artistHits = new Set(record.artists.flatMap(significantWords).filter((word) => inName.has(word))).size
    if (title.size < 2 && artistHits === 0) continue
    const score = title.size + artistHits
    if (score > bestScore) {
      best = record
      bestScore = score
      tied = false
    } else if (score === bestScore) tied = true
  }
  return tied ? undefined : best
}

export interface CookieLike {
  name: string
  domain?: string
  value: string
  /** Seconds since the epoch; absent for session cookies. */
  expirationDate?: number
}

/**
 * Signed-in heuristic. beatport.com is a Next.js site using NextAuth, which
 * keeps the signed-in session in a cookie named
 * `__Secure-next-auth.session-token` (Auth.js v5: `__Secure-authjs.session-token`;
 * large sessions are chunked as `….session-token.0`, `.1`, …). The cookie is
 * absent for anonymous visitors and removed on sign-out, so "an unexpired,
 * non-empty *session-token cookie on a beatport.com host" is taken as signed
 * in. A token Beatport has revoked server-side still looks signed in here;
 * the window then simply shows Beatport's own login page again.
 */
export function hasBeatportSession(cookies: readonly CookieLike[], nowMs: number): boolean {
  return cookies.some((cookie) => {
    const domain = (cookie.domain ?? '').replace(/^\./, '').toLowerCase()
    if (!hostWithin(domain, BEATPORT_DOMAIN)) return false
    if (!/session-token(\.\d+)?$/i.test(cookie.name) || cookie.value === '') return false
    return cookie.expirationDate === undefined || cookie.expirationDate * 1000 > nowMs
  })
}

/** Reads the display name out of NextAuth's `/api/auth/session` answer (`{}` when signed out). */
export function accountNameFromSession(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const user = (body as { user?: unknown }).user
  if (typeof user !== 'object' || user === null) return undefined
  const fields = user as Record<string, unknown>
  for (const key of ['username', 'name', 'email']) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}
