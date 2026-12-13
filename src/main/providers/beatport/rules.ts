/**
 * The pure decisions behind the Beatport window: which URLs it may show, what
 * the search URL for a record is, and what counts as "signed in". Kept free of
 * Electron so they are unit-tested.
 */

export const BEATPORT_HOME = 'https://www.beatport.com/'
/** Redirects to Beatport's identity host (account.beatport.com) and back to the store once signed in. */
export const BEATPORT_LOGIN = 'https://www.beatport.com/account/login'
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
