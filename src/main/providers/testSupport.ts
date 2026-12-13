import type { FetchInit, FetchLike, FetchResponse } from './http'
import type { SecretsLike } from './oauth/account'

/** Test doubles shared by the provider tests. Not imported by production code. */

export interface RecordedCall {
  url: string
  init: FetchInit | undefined
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): FetchResponse {
  const lower = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

export type Route = (url: URL, init: FetchInit | undefined, callIndex: number) => FetchResponse | Promise<FetchResponse>

/** A fetch that records every call and answers from `route`. */
export function fakeFetch(route: Route): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return route(new URL(url), init, calls.length - 1)
  }
  return { fetch, calls }
}

export class MemorySecrets implements SecretsLike {
  readonly values = new Map<string, string>()

  async get(key: string): Promise<string | undefined> {
    return this.values.get(key)
  }

  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value)
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key)
  }

  async getJson<T>(key: string): Promise<T | undefined> {
    const text = this.values.get(key)
    return text === undefined ? undefined : (JSON.parse(text) as T)
  }

  async setJson(key: string, value: unknown): Promise<void> {
    this.values.set(key, JSON.stringify(value))
  }
}

export const bearerOf = (call: RecordedCall): string | undefined => call.init?.headers?.Authorization
