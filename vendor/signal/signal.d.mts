/**
 * Types of `signal.mjs`, written by hand in XJ Selector: only what the app uses (src/main/usageReporting.ts and its
 * tests). It is here, beside the module it describes, so that TypeScript reads the vendored JavaScript through it
 * and `allowJs` stays off for the whole repository.
 *
 * This file is NOT part of Signal's client and is not in SHA256SUMS, which pins the `.mjs` files only. When the
 * client is copied again from Signal (README.md here), keep this file, and bring it in line with `client.mjs` if a
 * signature the app uses has changed: `pnpm typecheck` fails if they no longer agree with the app's calls, and
 * src/main/usageReporting.test.ts runs the real client through them.
 */

/** One of the client's five states (client.mjs). */
export declare const STATE: Readonly<{
  DISABLED: 'DISABLED'
  AWAITING_CONSENT: 'AWAITING_CONSENT'
  ACTIVE: 'ACTIVE'
  PAUSED: 'PAUSED'
  KILLED: 'KILLED'
}>
export type SignalState = (typeof STATE)[keyof typeof STATE]

export declare const DEFAULT_ENDPOINT: string
export declare const REQUESTS_PER_DAY: number
/** The most `finish` waits, in milliseconds. */
export declare const QUIT_BOUND_MS: number

/** What a session is used with: `client.input(INPUT.KBM)`. */
export declare const INPUT: Readonly<{ KBM: 0; GAMEPAD: 1; TOUCH: 2; MIXED: 3 }>

/** The computer and the build as the client reads them: plain data (host.mjs). */
export interface SignalHost {
  platform: number
  cores: number
  memoryBytes: number | null
  locale: string
  channel: string
  /** A kill switch was found: the client stays off. */
  killed: boolean
}

export declare function detectHost(options?: { argv?: string[]; env?: Record<string, string | undefined>; channel?: string; locale?: string | null }): SignalHost

/** What the client keeps, and when it may (store.mjs). All six are synchronous. */
export interface SignalStore {
  open(): void
  loadState(): Record<string, unknown>
  saveState(state: Record<string, unknown>): void
  loadSpool(): Uint8Array[]
  saveSpool(payloads: Uint8Array[]): Uint8Array[]
  erase(): void
}

export declare class FolderStore implements SignalStore {
  constructor(folder: string)
  readonly folder: string
  open(): void
  loadState(): Record<string, unknown>
  saveState(state: Record<string, unknown>): void
  loadSpool(): Uint8Array[]
  saveSpool(payloads: Uint8Array[]): Uint8Array[]
  erase(): void
}

/** A store that lasts as long as the process: for tests. */
export declare class MemoryStore implements SignalStore {
  /** How many times anything was written: before an answer, it must stay 0. */
  writes: number
  open(): void
  loadState(): Record<string, unknown>
  saveState(state: Record<string, unknown>): void
  loadSpool(): Uint8Array[]
  saveSpool(payloads: Uint8Array[]): Uint8Array[]
  erase(): void
  isEmpty(): boolean
}

export interface SignalResponse {
  /** 0 for no answer. */
  status: number
  retryAfter: number
  body?: unknown
}

/** How a summary leaves (transport.mjs). Neither method ever rejects; one with no `get` makes no probe. */
export interface SignalTransport {
  post(url: string, key: string, contentType: string, body: Uint8Array): Promise<SignalResponse>
  get?(url: string): Promise<SignalResponse>
}

export declare class HttpTransport implements SignalTransport {
  constructor(options?: { fetch?: (input: string, init?: Record<string, unknown>) => Promise<unknown>; timeoutMs?: number })
  post(url: string, key: string, contentType: string, body: Uint8Array): Promise<SignalResponse>
  get(url: string): Promise<SignalResponse>
}

export interface SignalWall {
  unix: number
  year: number
  month: number
  day: number
}

export interface SignalClientOptions {
  /** `CATALOG` of the generated catalog module. */
  catalog: unknown
  /** The stream's public key; '' leaves the client DISABLED. */
  key: string
  endpoint?: string
  build?: string
  folder?: string
  store?: SignalStore
  transport?: SignalTransport
  host?: SignalHost
  /** Seconds, monotonic. */
  clock?: () => number
  wall?: () => SignalWall
  random?: { bytes(n: number): Uint8Array; below(n: number): number }
  /** Runs `run` after `ms` and returns what cancels it: the bound `finish` waits by. */
  setTimer?: (run: () => void, ms: number) => () => void
}

/** What would be sent if the session ended now. */
export interface SignalPreview {
  hex: string
  bytes: number
  /** `[name, value]` pairs a person can read. */
  rows: [string, string][]
}

/** The client (client.mjs). No method throws. */
export declare class SignalClient {
  constructor(options: SignalClientOptions)
  state(): SignalState
  hasConsent(): boolean
  needsConsent(): boolean
  consentMode(): string
  policyUrl(): string | null
  channel(): string
  addListener(listener: () => void): void
  removeListener(listener: () => void): void
  start(): void
  setConsent(yes: boolean): void
  count(metric: number, amount?: number, label?: number): void
  milestone(ms: number): void
  node(index: number): void
  observe(metric: number, value: number, label?: number): void
  setTrait(bit: number): void
  input(kind: number): void
  privacyOpened(): void
  pause(): void
  resume(): void
  elapsedSeconds(): number
  previewNextPayload(): SignalPreview | null
  lastSent(): string[]
  resetLocal(): void
  flush(): void
  finish(timeoutMs?: number): Promise<void>
  shutdown(): void
  drained(): Promise<void>
  copy(key: string): string
}
