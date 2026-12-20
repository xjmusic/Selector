/**
 * How a summary leaves the computer (README §7.1): one small POST, and
 * silence if it fails. The client decides what a status means; a transport
 * only carries bytes. Tests put another one in its place. The Java client's
 * `SignalTransport`.
 *
 * A transport is any object with:
 *
 *   post(url, key, contentType, body)   → Promise<{ status, retryAfter }>
 *   get(url)                            → Promise<{ status, retryAfter, body }>
 *
 * `status` is 0 for no answer, `retryAfter` is how long the platform asked to
 * be left alone, in seconds, and `body` is the answer's JSON, or null. Neither
 * ever rejects. A transport with no `get` makes no probe.
 */

/** The longest a platform may ask to be left alone, in seconds: a day. */
export const MAX_RETRY_AFTER_S = 86_400;

/** Whole seconds from a Retry-After header's value, within a day; 0 for anything else. */
export function retryAfterOf(value) {
  const seconds = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.min(MAX_RETRY_AFTER_S, seconds));
}

/** The transport over `fetch`: Node's own, or the one the app hands it (Electron's `net.fetch` follows the system's proxy). */
export class HttpTransport {
  #fetch;
  #timeoutMs;

  /**
   * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [options]
   */
  constructor({ fetch = globalThis.fetch, timeoutMs = 10_000 } = {}) {
    this.#fetch = fetch;
    this.#timeoutMs = timeoutMs;
  }

  async post(url, key, contentType, body) {
    try {
      const response = await this.#fetch(url, {
        method: 'POST',
        headers: { 'content-type': contentType, 'x-signal-key': key },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      // The answer's body says nothing: it is let go, so the connection is.
      await response.arrayBuffer().catch(() => null);
      return { status: response.status, retryAfter: retryAfterOf(response.headers.get('retry-after')) };
    } catch {
      return { status: 0, retryAfter: 0 };
    }
  }

  async get(url) {
    try {
      const response = await this.#fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(this.#timeoutMs) });
      const text = await response.text().catch(() => '');
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // No JSON in the answer: the status is all it says.
      }
      return { status: response.status, retryAfter: retryAfterOf(response.headers.get('retry-after')), body };
    } catch {
      return { status: 0, retryAfter: 0, body: null };
    }
  }
}
