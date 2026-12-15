import { describe, expect, it } from 'vitest'
import {
  MB,
  breakdownOf,
  consistentSamples,
  gateOf,
  helperIsolation,
  helperMetricOf,
  ledgerSummary,
  lockIns,
  metricOf,
  peakBetween,
  preparationEvents,
  processesSideBySide,
  quantile,
  renderGate,
  renderReport,
  steadyState,
  summarize,
} from './memory-report.mjs'

/** A probe sample with the renderer at `mb` MB private bytes and the given engine state. */
const at = (atMs, mb, engine = null, extra = {}) => ({
  atMs,
  renderer: { privateBytes: mb * MB, workingSetBytes: mb * MB + 1 },
  all: { privateBytes: mb * MB * 2, workingSetBytes: mb * MB * 2 },
  others: { GPU: { privateBytes: 50 * MB, workingSetBytes: 60 * MB } },
  engine,
  analysisDecodedBytes: 0,
  auditionBytes: 0,
  session: { status: 'playing' },
  screen: 'perform',
  ...extra,
})
const engine = ({ preparing = [], decks = [], prepared = [], blend = false } = {}) => ({ preparing, decks, prepared, blend, totals: {} })
const job = (recordId, stage, decodedBytes = 0, format = 'mp3') => ({ recordId, title: `Title ${recordId}`, format, stage, fileBytes: 0, decodedBytes })

describe('metricOf', () => {
  it('takes private bytes where the OS reports them, else the working set', () => {
    expect(metricOf(at(0, 300))).toBe(300 * MB)
    expect(metricOf({ renderer: { workingSetBytes: 5 } })).toBe(5)
    expect(metricOf({ renderer: null })).toBeUndefined()
  })
})

describe('quantile (nearest rank)', () => {
  it('gives the median and the 95th percentile of sorted values', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1)
    expect(quantile(values, 0.5)).toBe(50)
    expect(quantile(values, 0.95)).toBe(95)
    expect(quantile([7], 0.95)).toBe(7)
    expect(quantile([], 0.5)).toBeUndefined()
  })
})

describe('summarize', () => {
  it('weights the time above 500 MB by how long each sample stood', () => {
    const stats = summarize([at(0, 300), at(100, 600), at(400, 300), at(500, 300)])
    expect(stats.peak).toBe(600 * MB)
    expect(stats.peakAtMs).toBe(100)
    expect(stats.aboveMs).toBe(300)
    expect(stats.aboveShare).toBeCloseTo(0.6)
    expect(stats.maxGapMs).toBe(300)
  })

  it('does not read a stall in sampling as time spent at the stalled value', () => {
    const stats = summarize([at(0, 900), at(10_000, 300), at(11_000, 300)], { maxHoldMs: 1000 })
    expect(stats.aboveMs).toBe(1000)
    expect(stats.maxGapMs).toBe(10_000)
  })

  it('is null without samples of the app window', () => {
    expect(summarize([{ atMs: 0, renderer: null }])).toBeNull()
  })
})

describe('preparationEvents', () => {
  it('follows a preparation from its turn to its end, with the peak while it ran and the figure before it', () => {
    const samples = [
      at(0, 300, engine()),
      at(50, 300, engine({ preparing: [job('a', 'queued')] })),
      at(100, 320, engine({ preparing: [job('a', 'decoding')] })),
      at(150, 900, engine({ preparing: [job('a', 'decoding')], blend: true })),
      at(200, 500, engine({ preparing: [job('a', 'stretching', 230 * MB)] })),
      at(250, 450, engine()),
      at(2000, 999, engine()),
    ]
    const [event] = preparationEvents(samples, { tailMs: 100 })
    expect(event).toMatchObject({ recordId: 'a', format: 'mp3', startMs: 50, decodeStartMs: 100, endMs: 200, ran: true, blend: true, otherDecode: false, before: 300 * MB, floor: 300 * MB, peak: 900 * MB, decodedBytes: 230 * MB })
  })

  it('measures what a preparation added from the floor under its peak, below the spare it dropped to make room', () => {
    const samples = [
      at(0, 480, engine()),
      at(50, 480, engine({ preparing: [job('a', 'decoding')] })),
      at(100, 320, engine({ preparing: [job('a', 'decoding')] })),
      at(150, 1440, engine({ preparing: [job('a', 'decoding')] })),
      at(200, 200, engine({ preparing: [job('a', 'stretching')] })),
      at(250, 500, engine()),
    ]
    const [event] = preparationEvents(samples, { tailMs: 0 })
    expect(event.before).toBe(480 * MB)
    // The dip after the peak does not count: the floor is what the peak stood on.
    expect(event.floor).toBe(320 * MB)
    expect(event.peak - event.floor).toBe(1120 * MB)
  })

  it('tells two preparations of the same record apart, and marks one that never got its turn', () => {
    const samples = [
      at(0, 300, engine({ preparing: [job('a', 'queued')] })),
      at(50, 300, engine()),
      at(100, 300, engine({ preparing: [job('a', 'decoding')] })),
      at(150, 300, engine({ preparing: [job('a', 'stretching')] })),
    ]
    const events = preparationEvents(samples)
    expect(events.map((event) => [event.startMs, event.ran])).toEqual([
      [0, false],
      [100, true],
    ])
  })
})

describe('preparationEvents, overlapping decodes', () => {
  it('marks a preparation that shared its moment with the Prepare audition or another preparation', () => {
    const samples = [
      at(0, 300, engine({ preparing: [job('a', 'decoding')] }), { decodingElsewhere: { audition: true, analysis: false } }),
      at(50, 300, engine({ preparing: [job('a', 'stretching')] })),
      at(100, 300, engine({ preparing: [job('b', 'decoding')] })),
      at(150, 300, engine()),
    ]
    expect(preparationEvents(samples, { tailMs: 0 }).map((event) => [event.recordId, event.otherDecode])).toEqual([
      ['a', true],
      ['b', false],
    ])
  })
})

describe('breakdownOf', () => {
  it('lists what the engine holds and leaves the rest to Chromium', () => {
    const sample = at(
      0,
      1000,
      engine({
        decks: [{ recordId: 'a', bytes: 200 * MB, state: 'audible' }],
        prepared: [{ recordId: 'b', bytes: 150 * MB, waiting: false }],
        preparing: [{ ...job('c', 'decoding'), fileBytes: 20 * MB }],
      }),
      { analysisDecodedBytes: 10 * MB, auditionBytes: 5 * MB },
    )
    const parts = breakdownOf(sample)
    expect(parts.rows.map((row) => row.what)).toEqual(['Deck (audible)', 'Spare kept for a reroll back', 'Preparing (decoding, mp3)', 'Analysis: decoded record kept for grid nudges', 'Prepare audition'])
    expect(parts.accounted).toBe(385 * MB)
    expect(parts.rest).toBe(615 * MB)
  })
})

describe('steadyState', () => {
  it('reads only the samples in which nothing is decoded or prepared', () => {
    const decks = [{ recordId: 'a', bytes: 200 * MB, state: 'audible' }, { recordId: 'b', bytes: 190 * MB, state: 'scheduled' }]
    const steady = steadyState([
      at(0, 520, engine({ decks })),
      at(50, 1400, engine({ decks, preparing: [job('c', 'decoding')] })),
      at(100, 900, engine({ decks }), { decodingElsewhere: { audition: true, analysis: false } }),
      at(150, 540, engine({ decks })),
    ])
    expect(steady).toMatchObject({ count: 2, renderer: 520 * MB, deckBytes: 390 * MB, deckCount: 2, preparedBytes: 0, rest: 130 * MB })
  })
})

describe('peakBetween', () => {
  it('finds the highest sample inside the span only', () => {
    expect(peakBetween([at(0, 900), at(10, 400), at(20, 500), at(30, 800)], 5, 25).value).toBe(500 * MB)
    expect(peakBetween([at(0, 900)], 5, 25)).toBeUndefined()
  })
})

describe('renderReport', () => {
  it('says plainly which target was missed', () => {
    const samples = [at(0, 300, engine()), at(50, 800, engine({ preparing: [job('a', 'decoding', 0, 'm4a')] })), at(100, 300, engine()), at(150, 300, engine())]
    const report = renderReport({ title: 'test', date: '2026-12-14', setup: [['Machine', 'test']], samples, sessionStartMs: 0, sessionEndMs: 150, events: [], notes: [], idle: 250 * MB })
    expect(report).toContain('| median | 300 MB | ≤ 400 MB | met |')
    expect(report).toContain('| peak | 800 MB at 0:00 | ≤ 700 MB | **MISSED** |')
    expect(report).toContain('| m4a | 1 (1) | 500 MB | 500 MB | 800 MB | — |')
  })
})

describe('ledgerSummary', () => {
  const ledger = (usedMb, stats, extra = {}) => ({
    tier: 'low',
    forced: true,
    limitBytes: 827 * MB,
    systemMemoryBytes: 64 * 2 ** 30,
    usedBytes: usedMb * MB,
    peakBytes: 700 * MB,
    waiting: 0,
    stats: { admissions: 0, waits: 0, totalWaitMs: 0, longestWaitMs: 0, evictions: 0, overBudget: 0, platformDecodes: 0, ...stats },
    ...extra,
  })
  it('reports what admission control did during the session, not since the app started', () => {
    const samples = [
      at(0, 300, null, { ledger: ledger(100, { admissions: 4, waits: 1, totalWaitMs: 500, platformDecodes: 2 }) }),
      at(50, 300, null, { ledger: ledger(640, { admissions: 6, waits: 2, totalWaitMs: 1500, longestWaitMs: 1000, platformDecodes: 3 }, { waiting: 1 }) }),
      at(100, 300, null, { ledger: ledger(400, { admissions: 9, waits: 3, totalWaitMs: 4500, longestWaitMs: 3000, evictions: 1, platformDecodes: 5 }) }),
    ]
    expect(ledgerSummary(samples)).toMatchObject({ tier: 'low', forced: true, maxUsedBytes: 640 * MB, peakBytes: 700 * MB, admissions: 5, waits: 2, totalWaitMs: 4000, longestWaitMs: 3000, evictions: 1, platformDecodes: 3, waitingMax: 1 })
    const report = renderReport({ title: 't', date: 'd', setup: [], sessionStartMs: 0, sessionEndMs: 100, events: [], notes: [], samples })
    expect(report).toContain('## Audio-memory ledger')
    expect(report).toContain('| loads that waited | 2 (total 4.0 s, longest 3.0 s) |')
    expect(report).toContain('700 MB (within the limit)')
  })
  it('is null for samples from a build without the ledger', () => {
    expect(ledgerSummary([at(0, 300)])).toBeNull()
  })
})

describe('lockIns', () => {
  const session = (upcomingPlayId, locked, upcomingDeck) => ({ session: { status: 'playing', upcomingPlayId, locked, upcomingDeck } })
  it('takes the deck state at the first locked sample of each upcoming play', () => {
    const result = lockIns([
      at(0, 300, null, session('a', false, 'preparing')),
      at(10, 300, null, session('a', true, 'scheduled')),
      at(20, 300, null, session('a', true, 'preparing')),
      at(30, 300, null, session('b', true, 'preparing')),
      at(40, 300, null, session('c', true, 'ready')),
    ])
    expect(result.count).toBe(3)
    expect(result.ready).toBe(2)
    expect(result.late).toEqual([{ playId: 'b', atMs: 30, deck: 'preparing' }])
  })
})

describe('the decode helper (issue #16, step 4b)', () => {
  const helper = (mb, pids = [900]) => ({ helpers: { privateBytes: mb * MB, workingSetBytes: mb * MB, pids }, appPid: 100 })

  it('reports the app renderer, the helpers and the whole app side by side, the helper over the samples it existed in', () => {
    const samples = [at(0, 300, null, { appPid: 100, helpers: null }), at(50, 320, null, helper(600)), at(100, 310, null, helper(1200)), at(150, 300, null, { appPid: 100, helpers: null })]
    expect(helperMetricOf(samples[0])).toBeUndefined()
    expect(helperMetricOf(samples[2])).toBe(1200 * MB)
    const side = processesSideBySide(samples)
    expect(side.renderer).toMatchObject({ count: 4, median: 300 * MB, peak: 320 * MB })
    expect(side.helper).toMatchObject({ count: 2, median: 600 * MB, peak: 1200 * MB })
    expect(side.presentShare).toBe(0.5)
    expect(side.wholeApp.peak).toBe(640 * MB)
  })

  it('holds isolation only when a helper was seen and never in the app window process', () => {
    expect(helperIsolation([at(0, 300, null, { appPid: 100, helpers: null })])).toMatchObject({ helperSamples: 0, ok: false })
    const good = helperIsolation([at(0, 300, null, helper(500, [901])), at(50, 300, null, helper(500, [902]))])
    expect(good).toMatchObject({ helperSamples: 2, sharedSamples: 0, ok: true, appPids: [100] })
    expect(good.helperPids).toEqual([901, 902])
    expect(helperIsolation([at(0, 300, null, helper(500, [100]))])).toMatchObject({ sharedSamples: 1, ok: false })
    expect(helperIsolation([at(0, 300, null, { ...helper(500, [901]), sharedPid: true })])).toMatchObject({ ok: false })
  })

  it("gives each preparation the helper's peak over its span, and whether the engine prepared it in the helper", () => {
    const inHelper = (stage) => ({ ...job('r1', stage, 0, 'm4a'), inHelper: true })
    const samples = [
      at(0, 300, engine({ preparing: [inHelper('queued')] })),
      at(50, 300, engine({ preparing: [inHelper('decoding')] }), helper(900)),
      at(100, 310, engine({ preparing: [inHelper('stretching')] }), helper(1150)),
      at(150, 450, engine(), helper(60)),
    ]
    const [event] = preparationEvents(samples)
    expect(event).toMatchObject({ format: 'm4a', inHelper: true, helperPeak: 1150 * MB, peak: 450 * MB })
    const report = renderReport({ title: 't', date: 'd', setup: [], sessionStartMs: 0, sessionEndMs: 150, events: [], notes: [], samples })
    expect(report).toContain('| decode helper, while one was running or waiting (75.0% of samples) | 900 MB | 1,150 MB | 1,150 MB |')
    expect(report).toContain('Helper isolation: **held**. 1 distinct helper pids')
    expect(report).toMatch(/\| helper \| 1,150 MB \|$/m)
  })

  it('lists the golden check, and says so where the helper and the app window differ', () => {
    const pair = (same) => ({
      helper: { sha256: 'a'.repeat(64), frames: 10, channels: 2, sampleRate: 48000 },
      here: { sha256: (same ? 'a' : 'b').repeat(64), frames: 10, channels: 2, sampleRate: 48000 },
      same,
    })
    const golden = {
      targetBpm: 126,
      contextRate: 48000,
      results: [
        { recordId: 'r1', title: 'One', format: 'mp3', decode: pair(true), prepare: pair(true), stages: ['decoding', 'stretching'] },
        { recordId: 'r2', title: 'Two', format: 'm4a', decode: pair(true), prepare: pair(false), stages: ['decoding', 'stretching'] },
        { recordId: 'r3', error: 'not in the library' },
      ],
    }
    const report = renderReport({ title: 't', date: 'd', setup: [], sessionStartMs: 0, sessionEndMs: 100, events: [], notes: [], samples: [at(0, 300), at(100, 300)], golden })
    expect(report).toContain('| One | mp3 | yes | aaaaaaaaaaaa… 2 × 10 at 48000 Hz | yes |')
    expect(report).toContain('| Two | m4a | yes | aaaaaaaaaaaa… 2 × 10 at 48000 Hz | **NO** | aaaaaaaaaaaa… 2 × 10 at 48000 Hz (app window: bbbbbbbbbbbb…, 10 frames) |')
    expect(report).toContain('| r3 | | **error** | not in the library |')
  })
})

describe('gateOf (issue #16, step 9)', () => {
  const run = (samples) => ({ samples, sessionStartMs: 0, sessionEndMs: 10_000 })
  const helper = (mb) => ({ helpers: { privateBytes: mb * MB, workingSetBytes: mb * MB, pids: [9] }, appPid: 2 })

  it('passes a session within every renderer target and reports the helper and the whole app beside it', () => {
    const samples = [at(-500, 900), at(0, 200), at(1000, 300, null, helper(1100)), at(2000, 250), at(3000, 260), at(11_000, 990)]
    const gate = gateOf(run(samples))
    expect(gate.failures).toEqual([])
    expect(gate.metric).toBe('private bytes')
    // Only the session's samples: the 900 and 990 MB outside it do not count.
    expect(gate.renderer).toMatchObject({ median: 250 * MB, peak: 300 * MB, aboveShare: 0, samples: 4 })
    expect(gate.helper).toEqual({ median: 1100 * MB, p95: 1100 * MB, peak: 1100 * MB })
    expect(gate.wholeApp.peak).toBe(600 * MB)
    const text = renderGate(gate, 'windows-latest')
    expect(text).toContain('**Renderer targets met.**')
    expect(text).toContain('| decode helper (while one existed: 25.0% of samples) | 1,100 MB | 1,100 MB | 1,100 MB |  |')
  })

  it('never counts a sample without the private figure by its working set (the macOS footprint read had not answered)', () => {
    const workingSetOnly = { atMs: 2000, renderer: { workingSetBytes: 1500 * MB }, all: { workingSetBytes: 3000 * MB } }
    const samples = [...Array.from({ length: 100 }, (_, i) => at(i * 20, 200 + (i % 3) * 10)), workingSetOnly]
    const gate = gateOf(run(samples))
    expect(gate.failures).toEqual([])
    expect(gate.renderer).toMatchObject({ peak: 220 * MB, samples: 100 })
    expect(consistentSamples(samples).leftOut).toBe(1)
    // More than 1% of the session left out: the gate did not see enough of it to pass.
    const lossy = gateOf(run([at(0, 200), at(1000, 210), workingSetOnly, at(3000, 220)]))
    expect(lossy.failures).toEqual(["25.0% of the session's samples had no private bytes for the renderer (at most 1.0% may be left out)"])
    // A run with no private figure at all (reports from before step 9) keeps the working set.
    expect(consistentSamples([workingSetOnly]).leftOut).toBe(0)
  })

  it('names every target a session missed', () => {
    const samples = [at(0, 450), at(1000, 460), at(2000, 720), at(3000, 470)]
    const gate = gateOf(run(samples))
    expect(gate.failures).toEqual([
      'renderer median 460 MB is over the target of 400 MB',
      'renderer peak 720 MB is over the target of 700 MB',
      'the renderer spent 33.3% of the session above 500 MB; the target is at most 1.0%',
    ])
    expect(renderGate(gate, 'x')).toContain('**Renderer targets MISSED:** renderer median 460 MB')
  })

  it('fails a session in which nothing was measured', () => {
    const gate = gateOf(run([at(20_000, 100)]))
    expect(gate.failures).toEqual(['no sample of the app window was taken during the session'])
    expect(gate.renderer).toBeNull()
    expect(renderGate(gate, 'x')).toContain('| app renderer')
  })
})
