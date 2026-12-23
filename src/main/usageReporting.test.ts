/**
 * Usage reporting, with Signal's real client inside it and nothing real around it: the store is in memory, the
 * transport only writes down what it was asked to carry, and the host is made by hand. No test here constructs a
 * client that could reach the disk or the network; a `folder` is given because the options ask for one, and the
 * store handed in takes its place.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { USAGE_COPY_KEYS, USAGE_EVENTS, USAGE_SCREENS, isUsageEvent, screenEvent, type UsageEvent } from '@shared/usage'
import { MemoryStore, QUIT_BOUND_MS, SignalClient, type SignalClientOptions, type SignalHost, type SignalResponse, type SignalTransport } from '../../vendor/signal/signal.mjs'
import * as catalog from './signal/catalog.mjs'
import { QUIT_GRACE_MS, UsageReporting, isImportFailure, noUsageReporting, wantsClient, type MainFact, type UsageReportingOptions } from './usageReporting'
import { ValidationError } from './validate'

const HOST: SignalHost = { platform: 1, cores: 8, memoryBytes: 16 * 1024 ** 3, locale: 'en-US', channel: 'direct', killed: false }
const WALL = { unix: 1_800_000_000, year: 2027, month: 1, day: 15 }

/** A transport that carries nothing anywhere: it writes down what it was asked, and answers as told. */
class FakeTransport implements SignalTransport {
  posts: { url: string; key: string; contentType: string; bytes: number }[] = []
  gets: string[] = []
  /** Null: the request never comes back, as on a network that swallows it. */
  answer: SignalResponse | null = { status: 204, retryAfter: 0 }

  get requests(): number {
    return this.posts.length + this.gets.length
  }

  post(url: string, key: string, contentType: string, body: Uint8Array): Promise<SignalResponse> {
    this.posts.push({ url, key, contentType, bytes: body.length })
    return this.answer ? Promise.resolve(this.answer) : new Promise(() => undefined)
  }

  get(url: string): Promise<SignalResponse> {
    this.gets.push(url)
    return this.answer ? Promise.resolve({ status: 200, retryAfter: 0, body: { projected: true } }) : new Promise(() => undefined)
  }
}

interface Rig {
  reporting: UsageReporting
  store: MemoryStore
  transport: FakeTransport
  /** Moves the clock a set's length is measured with, in seconds. */
  advance(seconds: number): void
  /** A second run of the app on the same computer: the same store, a new process. */
  again(overrides?: Partial<UsageReportingOptions>): UsageReporting
}

function rig(overrides: Partial<UsageReportingOptions> = {}, parts: { host?: SignalHost; store?: MemoryStore; transport?: FakeTransport } = {}): Rig {
  const store = parts.store ?? new MemoryStore()
  const transport = parts.transport ?? new FakeTransport()
  let now = 1000
  const make = (extra: Partial<UsageReportingOptions> = {}): UsageReporting =>
    new UsageReporting({
      packaged: true,
      key: 'xj-selector.testkey',
      channel: 'direct',
      build: '9.9.9',
      // Never used: the store below takes its place. Named so that a mistake here would be seen at once on a disk.
      folder: join('Z:', 'never', 'written'),
      locale: 'en-US',
      clock: () => now,
      client: { store, transport, host: parts.host ?? HOST, wall: () => WALL, clock: () => now },
      ...overrides,
      ...extra,
    })
  return { reporting: make(), store, transport, advance: (seconds) => void (now += seconds), again: make }
}

/** The readable rows of the next summary, by name. */
const rowsOf = (reporting: UsageReporting): Record<string, string> => Object.fromEntries(reporting.privacy().preview?.rows ?? [])

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('whether a build reports at all', () => {
  it('needs a packaged app, a key, and not a self-test', () => {
    expect(wantsClient({ packaged: true, key: 'k' })).toBe(true)
    expect(wantsClient({ packaged: false, key: 'k' })).toBe(false)
    expect(wantsClient({ packaged: true, key: '' })).toBe(false)
    expect(wantsClient({ packaged: true, key: '   ' })).toBe(false)
    expect(wantsClient({ packaged: true, key: 'k', smoke: true })).toBe(false)
  })

  it.each([
    ['run from a checkout', { packaged: false }],
    ['built without a key', { key: '' }],
    ['a self-test run', { smoke: true }],
  ] as const)('%s: no client is made, nothing is asked, and nothing can be counted', async (_name, overrides) => {
    const makeClient = vi.fn((options: SignalClientOptions) => new SignalClient(options))
    const { reporting, store, transport } = rig({ ...overrides, makeClient })
    reporting.start()

    expect(makeClient).not.toHaveBeenCalled()
    expect(reporting.available).toBe(false)
    const privacy = reporting.privacy()
    expect(privacy).toMatchObject({ available: false, state: 'DISABLED', needsConsent: false, sharing: false, preview: null, lastSent: [] })
    // The words are there all the same: Settings says what the switch would be, and that this build has none.
    expect(privacy.copy.privacy_title).toBe('Privacy')
    expect(privacy.policyUrl).toBe('https://xjmusic.com/privacy#selector')

    // Everything is a no-op: a yes included.
    for (const event of USAGE_EVENTS) reporting.record(event)
    for (const fact of ['window-up', 'import', 'import-failed', 'analysis-failed', 'library-full'] as const) reporting.note(fact)
    reporting.setConsent(true)
    reporting.resetLocal()
    reporting.privacyOpened()
    reporting.pause()
    reporting.resume()
    await reporting.finish()
    expect(reporting.privacy()).toMatchObject({ available: false, needsConsent: false, sharing: false, preview: null })
    expect(store.writes).toBe(0)
    expect(store.isEmpty()).toBe(true)
    expect(transport.requests).toBe(0)
  })

  it('is off in the reporting handed to code that has no app around it', () => {
    expect(noUsageReporting().available).toBe(false)
  })

  it('stays off, and asks nothing, where the computer says so (a kill switch)', async () => {
    const { reporting, store, transport } = rig({}, { host: { ...HOST, killed: true } })
    reporting.start()
    expect(reporting.privacy()).toMatchObject({ available: true, state: 'DISABLED', needsConsent: false, sharing: false, preview: null })
    reporting.record('set-started')
    reporting.setConsent(true)
    await reporting.finish()
    expect(reporting.privacy().state).toBe('DISABLED')
    expect(store.writes).toBe(0)
    expect(transport.requests).toBe(0)
  })

  it('tells those listening that a switch was pressed even where there is nothing to switch', () => {
    const { reporting } = rig({ packaged: false })
    const changed = vi.fn()
    reporting.onChanged(changed)
    reporting.setConsent(true)
    reporting.resetLocal()
    expect(changed).toHaveBeenCalledTimes(2)
  })
})

describe('before the person has answered', () => {
  it('counts in memory only: nothing is written and nothing is requested, whatever happens in the app', async () => {
    const { reporting, store, transport, advance } = rig()
    reporting.start()
    expect(reporting.privacy()).toMatchObject({ available: true, state: 'AWAITING_CONSENT', needsConsent: true, sharing: false })

    reporting.note('window-up')
    for (const event of USAGE_EVENTS) {
      advance(30)
      reporting.record(event)
    }
    for (const fact of ['import', 'import-failed', 'analysis-failed', 'library-full'] as const) reporting.note(fact)
    reporting.privacyOpened()
    reporting.pause()
    reporting.resume()
    reporting.resetLocal()

    // It is counted, so "What exactly is sent?" has something true to show...
    expect(reporting.privacy().preview?.rows.length).toBeGreaterThan(8)
    // ...and none of it has touched the disk or the network.
    expect(store.writes).toBe(0)
    expect(store.isEmpty()).toBe(true)
    expect(transport.requests).toBe(0)

    // Never answered: quitting throws the session away. Still nothing written, nothing sent.
    await reporting.finish()
    expect(store.writes).toBe(0)
    expect(store.isEmpty()).toBe(true)
    expect(transport.requests).toBe(0)
  })

  it('asks again at the next launch, because no answer was kept', async () => {
    const first = rig()
    first.reporting.start()
    await first.reporting.finish()
    const second = first.again()
    second.start()
    expect(second.privacy()).toMatchObject({ state: 'AWAITING_CONSENT', needsConsent: true })
  })

  it('gives the question its words, with the app named in them', () => {
    const { reporting } = rig()
    reporting.start()
    const { copy, policyUrl } = reporting.privacy()
    expect(Object.keys(copy).sort()).toEqual([...USAGE_COPY_KEYS].sort())
    expect(copy.prompt_title).toBe('Help improve XJ Selector?')
    expect(copy.prompt_yes).toBe('Yes, share')
    expect(copy.prompt_no).toBe('No thanks')
    expect(copy.prompt_body).toMatch(/Nothing is sent unless you say yes\./)
    // No key is ever shown in place of its line.
    for (const key of USAGE_COPY_KEYS) expect(copy[key]).not.toBe(key)
    expect(policyUrl).toBe('https://xjmusic.com/privacy#selector')
  })
})

describe('a no', () => {
  it('writes the answer and nothing else, sends nothing, and is never asked again', async () => {
    const { reporting, store, transport, again } = rig()
    reporting.start()
    reporting.record('set-started')
    const changed = vi.fn()
    reporting.onChanged(changed)

    reporting.setConsent(false)

    expect(changed).toHaveBeenCalledTimes(1)
    expect(reporting.privacy()).toMatchObject({ state: 'PAUSED', needsConsent: false, sharing: false, preview: null, lastSent: [] })
    // The one thing on the disk is the no itself.
    expect(store.loadState()).toEqual({ consent: 'no', consent_version: 1 })
    expect(store.loadSpool()).toEqual([])
    expect(store.writes).toBe(1)

    // Nothing is counted from here on, and quitting sends nothing.
    reporting.record('transition-played')
    reporting.record('set-stopped')
    await reporting.finish()
    expect(reporting.privacy().preview).toBeNull()
    expect(store.writes).toBe(1)
    expect(transport.requests).toBe(0)

    const next = again()
    next.start()
    expect(next.privacy()).toMatchObject({ state: 'PAUSED', needsConsent: false, sharing: false })
    await next.finish()
    expect(store.loadState()).toEqual({ consent: 'no', consent_version: 1 })
    expect(transport.requests).toBe(0)
  })
})

describe('a yes', () => {
  it('sends one summary when the app quits, to Signal, with the stream key and nothing else', async () => {
    const { reporting, store, transport } = rig()
    reporting.start()
    reporting.record('screen-library')
    reporting.setConsent(true)
    expect(reporting.privacy()).toMatchObject({ state: 'ACTIVE', needsConsent: false, sharing: true })
    // The answer is kept; nothing has left yet.
    expect(store.loadState()).toMatchObject({ consent: 'yes', consent_version: 1 })
    expect(transport.requests).toBe(0)

    await reporting.finish()

    expect(transport.gets).toEqual([])
    expect(transport.posts).toHaveLength(1)
    expect(transport.posts[0]).toMatchObject({ url: 'https://in.signal.outright.io/v1/s', key: 'xj-selector.testkey', contentType: 'application/octet-stream' })
    // A few dozen bytes: numbers, in a fixed layout.
    expect(transport.posts[0].bytes).toBeGreaterThan(20)
    expect(transport.posts[0].bytes).toBeLessThan(256)
    expect(reporting.privacy().lastSent).toHaveLength(1)
    expect(reporting.privacy().lastSent[0]).toMatch(/^[0-9a-f]+$/)
  })

  it('is remembered: the next launch counts and sends without asking', async () => {
    const first = rig()
    first.reporting.start()
    first.reporting.setConsent(true)
    await first.reporting.finish()
    const second = first.again()
    second.start()
    expect(second.privacy()).toMatchObject({ state: 'ACTIVE', needsConsent: false, sharing: true })
    expect(second.privacy().lastSent).toHaveLength(1)
  })

  it('can be taken back: switching it off drops what was counted and what was waiting, and sends nothing more', async () => {
    const { reporting, store, transport } = rig()
    reporting.start()
    reporting.setConsent(true)
    reporting.record('set-started')
    reporting.setConsent(false)
    expect(reporting.privacy()).toMatchObject({ state: 'PAUSED', sharing: false, preview: null })
    expect(store.loadState()).toEqual({ consent: 'no', consent_version: 1 })
    await reporting.finish()
    expect(transport.posts).toEqual([])
  })

  it('"Reset local stats" forgets what was sent and keeps the answer', async () => {
    const first = rig()
    first.reporting.start()
    first.reporting.setConsent(true)
    await first.reporting.finish()
    const second = first.again()
    second.start()
    expect(second.privacy().lastSent).toHaveLength(1)
    second.resetLocal()
    expect(second.privacy()).toMatchObject({ state: 'ACTIVE', sharing: true, lastSent: [] })
    expect(first.store.loadState()).toMatchObject({ consent: 'yes' })
  })
})

describe('what each thing is counted as', () => {
  /** A client that is counting (not yet answered: memory only), with the window up. */
  function counting(): Rig {
    const made = rig()
    made.reporting.start()
    return made
  }

  it('a move between screens is a step on the path, and the last screen is where the session ended', () => {
    const { reporting } = counting()
    for (const screen of USAGE_SCREENS) reporting.record(screenEvent(screen))
    const rows = rowsOf(reporting)
    expect(rows.screens).toBe('welcome → library ×1, library → prepare ×1, prepare → perform ×1, perform → connections ×1, connections → settings ×1')
    expect(rows['exit node']).toBe('settings')
  })

  it.each(USAGE_SCREENS.map((screen) => [screen] as const))('the %s screen is its own node', (screen) => {
    const { reporting } = counting()
    reporting.record(screenEvent(screen))
    expect(rowsOf(reporting)['exit node']).toBe(screen)
  })

  it('the first key or click is the core ladder\'s first input, with a mouse and keyboard, once', () => {
    const { reporting } = counting()
    expect(rowsOf(reporting)['core milestones']).toBe('boot, quit clean')
    reporting.record('first-input')
    reporting.record('first-input')
    const rows = rowsOf(reporting)
    expect(rows['core milestones']).toBe('boot, first input, quit clean')
    expect(rows['input device']).toBe('kbm ×1')
  })

  it('the window coming up is the core ladder\'s menu', () => {
    const { reporting } = counting()
    reporting.note('window-up')
    expect(rowsOf(reporting)['core milestones']).toBe('boot, menu, quit clean')
  })

  it('a set is the core loop: started, complete at its first transition, and back at the menu when it stops', () => {
    const { reporting, advance } = counting()
    reporting.record('set-started')
    let rows = rowsOf(reporting)
    expect(rows.features).toBe('set started ×1')
    expect(rows['core milestones']).toBe('boot, core loop start, quit clean')
    expect(rows.transitions).toBeUndefined()

    advance(200)
    reporting.record('transition-played')
    rows = rowsOf(reporting)
    expect(rows.transitions).toBe('1')
    expect(rows['core milestones']).toBe('boot, core loop start, core loop complete, quit clean')

    advance(200)
    reporting.record('transition-played')
    reporting.record('transition-played')
    expect(rowsOf(reporting).transitions).toBe('3')

    advance(200)
    reporting.record('set-stopped')
    rows = rowsOf(reporting)
    expect(rows.features).toBe('set started ×1, set stopped ×1')
    expect(rows['core milestones']).toBe('boot, menu, core loop start, core loop complete, quit clean')
    // 600 seconds, as one of the histogram's ranges: never the number itself.
    expect(rows['set length']).toMatch(/^bucket \d+ ×1$/)
    expect(rows['session outcome']).toBe('played ×1')
  })

  it('every set of a run is counted, and each one\'s first transition completes a loop of its own', () => {
    const { reporting, advance } = counting()
    for (let i = 0; i < 3; i++) {
      reporting.record('set-started')
      advance(300)
      reporting.record('transition-played')
      reporting.record('set-stopped')
    }
    const rows = rowsOf(reporting)
    expect(rows.features).toBe('set started ×3, set stopped ×3')
    expect(rows.transitions).toBe('3')
    // Three loops completed: Signal's own rule calls that a deep session. Not said here; worked out by the core.
    expect(rows['session outcome']).toBe('deep ×1')
  })

  it('a transition or a stop with no set playing is not counted: the window cannot make one up', () => {
    const { reporting } = counting()
    reporting.record('transition-played')
    reporting.record('set-stopped')
    reporting.record('set-ended')
    const rows = rowsOf(reporting)
    expect(rows.transitions).toBeUndefined()
    expect(rows.features).toBeUndefined()
    expect(rows['set length']).toBeUndefined()
    expect(rows['core milestones']).toBe('boot, quit clean')
  })

  it('a set that could not go on has its length counted, but the Stop button was not pressed', () => {
    const { reporting, advance } = counting()
    reporting.record('set-started')
    advance(90)
    reporting.record('set-ended')
    const rows = rowsOf(reporting)
    expect(rows.features).toBe('set started ×1')
    expect(rows['set length']).toMatch(/^bucket \d+ ×1$/)
    expect(rows['core milestones']).toBe('boot, menu, core loop start, quit clean')
  })

  it('the window says "ended" after every set: after a Stop it changes nothing, so no set is counted twice', () => {
    let client: SignalClient | undefined
    const { reporting, advance } = rig({ makeClient: (options) => (client = new SignalClient(options)) })
    reporting.start()
    const observe = vi.spyOn(client as SignalClient, 'observe')
    reporting.record('set-started')
    advance(120)
    reporting.record('set-stopped')
    const afterStop = JSON.stringify(rowsOf(reporting))
    reporting.record('set-ended')
    expect(JSON.stringify(rowsOf(reporting))).toBe(afterStop)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(rowsOf(reporting).features).toBe('set started ×1, set stopped ×1')
  })

  it('measures a set with its own clock, in whole seconds, and leaves out the time the computer slept', () => {
    const observed = (run: (made: Rig) => void): number => {
      let client: SignalClient | undefined
      const made = rig({ makeClient: (options) => (client = new SignalClient(options)) })
      made.reporting.start()
      const observe = vi.spyOn(client as SignalClient, 'observe')
      run(made)
      expect(observe).toHaveBeenCalledTimes(1)
      expect(observe.mock.calls[0][0]).toBe(catalog.M.SET_LENGTH)
      return observe.mock.calls[0][1]
    }
    expect(
      observed(({ reporting, advance }) => {
        reporting.record('set-started')
        advance(754.9)
        reporting.record('set-stopped')
      }),
    ).toBe(754)
    // An hour asleep in the middle of a set is not an hour of the set.
    expect(
      observed(({ reporting, advance }) => {
        reporting.record('set-started')
        advance(100)
        reporting.pause()
        advance(3600)
        reporting.resume()
        advance(60)
        reporting.record('set-stopped')
      }),
    ).toBe(160)
    // Closed while asleep (the lid shut, then the app quit on waking is the same as): the clock stopped with the computer.
    expect(
      observed(({ reporting, advance }) => {
        reporting.record('set-started')
        advance(100)
        reporting.pause()
        advance(3600)
        reporting.record('set-stopped')
      }),
    ).toBe(100)
  })

  it('quitting with a set still playing ends the set there', async () => {
    let client: SignalClient | undefined
    const { reporting, advance } = rig({ makeClient: (options) => (client = new SignalClient(options)) })
    reporting.start()
    reporting.setConsent(true)
    const observe = vi.spyOn(client as SignalClient, 'observe')
    reporting.record('set-started')
    advance(42)
    await reporting.finish()
    expect(observe).toHaveBeenCalledWith(catalog.M.SET_LENGTH, 42)
  })

  /** Every event that is one count of one label, or one milestone: the row it shows up in, and what the row then says. */
  const SIMPLE: Partial<Record<UsageEvent, [row: string, says: string]>> = {
    reroll: ['features', 'reroll ×1'],
    'manual-pick': ['features', 'manual pick ×1'],
    'record-confirmed': ['features', 'record confirmed ×1'],
    'suggestions-accepted': ['features', 'suggestions accepted ×1'],
    'tutorial-music-imported': ['getting started', 'music imported'],
    'tutorial-record-prepared': ['getting started', 'record prepared'],
    'tutorial-three-prepared': ['getting started', 'three prepared'],
    'tutorial-set-started': ['getting started', 'set started'],
    'tutorial-first-transition': ['getting started', 'first transition'],
    'full-version-opened': ['demo limit', 'full version opened ×1'],
    'audio-output-lost': ['failures', 'audio output ×1'],
  }

  it.each(Object.entries(SIMPLE) as [UsageEvent, [string, string]][])('%s', (event, [row, says]) => {
    const { reporting } = counting()
    const before = rowsOf(reporting)
    reporting.record(event)
    const after = rowsOf(reporting)
    expect(after[row]).toBe(says)
    // And that row is all it changed (the seconds the session has lasted aside).
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (name !== row && name !== 'playtime s' && name !== 'session length') expect(after[name], name).toBe(before[name])
    }
  })

  it('the Demo Crate is a feature used, a step of getting started, and the install\'s one trait', () => {
    const { reporting } = counting()
    expect(rowsOf(reporting).traits).toBe('none')
    reporting.record('demo-crate-added')
    const rows = rowsOf(reporting)
    expect(rows.features).toBe('demo crate ×1')
    expect(rows['getting started']).toBe('demo crate added')
    expect(rows.traits).toBe('started with demo crate')
  })

  const FACTS: Record<MainFact, [row: string, says: string]> = {
    'window-up': ['core milestones', 'boot, menu, quit clean'],
    import: ['features', 'import ×1'],
    'import-failed': ['failures', 'import ×1'],
    'analysis-failed': ['failures', 'analysis ×1'],
    'library-full': ['demo limit', 'library full ×1'],
  }

  it.each(Object.entries(FACTS) as [MainFact, [string, string]][])('what the main process sees for itself: %s', (fact, [row, says]) => {
    const { reporting } = counting()
    reporting.note(fact)
    expect(rowsOf(reporting)[row]).toBe(says)
  })

  it('has an answer for every event there is: none is accepted and then dropped', () => {
    // Each event, alone or after the set it belongs to, changes what would be sent.
    const needsSet: readonly UsageEvent[] = ['transition-played', 'set-stopped', 'set-ended']
    for (const event of USAGE_EVENTS) {
      const { reporting, advance } = counting()
      if (needsSet.includes(event)) reporting.record('set-started')
      // 'screen-…' alone is the exit node; a path needs somewhere to come from.
      const before = JSON.stringify(rowsOf(reporting))
      advance(5)
      reporting.record(event)
      expect(JSON.stringify(rowsOf(reporting)), event).not.toBe(before)
    }
  })

  it('says which import skips are failures: a file that could not be taken, never one that was merely left out', () => {
    for (const reason of ['damaged', 'unsupported', 'unreadable', 'empty']) expect(isImportFailure(reason), reason).toBe(true)
    for (const reason of ['duplicate', 'not-audio', 'too-large', 'too-many', 'cancelled', 'demo-limit', '']) expect(isImportFailure(reason), reason).toBe(false)
  })
})

describe('what the window may say', () => {
  it('is a name from the closed list and nothing else', () => {
    for (const event of USAGE_EVENTS) expect(isUsageEvent(event)).toBe(true)
    for (const value of ['', 'reroll ', 'Reroll', 'screen-nowhere', 'set-length', 42, null, undefined, {}, ['reroll'], true]) expect(isUsageEvent(value)).toBe(false)
    // No event carries anything: the names have no place for a value, a title or a path.
    for (const event of USAGE_EVENTS) expect(event).toMatch(/^[a-z]+(-[a-z]+)*$/)
    expect(new Set(USAGE_EVENTS).size).toBe(USAGE_EVENTS.length)
  })

  it.each([
    ['a name that is not on the list', 'screen-nowhere'],
    ['a name with something added', 'reroll:My Favourite Track.mp3'],
    ['a path', 'C:\\Users\\dj\\Music\\secret.wav'],
    ['a number', 600],
    ['an object', { event: 'reroll', title: 'x' }],
    ['a list', ['reroll']],
    ['nothing', undefined],
  ])('refuses %s, and counts nothing for it', (_name, value) => {
    const { reporting } = rig()
    reporting.start()
    const before = JSON.stringify(rowsOf(reporting))
    expect(() => reporting.record(value)).toThrow(ValidationError)
    expect(JSON.stringify(rowsOf(reporting))).toBe(before)
  })

  it('refuses the same in a build with no client, so the window is held to the list everywhere', () => {
    const { reporting } = rig({ packaged: false })
    expect(() => reporting.record('screen-nowhere')).toThrow(ValidationError)
    expect(() => reporting.record(7)).toThrow(/usage events/)
    expect(() => reporting.record('reroll')).not.toThrow()
  })

  it('cannot put a word of its own into what is sent: the rows are the catalog\'s names and numbers', () => {
    const { reporting, advance } = rig()
    reporting.start()
    for (const event of USAGE_EVENTS) {
      advance(11)
      reporting.record(event)
    }
    const names = new Set(catalog.CATALOG.wire.metrics.map((metric) => metric.name.replace(/_/g, ' ')))
    const header = ['flags', 'day', 'install age', 'channel', 'platform', 'device class', 'language', 'traits']
    for (const [name, value] of reporting.privacy().preview?.rows ?? []) {
      expect(header.includes(name) || names.has(name), name).toBe(true)
      // Words of the catalog, digits, and the few marks the rows are written with.
      expect(value, name).toMatch(/^[a-z0-9 ,×→-]+$/)
    }
  })
})

describe('sleep and quit', () => {
  it('hands sleep and waking to the client', () => {
    let client: SignalClient | undefined
    const { reporting } = rig({ makeClient: (options) => (client = new SignalClient(options)) })
    reporting.start()
    const pause = vi.spyOn(client as SignalClient, 'pause')
    const resume = vi.spyOn(client as SignalClient, 'resume')
    reporting.pause()
    reporting.resume()
    expect(pause).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('starts the client once, however many times it is asked', () => {
    let client: SignalClient | undefined
    const { reporting } = rig({ makeClient: (options) => (client = new SignalClient(options)) })
    const start = vi.spyOn(client as SignalClient, 'start')
    reporting.start()
    reporting.start()
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('never holds the quit past the bound when the network swallows the request', async () => {
    vi.useFakeTimers()
    const { reporting, store, transport } = rig()
    reporting.start()
    reporting.setConsent(true)
    transport.answer = null

    let done = false
    void reporting.finish().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(QUIT_BOUND_MS - 1)
    expect(transport.posts).toHaveLength(1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    // What the bound cut off is on the disk, and goes at the next start.
    expect(store.loadSpool()).toHaveLength(1)
  })

  it('does not wait at all when the answer comes at once, or when there is nothing to send', async () => {
    vi.useFakeTimers()
    const answered = rig()
    answered.reporting.start()
    answered.reporting.setConsent(true)
    let done = false
    void answered.reporting.finish().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)

    const unanswered = rig()
    unanswered.reporting.start()
    done = false
    void unanswered.reporting.finish().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)
  })

  it('goes on without the client if the client itself never comes back', async () => {
    vi.useFakeTimers()
    const stuck = (options: SignalClientOptions): SignalClient => {
      const client = new SignalClient(options)
      vi.spyOn(client, 'finish').mockImplementation(() => new Promise<void>(() => undefined))
      return client
    }
    const { reporting } = rig({ makeClient: stuck })
    reporting.start()
    let done = false
    void reporting.finish().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(QUIT_BOUND_MS + QUIT_GRACE_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
  })

  it('goes on if the client throws', async () => {
    const broken = (options: SignalClientOptions): SignalClient => {
      const client = new SignalClient(options)
      vi.spyOn(client, 'finish').mockImplementation(() => Promise.reject(new Error('broken')))
      return client
    }
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { reporting } = rig({ makeClient: broken })
    reporting.start()
    await expect(reporting.finish()).resolves.toBeUndefined()
  })

  it('finishes once: a second quit attempt has nothing left to send or wait for', async () => {
    const { reporting, transport } = rig()
    reporting.start()
    reporting.setConsent(true)
    await reporting.finish()
    await reporting.finish()
    expect(transport.posts).toHaveLength(1)
  })

  it('is no reason for the app not to start: a client that cannot be made leaves reporting off', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { reporting } = rig({
      makeClient: () => {
        throw new Error('no client today')
      },
    })
    reporting.start()
    expect(reporting.available).toBe(false)
    expect(() => reporting.record('reroll')).not.toThrow()
  })
})

describe('the generated catalog and the names the app reads from it', () => {
  const ROOT = join(__dirname, '..', '..')
  const declared = readFileSync(join(__dirname, 'signal', 'catalog.d.mts'), 'utf8')

  /** The names catalog.d.mts declares inside `export declare const <name>: Readonly<{ … }>`. */
  const namesIn = (constant: string): string[] => {
    const block = new RegExp(`export declare const ${constant}: Readonly<\\{([^}]*)\\}>`).exec(declared)
    if (!block) throw new Error(`catalog.d.mts declares no ${constant}`)
    return [...block[1].matchAll(/^\s*([A-Z0-9_]+): number$/gm)].map((match) => match[1])
  }

  it.each(['M', 'L', 'MS', 'N', 'T'] as const)('every name declared for %s is a number in the generated module', (constant) => {
    const names = namesIn(constant)
    expect(names.length).toBeGreaterThan(0)
    const generated = catalog[constant] as Record<string, unknown>
    for (const name of names) expect(typeof generated[name], `${constant}.${name}`).toBe('number')
  })

  it('is the catalog of this app\'s stream, generated from the folder beside it', () => {
    expect(catalog.STREAM).toBe('xj-selector')
    expect(catalog.CATALOG.stream).toBe('xj-selector')
    expect(catalog.CATALOG.name).toBe('XJ Selector')
    expect(catalog.CATALOG.consent).toMatchObject({ mode: 'opt_in', policy_url: 'https://xjmusic.com/privacy#selector' })
    // The folder it was generated from says the same: opt-in, the same stream, the same channels.
    const signal = (name: string): string => readFileSync(join(ROOT, '.signal', name), 'utf8')
    expect(signal('consent.yaml')).toMatch(/^mode: opt_in$/m)
    expect(signal('stream.yaml')).toMatch(/^streamId: xj-selector$/m)
    expect(signal('stream.yaml')).toContain(`channels: [${catalog.CATALOG.wire.channels.join(', ')}]`)
  })

  it('has the app\'s screens as its nodes, in the order the window names them', () => {
    expect(catalog.CATALOG.wire.nodes).toEqual([...USAGE_SCREENS])
    USAGE_SCREENS.forEach((screen, index) => expect((catalog.N as Record<string, number>)[screen.toUpperCase()]).toBe(index))
  })

  it('names every channel a build can be (src/main/usage.ts)', async () => {
    const { usageChannelOf } = await import('./usage')
    const { EDITIONS, STORES } = await import('@shared/edition')
    const channels = [...STORES, null].flatMap((store) => EDITIONS.map((edition) => usageChannelOf(store, edition)))
    expect([...channels].sort()).toEqual([...catalog.CATALOG.wire.channels].sort())
  })

  it.each([
    ['direct', 'direct'],
    ['direct_demo', 'direct_demo'],
    ['steam', 'steam'],
    ['steam_demo', 'steam_demo'],
    ['msstore_demo', 'msstore_demo'],
    ['macappstore', 'macappstore'],
  ])('a %s build is counted as the %s channel', (channel, shown) => {
    const { reporting } = rig({ channel }, { host: { ...HOST, channel } })
    reporting.start()
    expect(rowsOf(reporting).channel).toBe(shown)
  })
})
