/**
 * Opt-in usage reporting: the one place the app counts what it is used for, and the one place anything about it
 * leaves the computer. PRIVACY.md at the root of the repository is the same thing in plain words; change them
 * together.
 *
 * It is Signal's client (vendor/signal, a byte copy of Signal's own, held to its checksums by
 * src/main/signal/vendor.test.ts) with the app around it. The client adds whole numbers to a session in memory and
 * folds them into one summary of a few dozen bytes when the app quits. Nothing is written to the disk and nothing
 * is sent until the person has said yes; a no is remembered and never asked again.
 *
 * THERE IS A CLIENT ONLY IN A PACKAGED BUILD THAT HAS A STREAM KEY (`wantsClient`). Run from a checkout, in a
 * self-test, or built without a key (as every build is today: src/main/usage.ts), there is no client at all:
 * nothing is counted, nothing is asked, and Settings › Privacy says that this build does not report usage. Every
 * method below is then a no-op, so no caller has to ask first.
 *
 * In the main process, and only here: the window's Content-Security-Policy allows no connection to anywhere
 * outside the app. The window tells this module that one of a closed list of things happened (src/shared/usage.ts),
 * and this module decides what that is counted as. Nothing else gets in: `applyEvent` is the whole list.
 *
 * This file imports nothing of Electron, so the unit tests run it as it is, with the client's store, transport and
 * host handed in. Production hands in Electron's own values (src/main/index.ts).
 */
import { HttpTransport, INPUT, QUIT_BOUND_MS, SignalClient, detectHost, type SignalClientOptions } from '../../vendor/signal/signal.mjs'
import { USAGE_COPY_KEYS, USAGE_EVENTS, type UsageCopyKey, type UsageEvent, type UsagePrivacy } from '@shared/usage'
import { CATALOG, L, M, MS, N, T } from './signal/catalog.mjs'
import { ValidationError } from './validate'

/** How long past the client's own bound `finish` is given before the quit goes on without it. */
export const QUIT_GRACE_MS = 250

/**
 * Things the main process sees for itself and counts without the window saying so:
 *
 *   window-up        the app's page finished loading in the main window
 *   import           an import of files or folders ran to its end
 *   import-failed    ...and at least one file in it could not be taken (`isImportFailure`)
 *   analysis-failed  a record's row now says "Can't read file": its analysis failed and was written down
 *   library-full     the demo edition: music was added to a library that had no room left
 */
export type MainFact = 'window-up' | 'import' | 'import-failed' | 'analysis-failed' | 'library-full'

/** The parts of the client a test replaces; production gives none of them. */
export type ClientParts = Partial<Pick<SignalClientOptions, 'store' | 'transport' | 'host' | 'clock' | 'wall' | 'random' | 'setTimer'>>

export interface UsageReportingOptions {
  /** `app.isPackaged`. A run from a checkout reports nothing. */
  packaged: boolean
  /** The stream's public key (`USAGE.signalKey`); '' in a build that has none. */
  key: string
  /** Where the build reached the person (`USAGE.channel`). */
  channel: string
  /** `app.getVersion()`. */
  build: string
  /** `<userData>/signal`: the two small files the client keeps after a yes. Made at the first write, never before. */
  folder: string
  /** `app.getLocale()`. */
  locale: string
  /** True in a self-test run (SELECTOR_SMOKE=1): no client, so a run of the checks can never be asked or counted. */
  smoke?: boolean
  /** Electron's `net.fetch`, so the system's proxy is followed. */
  fetch?: (input: string, init?: Record<string, unknown>) => Promise<unknown>
  /** Tests only: the client's store, transport, host and clocks. */
  client?: ClientParts
  /** Tests only: makes the client. Production makes Signal's own. */
  makeClient?: (options: SignalClientOptions) => SignalClient
  /** Seconds, monotonic: what a set's length is measured with. The process's own when not given. */
  clock?: () => number
  /** Runs `run` after `ms`: the grace `finish` waits by. `setTimeout` when not given. */
  setTimer?: (run: () => void, ms: number) => void
}

/** Whether a build gets a client at all. The one rule, in one place. */
export function wantsClient(options: Pick<UsageReportingOptions, 'packaged' | 'key' | 'smoke'>): boolean {
  return options.packaged && options.key.trim() !== '' && options.smoke !== true
}

/**
 * Reasons an import left a file out that mean the file could not be taken: damaged, in a format the app cannot
 * play, unreadable, or empty. Not the others: a file that is already in the library, is not audio at all, was
 * past a limit, or was not reached before a cancel is no failure.
 */
const IMPORT_FAILURE_REASONS: readonly string[] = ['damaged', 'unsupported', 'unreadable', 'empty']
export const isImportFailure = (reason: string): boolean => IMPORT_FAILURE_REASONS.includes(reason)

/** The screens, as the catalog's nodes. */
const SCREEN_NODES = {
  'screen-welcome': N.WELCOME,
  'screen-library': N.LIBRARY,
  'screen-prepare': N.PREPARE,
  'screen-perform': N.PERFORM,
  'screen-connections': N.CONNECTIONS,
  'screen-settings': N.SETTINGS,
} as const satisfies Partial<Record<UsageEvent, number>>

/** The tutorial's five steps, as the catalog's `getting_started` milestones. */
const TUTORIAL_MILESTONES = {
  'tutorial-music-imported': MS.GETTING_STARTED_MUSIC_IMPORTED,
  'tutorial-record-prepared': MS.GETTING_STARTED_RECORD_PREPARED,
  'tutorial-three-prepared': MS.GETTING_STARTED_THREE_PREPARED,
  'tutorial-set-started': MS.GETTING_STARTED_SET_STARTED,
  'tutorial-first-transition': MS.GETTING_STARTED_FIRST_TRANSITION,
} as const satisfies Partial<Record<UsageEvent, number>>

/** Events that are one more use of a feature and nothing else. */
const FEATURE_LABELS = {
  reroll: L.FEATURES_REROLL,
  'manual-pick': L.FEATURES_MANUAL_PICK,
  'record-confirmed': L.FEATURES_RECORD_CONFIRMED,
  'suggestions-accepted': L.FEATURES_SUGGESTIONS_ACCEPTED,
} as const satisfies Partial<Record<UsageEvent, number>>

const has = <K extends string>(map: Record<K, number>, key: string): key is K => Object.prototype.hasOwnProperty.call(map, key)

const copyOf = (key: UsageCopyKey): string => String(CATALOG.copy.en?.[key] ?? key).replaceAll('{GAME}', CATALOG.name)

export class UsageReporting {
  private readonly client: SignalClient | null
  private readonly clock: () => number
  private readonly setTimer: (run: () => void, ms: number) => void
  private readonly listeners = new Set<() => void>()
  private started = false
  private finished = false

  /** The set that is playing: when it began on `clock`, and how many of its transitions have played. Null between sets. */
  private set: { startedAt: number; transitions: number } | null = null
  /** When the computer went to sleep, on `clock`: the time until it wakes is taken out of a set's length. */
  private asleepSince: number | null = null
  private firstInputSeen = false

  constructor(options: UsageReportingOptions) {
    this.clock = options.clock ?? (() => performance.now() / 1000)
    this.setTimer = options.setTimer ?? ((run, ms) => void setTimeout(run, ms))
    let client: SignalClient | null = null
    if (wantsClient(options)) {
      try {
        const parts = options.client ?? {}
        const clientOptions: SignalClientOptions = {
          catalog: CATALOG,
          key: options.key.trim(),
          build: options.build,
          // The folder is the client's own to make, at its first write: a person who never answers finds nothing.
          ...(parts.store ? { store: parts.store } : { folder: options.folder }),
          host: parts.host ?? detectHost({ channel: options.channel, locale: options.locale }),
          transport: parts.transport ?? new HttpTransport(options.fetch ? { fetch: options.fetch } : {}),
          ...(parts.clock ? { clock: parts.clock } : {}),
          ...(parts.wall ? { wall: parts.wall } : {}),
          ...(parts.random ? { random: parts.random } : {}),
          ...(parts.setTimer ? { setTimer: parts.setTimer } : {}),
        }
        client = (options.makeClient ?? ((given) => new SignalClient(given)))(clientOptions)
        client.addListener(() => this.emit())
      } catch (error) {
        // Reporting is never worth a failed start: without a client the app is exactly the app.
        console.warn('[usage] usage reporting could not be set up, and stays off', error)
        client = null
      }
    }
    this.client = client
  }

  /** Whether this build has reporting in it at all (see the top of this file). */
  get available(): boolean {
    return this.client !== null
  }

  /** Called with nothing whenever what `privacy()` answers may have changed. Returns what removes the listener. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.warn('[usage] a listener failed', error)
      }
    }
  }

  // --- lifecycle ---------------------------------------------------------------------------

  /** Once, after the app is ready: reads what was kept, opens the session, and sends what was left waiting. */
  start(): void {
    if (this.started) return
    this.started = true
    this.client?.start()
  }

  /** The computer goes to sleep: the time until `resume` is not time the app was used. */
  pause(): void {
    if (this.asleepSince === null) this.asleepSince = this.clock()
    this.client?.pause()
  }

  resume(): void {
    if (this.asleepSince !== null && this.set) this.set.startedAt += Math.max(0, this.clock() - this.asleepSince)
    this.asleepSince = null
    this.client?.resume()
  }

  /**
   * The app is quitting: ends the session and sends it, waiting for the answer for at most the client's bound.
   * Never rejects, and never takes longer than `QUIT_BOUND_MS + QUIT_GRACE_MS`, whatever the client does: the
   * quit is held for this and must go on. A summary the bound cut off is on the disk and goes at the next start.
   * Without a client it is done at once.
   */
  async finish(): Promise<void> {
    if (this.finished || !this.client) return
    this.finished = true
    const client = this.client
    try {
      // A set that is still playing ends with the app: its length is what it played until now.
      this.endSet()
      await Promise.race([
        client.finish(QUIT_BOUND_MS),
        new Promise<void>((resolve) => this.setTimer(resolve, QUIT_BOUND_MS + QUIT_GRACE_MS)),
      ])
    } catch (error) {
      console.warn('[usage] the last summary could not be handed over', error)
    }
  }

  // --- what the question and Settings › Privacy read and do --------------------------------------

  privacy(): UsagePrivacy {
    const client = this.client
    const copy = Object.fromEntries(USAGE_COPY_KEYS.map((key) => [key, client ? client.copy(key) : copyOf(key)])) as Record<UsageCopyKey, string>
    const preview = client?.previewNextPayload() ?? null
    return {
      available: client !== null,
      state: client?.state() ?? 'DISABLED',
      needsConsent: client?.needsConsent() ?? false,
      sharing: client?.hasConsent() ?? false,
      copy,
      policyUrl: client ? client.policyUrl() : CATALOG.consent.policy_url,
      preview: preview ? { rows: preview.rows.map(([name, value]): [string, string] => [String(name), String(value)]), hex: preview.hex, bytes: preview.bytes } : null,
      lastSent: client?.lastSent() ?? [],
    }
  }

  /** The person's answer, or the switch in Settings › Privacy. */
  setConsent(share: boolean): void {
    // The client tells its listeners; with no client nothing changed, and those waiting are told so all the same.
    if (this.client) this.client.setConsent(share)
    else this.emit()
  }

  /** "Reset local stats": what the client keeps on this computer goes; the person's answer stays. */
  resetLocal(): void {
    if (this.client) this.client.resetLocal()
    else this.emit()
  }

  /** Settings › Privacy was opened. */
  privacyOpened(): void {
    this.client?.privacyOpened()
  }

  // --- recording ---------------------------------------------------------------------------

  /**
   * One thing the window says happened. `event` comes over IPC and is checked here: anything that is not exactly a
   * name of `USAGE_EVENTS` is refused, in every build, with a client or without.
   */
  record(event: unknown): void {
    if (typeof event !== 'string' || !(USAGE_EVENTS as readonly string[]).includes(event)) {
      throw new ValidationError(`event must be one of the usage events (${USAGE_EVENTS.length} names in src/shared/usage.ts)`)
    }
    this.applyEvent(event as UsageEvent)
  }

  /** One thing the main process saw for itself. */
  note(fact: MainFact): void {
    const client = this.client
    if (!client) return
    switch (fact) {
      case 'window-up':
        // The core ladder's "menu": the app is up and waiting for the person.
        return client.milestone(MS.MENU)
      case 'import':
        return client.count(M.FEATURES, 1, L.FEATURES_IMPORT)
      case 'import-failed':
        return client.count(M.FAILURES, 1, L.FAILURES_IMPORT)
      case 'analysis-failed':
        return client.count(M.FAILURES, 1, L.FAILURES_ANALYSIS)
      case 'library-full':
        return client.count(M.DEMO_LIMIT, 1, L.DEMO_LIMIT_LIBRARY_FULL)
    }
  }

  /** What each event is counted as: the whole list, and the only place the window's words become numbers. */
  private applyEvent(event: UsageEvent): void {
    const client = this.client
    if (!client) return
    if (has(SCREEN_NODES, event)) return client.node(SCREEN_NODES[event])
    if (has(TUTORIAL_MILESTONES, event)) return client.milestone(TUTORIAL_MILESTONES[event])
    if (has(FEATURE_LABELS, event)) return client.count(M.FEATURES, 1, FEATURE_LABELS[event])
    switch (event) {
      case 'first-input':
        // Once a run: the client makes the core ladder's "first input" of it, and notes what the app is used with.
        if (this.firstInputSeen) return
        this.firstInputSeen = true
        return client.input(INPUT.KBM)
      case 'set-started':
        // A set already counted as playing was never reported stopped (the window was reloaded, say): close it first.
        this.endSet()
        this.set = { startedAt: this.clock(), transitions: 0 }
        client.count(M.FEATURES, 1, L.FEATURES_SET_STARTED)
        // The core loop of this app is a set: starting one is the loop's start.
        return client.milestone(MS.CORE_LOOP_START)
      case 'transition-played':
        // Outside a set there is no transition to have played.
        if (!this.set) return
        this.set.transitions += 1
        client.count(M.TRANSITIONS, 1)
        // The loop is complete when the app has done the thing it is for, once: the set's first transition has played.
        if (this.set.transitions === 1) client.milestone(MS.CORE_LOOP_COMPLETE)
        return
      case 'set-stopped':
        // Stop was pressed while a set played. Outside a set there is nothing to have stopped.
        if (!this.set) return
        this.endSet()
        client.count(M.FEATURES, 1, L.FEATURES_SET_STOPPED)
        // Back where the app waits for the person, after the counts above: the client sends the play so far from here.
        return client.milestone(MS.MENU)
      case 'set-ended':
        // Told after every set. One that Stop ended is closed already (above), and this is then nothing. One that
        // ended another way (it could not go on, or another was started over it) has its length counted here, and
        // the Stop button is not.
        if (!this.set) return
        this.endSet()
        return client.milestone(MS.MENU)
      case 'demo-crate-added':
        client.count(M.FEATURES, 1, L.FEATURES_DEMO_CRATE)
        client.milestone(MS.GETTING_STARTED_DEMO_CRATE_ADDED)
        // The client keeps a trait only on the install's first day; any later day it leaves it as it is.
        return client.setTrait(T.STARTED_WITH_DEMO_CRATE)
      case 'full-version-opened':
        return client.count(M.DEMO_LIMIT, 1, L.DEMO_LIMIT_FULL_VERSION_OPENED)
      case 'audio-output-lost':
        return client.count(M.FAILURES, 1, L.FAILURES_AUDIO_OUTPUT)
    }
  }

  /** Puts the length of the set that was playing in its histogram, in whole seconds, and forgets the set. */
  private endSet(): void {
    const set = this.set
    if (!set || !this.client) return
    this.set = null
    // Asleep right now: the set's clock stopped when the computer did.
    const until = this.asleepSince ?? this.clock()
    this.client.observe(M.SET_LENGTH, Math.max(0, Math.floor(until - set.startedAt)))
  }
}

/** Reporting that is switched off whatever the build: for code that needs one and has no app around it (tests). */
export const noUsageReporting = (): UsageReporting => new UsageReporting({ packaged: false, key: '', channel: '', build: '', folder: '', locale: 'en' })
