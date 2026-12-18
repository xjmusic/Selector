import { describe, expect, it } from 'vitest'
import { predictSpikeBytes } from '../src/main/deckBuilder'
import {
  MB,
  combineRuns,
  decodeFactors,
  driftFlags,
  ledgerWaits,
  mergeLog,
  predictedSpikeBytes,
  platformOfOs,
  renderCombined,
  slopeOf,
  soakGrowth,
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

describe('the decode-factor drift flag (issue #16 C32, step 10b; per platform since step 10e)', () => {
  it("copies the decode helper's predicted spike exactly (src/main/deckBuilder.ts predictSpikeBytes), on every platform", () => {
    const cases = [undefined, {}, { format: 'mp3' }, { format: 'M4A', durationSec: 600, sizeBytes: 19_000_000 }, { format: 'wav', durationSec: 75.5, sizeBytes: 13e6 }, { format: 'aif' }, { format: 'aac' }, { format: 'opus' }, { format: 'ogg', durationSec: -1, sizeBytes: -5 }, { format: 'flac', durationSec: 3600 }, { format: 'constructor' }, { format: 'toString' }, { format: '__proto__' }]
    for (const platform of ['win32', 'darwin', 'linux', 'freebsd', 'constructor'])
      for (const facts of cases) expect(predictedSpikeBytes(facts, platform), `${platform} ${JSON.stringify(facts)}`).toBe(predictSpikeBytes(facts, platform))
    for (const facts of cases) expect(predictedSpikeBytes(facts)).toBe(predictSpikeBytes(facts))
  })

  it('maps a report\'s OS name to the platform its estimate is for', () => {
    expect(['windows', 'macos', 'linux'].map(platformOfOs)).toEqual(['win32', 'darwin', 'linux'])
    // Not a key of the map: passed through, never a property of Object.prototype.
    expect(['freebsd', 'constructor'].map(platformOfOs)).toEqual(['freebsd', 'constructor'])
  })

  const prep = (recordId, helperPeakMb, extra = {}) => ({ recordId, format: 'mp3', ran: true, inHelper: true, otherDecode: false, helperPeak: helperPeakMb * MB, ...extra })
  const records = {
    a: { format: 'mp3', sizeBytes: 24 * MB, durationSec: 600, sampleRate: 44100, channels: 2 },
    w: { format: 'wav', sizeBytes: 106 * MB, durationSec: 600, sampleRate: 44100, channels: 2 },
  }

  it('measures the helper peak over the decoded bytes per format, against the estimate on the run\'s platform, and flags a drift above 20%', () => {
    // MP3 on Windows, ten minutes at a 48 kHz context: 230.4 MB decoded; predicted 60 + 550 + 24 = 634 MB.
    const factors = decodeFactors([prep('a', 580), prep('a', 600), prep('a', 900, { otherDecode: true }), prep('w', 300, { format: 'wav' })], records, { contextRate: 48000, platform: 'win32' })
    expect(factors.map((row) => row.format)).toEqual(['mp3', 'wav'])
    const [mp3, wav] = factors
    expect(mp3.preparations).toBe(2)
    expect(mp3.decodedBytes).toBeCloseTo(230.4 * MB, 0)
    expect(mp3.predictedBytes).toBe(634 * MB)
    expect(mp3.measured).toBeCloseTo((580 * MB) / (230.4 * MB), 6)
    expect(mp3.highest).toBeCloseTo((600 * MB) / (230.4 * MB), 6)
    expect(mp3.highestPeak).toBe(600 * MB)
    expect(mp3.highestDrift).toBeCloseTo(600 / 634 - 1, 6)
    expect(mp3.flagged).toBe(false)
    // WAV is decoded at the file's rate (44.1 kHz: 211.7 MB); predicted 60 + 400 + 106 = 566 MB, measured 300: -47%.
    expect(wav.decodedBytes).toBeCloseTo(600 * 44100 * 8, 0)
    expect(wav.drift).toBeCloseTo(300 / 566 - 1, 6)
    expect(wav.flagged).toBe(true)
    expect(driftFlags(factors)).toEqual([expect.stringMatching(/^wav: .*\(-47%; the helper needed less than/)])
    // The same peaks against the macOS row: 60 + 950 + 24 = 1,034 MB for the MP3.
    expect(decodeFactors([prep('a', 580)], records, { platform: 'darwin' })[0].predictedBytes).toBe(1034 * MB)
  })

  it('does not flag a streamed MP3 for needing far less than the gate\'s bound, which a refused file still needs', () => {
    // 413 MB against 634 MB: -35%, flagged for any other format.
    const [mp3] = decodeFactors([prep('a', 413), prep('a', 419)], records, { contextRate: 48000, platform: 'win32' })
    expect(mp3.drift).toBeLessThan(-0.2)
    expect(mp3.boundOnly).toBe(true)
    expect(mp3.flagged).toBe(false)
    expect(driftFlags([mp3])).toEqual([])
  })

  it('flags a helper that needed more than estimated, and leaves out preparations it cannot judge', () => {
    const factors = decodeFactors(
      [prep('a', 900), prep('a', 900, { inHelper: false }), prep('a', 900, { ran: false }), prep('a', undefined, { helperPeak: undefined }), prep('nobody', 900)],
      records,
      { contextRate: 48000, platform: 'win32' },
    )
    expect(factors).toHaveLength(1)
    expect(factors[0].preparations).toBe(1)
    expect(factors[0].drift).toBeCloseTo(900 / 634 - 1, 6)
    expect(driftFlags(factors)[0]).toMatch(/\+42%; the helper needed more than/)
    // A run without the records' facts (reports from before step 10b) has no factor at all.
    expect(decodeFactors([prep('a', 900)], undefined)).toBeNull()
  })

  it('flags one preparation over the upper bound even when the median is well inside 20%', () => {
    // Five MP3 preparations on Linux (estimate 60 + 450 + 24 = 534 MB): the median 470 MB is -12%, one at 560 is +5%.
    const factors = decodeFactors([460, 465, 470, 475, 560].map((peak) => prep('a', peak)), records, { platform: 'linux' })
    const [mp3] = factors
    expect(mp3.drift).toBeCloseTo(470 / 534 - 1, 6)
    expect(mp3.highestDrift).toBeCloseTo(560 / 534 - 1, 6)
    expect(mp3.underPredicted).toBe(true)
    expect(mp3.flagged).toBe(true)
    expect(driftFlags(factors)).toEqual([expect.stringMatching(/^mp3: the highest preparation .* \+5% over its estimate .* the median, -12%, is within 20%/)])
    // 3% over is tolerated: the derivation itself leaves at least 3% above every peak measured.
    expect(decodeFactors([460, 470, 549].map((peak) => prep('a', peak)), records, { platform: 'linux' })[0].flagged).toBe(false)
  })
})

describe('mergeLog (the session log gathered through a run, step 10b)', () => {
  const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `info: line ${from + i}`)

  it('takes the whole log while it is short, then only the new lines', () => {
    const into = []
    expect(mergeLog(into, lines(0, 3), 5)).toBe(true)
    expect(mergeLog(into, lines(0, 5), 5)).toBe(true)
    expect(into).toEqual(lines(0, 5))
  })

  it('joins a full log that has scrolled, where its start overlaps the end of what was gathered', () => {
    const into = lines(0, 5)
    expect(mergeLog(into, lines(3, 8), 5)).toBe(true)
    expect(into).toEqual(lines(0, 8))
    expect(mergeLog(into, lines(3, 8), 5)).toBe(true)
    expect(into).toEqual(lines(0, 8))
  })

  it('takes the longest overlap, so repeated lines are not mistaken for the join', () => {
    const into = ['a', 'b', 'a', 'b']
    expect(mergeLog(into, ['a', 'b', 'a', 'b', 'c'], 10)).toBe(true)
    expect(into).toEqual(['a', 'b', 'a', 'b', 'c'])
  })

  it('says so when a full log no longer overlaps: lines were dropped between two reads', () => {
    const into = lines(0, 5)
    expect(mergeLog(into, lines(20, 25), 5)).toBe(false)
    expect(into).toEqual([...lines(0, 5), ...lines(20, 25)])
  })
})

describe('the lock-in and wait gate (issue #16 C7/C8, step 10b)', () => {
  const run = (samples, extra = {}) => ({ samples, sessionStartMs: 0, sessionEndMs: 600_000, ...extra })
  const locked = (atMs, playId, deck) => at(atMs, 200, null, { session: { status: 'playing', locked: true, upcomingPlayId: playId, upcomingDeck: deck } })

  it('reads every wait the session log reports, the engine\'s and the audition\'s', () => {
    expect(
      ledgerWaits([
        'engine: Loading "A" waited 2.5 s for the blend to end.',
        'engine: Prepare waited 12.0 s to load "B" while the set needed the memory.',
        'transition: something else',
      ]),
    ).toEqual([
      { seconds: 2.5, line: 'engine: Loading "A" waited 2.5 s for the blend to end.' },
      { seconds: 12, line: 'engine: Prepare waited 12.0 s to load "B" while the set needed the memory.' },
    ])
    expect(ledgerWaits(undefined)).toEqual([])
  })

  it('fails a lock-in whose deck was not ready, and a wait over 10 s', () => {
    const samples = [at(0, 200), locked(60_000, 'p1', 'ready'), locked(61_000, 'p1', 'preparing'), locked(482_000, 'p2', 'preparing'), at(500_000, 210)]
    const gate = gateOf(run(samples, { sessionLog: ['engine: Loading "X" waited 10.4 s for memory.', 'engine: Loading "Y" waited 3.0 s for memory.'] }))
    expect(gate.lockIns).toEqual({ count: 2, ready: 1 })
    expect(gate.longestWaitSec).toBe(10.4)
    expect(gate.failures).toEqual([
      '1 of 2 lock-ins found the next deck not ready (8:02: preparing)',
      '1 audio-memory wait was longer than 10 s (longest: "engine: Loading "X" waited 10.4 s for memory.")',
    ])
    const text = renderGate(gate, 'x')
    expect(text).toContain('Lock-ins with the next deck ready: 1 of 2. Audio-memory waits: 2, longest 10.4 s (at most 10 s).')
  })

  it('passes a session whose lock-ins were all ready and whose waits were short, and one with no lock-in at all', () => {
    expect(gateOf(run([at(0, 200), locked(60_000, 'p1', 'scheduled'), at(70_000, 200)], { sessionLog: ['engine: Loading "X" waited 9.9 s for memory.'] })).failures).toEqual([])
    const none = gateOf(run([at(0, 200), at(1000, 200)]))
    expect(none.failures).toEqual([])
    expect(none.lockIns).toBeNull()
  })

  it('can leave the median to the gate over several runs', () => {
    const samples = [at(0, 450), at(1000, 460), at(2000, 470)]
    expect(gateOf(run(samples)).failures).toEqual(['renderer median 460 MB is over the target of 400 MB'])
    const gate = gateOf(run(samples), { medianGate: false })
    expect(gate.failures).toEqual([])
    expect(renderGate(gate, 'x')).toContain('The median is gated over the night\'s runs together')
  })

  it('fails a ledger that is not back to 0 within 2 s of Stop', () => {
    const gate = gateOf(run([at(0, 200), at(1000, 200)], { stopRelease: { zeroAfterMs: null, residualBytes: 38.3 * MB } }))
    expect(gate.failures).toEqual(['the audio-memory ledger still held 38 MB 2 s after Stop (it must return to 0)'])
    expect(gateOf(run([at(0, 200), at(1000, 200)], { stopRelease: { zeroAfterMs: 300, residualBytes: 0 } })).failures).toEqual([])
  })
})

describe('combineRuns: the nightly gate over three runs (issue #16 C31, step 10b)', () => {
  const gate = (medianMb, failures = []) => ({ metric: 'private bytes', renderer: { median: medianMb * MB, p95: 0, peak: 0, aboveShare: 0 }, helper: null, wholeApp: null, failures, lockIns: { count: 3, ready: 3 }, longestWaitSec: null, decodeFactors: null })

  it('gates the peak of the runs\' medians against 400 MB plus 10%', () => {
    const passed = combineRuns([gate(300), gate(439), gate(250)])
    expect(passed.peakOfMedians).toBe(439 * MB)
    expect(passed.thresholdBytes).toBeCloseTo(440 * MB, 0)
    expect(passed.failures).toEqual([])
    expect(renderCombined(passed, [gate(300), gate(439), gate(250)], 'Nightly')).toContain('**Gate passed.** Peak of the 3 runs\' renderer medians: 439 MB ≤ 400 MB + 10% tolerance = 440 MB.')
    expect(combineRuns([gate(300), gate(441), gate(250)]).failures).toEqual(["the peak of the 3 runs' renderer medians, 441 MB, is over 400 MB + 10% = 440 MB"])
  })

  it("keeps every run's own failures, and fails a run that measured nothing", () => {
    const combined = combineRuns([gate(200), gate(200, ['renderer peak 720 MB is over the target of 700 MB']), { renderer: null, failures: ['x.json: not written'] }])
    expect(combined.failures).toEqual(['1 of 3 runs measured no renderer median', 'run 2: renderer peak 720 MB is over the target of 700 MB', 'run 3: x.json: not written'])
  })

  it('lists the drift flags of every run without failing on them', () => {
    const drifting = { ...gate(200), decodeFactors: [{ format: 'm4a', measured: 6, predicted: 4, drift: 0.5, highestDrift: 0.6, flagged: true }] }
    // A gate JSON written before step 10e has no highest factor: its cell leaves it out.
    const older = { ...gate(205), decodeFactors: [{ format: 'm4a', measured: 3, predicted: 4, drift: -0.25, flagged: true }] }
    const combined = combineRuns([drifting])
    expect(combined.failures).toEqual([])
    const text = renderCombined(combined, [drifting, gate(210), older], 'x')
    expect(text).toContain('**Decode-factor drift above 20%, or a preparation more than 3% over the estimate (flagged, not failed).**')
    expect(text).toContain('| m4a | **+50% (6.00× vs 4.00×; highest +60%)** | — | **−25% (3.00× vs 4.00×)** |')
    expect(renderCombined(combineRuns([gate(200)]), [gate(200)], 'x')).toContain('no preparation had the decode helper to itself')
  })
})

describe('the soak (issue #16 C10, step 10b)', () => {
  it('fits a least-squares slope with its standard error', () => {
    const fit = slopeOf([
      [0, 1],
      [1, 3],
      [2, 5],
      [3, 7],
    ])
    expect(fit.slope).toBeCloseTo(2, 9)
    expect(fit.standardError).toBeCloseTo(0, 9)
    expect(slopeOf([[0, 1]])).toBeNull()
    expect(slopeOf([[1, 1], [1, 2], [1, 3]])).toBeNull()
  })

  // Samples every 10 s for three hours: the renderer at 200 MB plus `perHour` MB per hour, with a preparation's
  // spike of 300 MB every 2 minutes (the per-minute median must not be moved by it).
  const soakSamples = (perHour, hours = 3) =>
    Array.from({ length: (hours * 3600) / 10 }, (_, i) => {
      const t = i * 10_000
      const spike = i % 12 === 0 ? 250 : 0
      return at(t, 200 + (perHour * t) / 3_600_000 + spike + (i % 2) * 4)
    })

  it('measures growth in MB/h from the per-minute medians after the warm-up', () => {
    const flat = soakGrowth(soakSamples(0), { startMs: 0, endMs: 3 * 3_600_000, warmupMs: 3_600_000 })
    expect(flat.minutes).toBe(120)
    expect(flat.spanHours).toBe(2)
    expect(Math.abs(flat.mbPerHour)).toBeLessThan(0.1)
    const leaking = soakGrowth(soakSamples(5), { startMs: 0, endMs: 3 * 3_600_000, warmupMs: 3_600_000 })
    expect(leaking.mbPerHour).toBeCloseTo(5, 0)
    // A leak only during the warm-up is not growth.
    const warmupOnly = soakSamples(0).map((sample) => (sample.atMs < 3_600_000 ? at(sample.atMs, 100 + sample.atMs / 36_000) : sample))
    expect(Math.abs(soakGrowth(warmupOnly, { startMs: 0, endMs: 3 * 3_600_000, warmupMs: 3_600_000 }).mbPerHour)).toBeLessThan(0.1)
  })

  it('gates growth of 1 MB/h or more, reports it in the report, and fails a soak too short to measure', () => {
    const run = (perHour, extra = {}) => ({ samples: soakSamples(perHour), sessionStartMs: 0, sessionEndMs: 3 * 3_600_000, events: [], notes: [], setup: [], title: 't', date: 'd', soak: { hours: 3, warmupMs: 3_600_000, intervalMs: 10_000 }, ...extra })
    expect(gateOf(run(0.2)).failures).toEqual([])
    expect(gateOf(run(1.5)).failures).toEqual([expect.stringMatching(/^the renderer grew 1\.\d\d MB\/h after the warm-up; the target is below 1 MB\/h$/)])
    expect(gateOf(run(0, { sessionEndMs: 3_600_000 + 60_000 })).failures).toContain('the soak had too few minutes after its warm-up to measure growth')
    const report = renderReport(run(0.2, { stopRelease: { zeroAfterMs: 400, residualBytes: 0 } }))
    expect(report).toContain('## Soak')
    expect(report).toMatch(/\| app renderer \| 0\.\d\d ± 0\.\d\d MB\/h \| 120 \| met \|/)
    expect(report).toContain('| 2–3 |')
    expect(report).toContain('After Stop the audio-memory ledger was back to 0 after 0.4 s')
    expect(renderGate(gateOf(run(0.2)), 'x')).toMatch(/Soak: 3 h, growth after the 60-minute warm-up 0\.\d\d ± 0\.\d\d MB\/h over 120 per-minute medians/)
  })
})
