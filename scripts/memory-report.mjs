// The arithmetic of scripts/verify-memory.mjs, apart from the driving so it can be tested
// (scripts/memory-report.test.mjs): statistics over the probe's samples, the events in them, the breakdown at the
// peak, and the Markdown report.
//
// A sample is what renderer/src/diagnostics/memoryProbe.ts takes (`ProbeSample`). "MB" is 10^6 bytes throughout,
// as in issue #16; Electron's kilobytes have already been turned into bytes in the main process.

export const MB = 1_000_000

/** The targets of issue #16 (Q6: adopted now, frozen after this baseline). */
export const TARGETS = { peakBytes: 700 * MB, medianBytes: 400 * MB, above500Share: 0.01 }

/**
 * The figure the targets are about: the renderer's private bytes where they are known (Windows; on Linux the main
 * process reads RssAnon from /proc since #16 step 9; on macOS the app window reads its own private footprint), else
 * its working set (reports from before step 9 off Windows). Undefined for a sample without the app window's renderer.
 */
export function metricOf(sample) {
  const renderer = sample.renderer
  if (!renderer) return undefined
  return renderer.privateBytes ?? renderer.workingSetBytes
}

/**
 * The samples with one figure for the renderer throughout. When the run has the renderer's private figure, a sample
 * that lacks it (the macOS footprint read had not answered yet, or failed) is left without a renderer figure rather
 * than counted by its working set: on macOS that is 1.1-1.7 GB, and it once passed for a renderer peak (#16 step 9).
 * Returns the samples and how many were left out.
 */
export function consistentSamples(samples) {
  if (!samples.some((sample) => sample.renderer?.privateBytes !== undefined)) return { samples, leftOut: 0 }
  let leftOut = 0
  const consistent = samples.map((sample) => {
    if (!sample.renderer || sample.renderer.privateBytes !== undefined) return sample
    leftOut++
    return { ...sample, renderer: null }
  })
  return { samples: consistent, leftOut }
}

/**
 * The same figure for the decode helpers (issue #16, step 4b): the sum over the helper processes alive at the sample
 * (one runs at a time; an idle one may wait beside it). Undefined when there was none.
 */
export function helperMetricOf(sample) {
  const helpers = sample.helpers
  if (!helpers) return undefined
  return helpers.privateBytes ?? helpers.workingSetBytes
}

/** The same figure over every process of the app. */
export const wholeAppMetricOf = (sample) => (sample.all ? (sample.all.privateBytes ?? sample.all.workingSetBytes) : undefined)

/**
 * The app renderer, the decode helpers and the whole app side by side (issue #16, step 4b: the helper's and the whole
 * app's figures are always reported next to the renderer's). The helper's statistics are over the samples in which
 * one existed, and `presentShare` says how often that was.
 */
export function processesSideBySide(samples) {
  const stats = (values) => {
    const sorted = values.filter((value) => value !== undefined).sort((a, b) => a - b)
    if (sorted.length === 0) return null
    return { count: sorted.length, median: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), peak: sorted[sorted.length - 1] }
  }
  const helperValues = samples.map(helperMetricOf)
  return {
    renderer: stats(samples.map(metricOf)),
    helper: stats(helperValues),
    presentShare: samples.length > 0 ? helperValues.filter((value) => value !== undefined).length / samples.length : 0,
    wholeApp: stats(samples.map(wholeAppMetricOf)),
  }
}

/**
 * Did the decode helpers run in processes of their own? Every pid a helper had, the app window's pids, and the
 * samples in which a helper shared the app window's process (Chromium can put two renderers in one process; then the
 * decoder's working memory would land in the app's renderer after all). `ok` needs at least one helper sample.
 */
export function helperIsolation(samples) {
  const helperPids = new Set()
  const appPids = new Set()
  let helperSamples = 0
  let shared = 0
  for (const sample of samples) {
    if (sample.appPid !== undefined && sample.appPid !== null) appPids.add(sample.appPid)
    if (sample.sharedPid) shared++
    if (!sample.helpers) continue
    helperSamples++
    for (const pid of sample.helpers.pids ?? []) {
      helperPids.add(pid)
      if (pid === sample.appPid) shared++
    }
  }
  return { helperSamples, helperPids: [...helperPids], appPids: [...appPids], sharedSamples: shared, ok: helperSamples > 0 && shared === 0 }
}

export const metricName = (samples, osName) =>
  samples.some((sample) => sample.renderer?.privateBytes !== undefined)
    ? osName === 'linux'
      ? 'private memory (RssAnon)'
      : osName === 'macos'
        ? 'private footprint'
        : 'private bytes'
    : 'working set'

/** The value below which `share` of the sorted values lie (nearest rank). */
export function quantile(sorted, share) {
  if (sorted.length === 0) return undefined
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))
  return sorted[rank]
}

/**
 * Median, 95th percentile, peak (and when), the share of time above `threshold`, and the largest gap between two
 * samples. Time above is weighted by how long each sample stood until the next one (capped at `maxHoldMs`, so a
 * stall in sampling is not read as time spent at the stalled value).
 */
export function summarize(samples, { threshold = 500 * MB, maxHoldMs = 1000 } = {}) {
  const points = samples.map((sample) => ({ atMs: sample.atMs, value: metricOf(sample), sample })).filter((point) => point.value !== undefined)
  if (points.length === 0) return null
  const sorted = points.map((point) => point.value).sort((a, b) => a - b)
  let peak = points[0]
  let aboveMs = 0
  let totalMs = 0
  let maxGapMs = 0
  for (let i = 0; i < points.length; i++) {
    if (points[i].value > peak.value) peak = points[i]
    if (i + 1 < points.length) {
      const gap = points[i + 1].atMs - points[i].atMs
      maxGapMs = Math.max(maxGapMs, gap)
      const held = Math.min(Math.max(0, gap), maxHoldMs)
      totalMs += held
      if (points[i].value > threshold) aboveMs += held
    }
  }
  return {
    count: points.length,
    durationMs: points[points.length - 1].atMs - points[0].atMs,
    median: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    peak: peak.value,
    peakAtMs: peak.atMs,
    peakSample: peak.sample,
    aboveShare: totalMs > 0 ? aboveMs / totalMs : 0,
    aboveMs,
    maxGapMs,
  }
}

/**
 * Every preparation seen in the samples: from the first sample that shows it in the engine's `preparing` list to
 * the last, with the renderer's peak over that span (plus `tailMs`, in which its result is handed on and the
 * worker that stretched it is replaced), the figure just before it began, the floor under its peak, and whether a
 * blend was playing. The floor is the lowest figure from just before the preparation began to its peak: a reroll
 * releases the upcoming deck (and making room drops any spare) first, so "peak minus before" would understate what
 * the preparation itself added.
 * Two preparations of one record are told apart by a gap between their appearances.
 */
export function preparationEvents(samples, { tailMs = 500 } = {}) {
  const open = new Map()
  const done = []
  let previousMetric
  for (const sample of samples) {
    const seen = new Set()
    for (const job of sample.engine?.preparing ?? []) {
      seen.add(job.recordId)
      let event = open.get(job.recordId)
      if (!event) {
        event = { recordId: job.recordId, title: job.title, format: job.format, startMs: sample.atMs, endMs: sample.atMs, before: undefined, decodedBytes: 0, decodeStartMs: undefined }
        open.set(job.recordId, event)
      }
      event.endMs = sample.atMs
      // "Before" is the figure just before its own work began, not before it waited for its turn behind another.
      if (job.stage !== 'queued' && event.decodeStartMs === undefined) {
        event.decodeStartMs = sample.atMs
        event.before = previousMetric
      }
      event.decodedBytes = Math.max(event.decodedBytes, job.decodedBytes)
    }
    for (const [recordId, event] of open) {
      if (!seen.has(recordId)) {
        done.push(event)
        open.delete(recordId)
      }
    }
    const metric = metricOf(sample)
    if (metric !== undefined) previousMetric = metric
  }
  done.push(...open.values())
  return done
    .map((event) => {
      const from = event.decodeStartMs ?? event.startMs
      const window = samples.filter((sample) => sample.atMs >= from && sample.atMs <= event.endMs + tailMs)
      let peak
      let peakSample
      let helperPeak
      let blend = false
      let otherDecode = false
      for (const sample of window) {
        const metric = metricOf(sample)
        if (metric !== undefined && (peak === undefined || metric > peak)) {
          peak = metric
          peakSample = sample
        }
        const helper = helperMetricOf(sample)
        if (helper !== undefined && (helperPeak === undefined || helper > helperPeak)) helperPeak = helper
        if (sample.engine?.blend) blend = true
        if (sample.decodingElsewhere?.audition || sample.decodingElsewhere?.analysis) otherDecode = true
        if ((sample.engine?.preparing ?? []).some((job) => job.recordId !== event.recordId && job.stage !== 'queued')) otherDecode = true
      }
      let floor = event.before
      for (const sample of window) {
        if (peakSample && sample.atMs > peakSample.atMs) break
        const metric = metricOf(sample)
        if (metric !== undefined && (floor === undefined || metric < floor)) floor = metric
      }
      return {
        recordId: event.recordId,
        title: event.title,
        format: event.format,
        startMs: event.startMs,
        decodeStartMs: event.decodeStartMs,
        endMs: event.endMs,
        decodedBytes: event.decodedBytes,
        // A preparation that only ever waited its turn (rerolled away before it began) held nothing of its own.
        ran: event.decodeStartMs !== undefined,
        blend,
        /** Another decode (another preparation, the Prepare audition, an analysis) overlapped this one. */
        otherDecode,
        before: event.before,
        floor,
        peak,
        peakSample,
        /** The decode helpers' peak over the same span (issue #16, step 4b); undefined where no helper was seen. */
        helperPeak,
        /** Prepared in a decode helper (the engine said so). */
        inHelper: samples.some((sample) => sample.atMs >= from && sample.atMs <= event.endMs && (sample.engine?.preparing ?? []).some((job) => job.recordId === event.recordId && job.inHelper)),
      }
    })
    .sort((a, b) => a.startMs - b.startMs)
}

/** The renderer's peak between two times (and the sample it was in). */
export function peakBetween(samples, fromMs, toMs) {
  let best
  for (const sample of samples) {
    if (sample.atMs < fromMs || sample.atMs > toMs) continue
    const metric = metricOf(sample)
    if (metric !== undefined && (!best || metric > best.value)) best = { value: metric, sample }
  }
  return best
}

/**
 * What the renderer held at one sample, by owner: decks on the AudioWorklet, prepared deck sources waiting or kept for a
 * reroll back, preparations in flight (file bytes, then the decoded record), the analysis service's decoded record,
 * the Prepare audition, and the rest, which is everything the probe cannot see: Chromium, V8 and the UI, and the
 * transient working memory of the platform decoder and of the stretcher.
 */
export function breakdownOf(sample) {
  const engine = sample.engine
  const rows = []
  for (const deck of engine?.decks ?? []) rows.push({ what: `Deck (${deck.state})`, recordId: deck.recordId, bytes: deck.bytes })
  for (const entry of engine?.prepared ?? []) rows.push({ what: entry.waiting ? 'Prepared, waiting for its deck' : 'Spare kept for a reroll back', recordId: entry.recordId, bytes: entry.bytes })
  for (const job of engine?.preparing ?? []) {
    rows.push({ what: `Preparing (${job.stage}, ${job.format})`, recordId: job.recordId, bytes: job.fileBytes + job.decodedBytes })
  }
  if (sample.analysisDecodedBytes > 0) rows.push({ what: 'Analysis: decoded record kept for grid nudges', bytes: sample.analysisDecodedBytes })
  if (sample.auditionBytes > 0) rows.push({ what: 'Prepare audition', bytes: sample.auditionBytes })
  // In flight, and holding only Chromium's working memory so far: shown so the rest below can be read for what it is.
  if (sample.decodingElsewhere?.audition) rows.push({ what: 'Prepare audition: decoding now (its memory is in the rest below)', bytes: 0 })
  if (sample.decodingElsewhere?.analysis) rows.push({ what: 'Analysis: decoding now (its memory is in the rest below)', bytes: 0 })
  const accounted = rows.reduce((total, row) => total + row.bytes, 0)
  const total = metricOf(sample)
  return { rows, accounted, total, rest: total !== undefined ? total - accounted : undefined }
}

/**
 * The steady state: samples in which nothing is being decoded or prepared. Medians of the renderer, of the audio on
 * decks, of prepared deck sources waiting or kept as spares, and of the rest (the renderer minus all audio the app holds).
 */
export function steadyState(samples) {
  const quiet = samples.filter((sample) => metricOf(sample) !== undefined && (sample.engine?.preparing ?? []).length === 0 && !sample.decodingElsewhere?.audition && !sample.decodingElsewhere?.analysis)
  if (quiet.length === 0) return null
  const median = (values) => quantile([...values].sort((a, b) => a - b), 0.5)
  const parts = quiet.map((sample) => breakdownOf(sample))
  const decks = quiet.map((sample) => (sample.engine?.decks ?? []).reduce((total, deck) => total + deck.bytes, 0))
  return {
    count: quiet.length,
    renderer: median(quiet.map(metricOf)),
    deckBytes: median(decks),
    maxDeckBytes: Math.max(...decks),
    deckCount: median(quiet.map((sample) => (sample.engine?.decks ?? []).length)),
    preparedBytes: median(quiet.map((sample) => (sample.engine?.prepared ?? []).reduce((total, entry) => total + entry.bytes, 0))),
    maxPreparedBytes: Math.max(...quiet.map((sample) => (sample.engine?.prepared ?? []).reduce((total, entry) => total + entry.bytes, 0))),
    rest: median(parts.map((part) => part.rest)),
  }
}

/**
 * The audio-memory ledger over the session (issue #16, step 2; samples from earlier builds have none): its tier and
 * limit, the most it held, and what admission control did during the session (the counters' growth from the first
 * session sample to the last).
 */
export function ledgerSummary(samples) {
  const withLedger = samples.filter((sample) => sample.ledger)
  if (withLedger.length === 0) return null
  const first = withLedger[0].ledger
  const last = withLedger[withLedger.length - 1].ledger
  const grew = (key) => (last.stats?.[key] ?? 0) - (first.stats?.[key] ?? 0)
  let maxUsed = 0
  let waitingMax = 0
  for (const sample of withLedger) {
    maxUsed = Math.max(maxUsed, sample.ledger.usedBytes)
    waitingMax = Math.max(waitingMax, sample.ledger.waiting ?? 0)
  }
  return {
    tier: last.tier,
    forced: last.forced,
    limitBytes: last.limitBytes,
    systemMemoryBytes: last.systemMemoryBytes,
    maxUsedBytes: maxUsed,
    // The ledger's own peak sees every change, not only the sampled moments; it counts from the app's start.
    peakBytes: last.peakBytes,
    admissions: grew('admissions'),
    waits: grew('waits'),
    totalWaitMs: grew('totalWaitMs'),
    longestWaitMs: last.stats?.longestWaitMs ?? 0,
    evictions: grew('evictions'),
    overBudget: grew('overBudget'),
    platformDecodes: grew('platformDecodes'),
    waitingMax,
  }
}

/**
 * Was every upcoming record's deck ready when it was locked in (README 10)? For each upcoming play, the state of its
 * deck at the first sample in which it was locked: 'ready' or 'scheduled' is in time. Samples from builds before
 * step 2 carry no lock state.
 */
export function lockIns(samples) {
  const seen = new Map()
  for (const sample of samples) {
    const session = sample.session
    if (!session?.locked || !session.upcomingPlayId || seen.has(session.upcomingPlayId)) continue
    seen.set(session.upcomingPlayId, { playId: session.upcomingPlayId, atMs: sample.atMs, deck: session.upcomingDeck ?? null })
  }
  const all = [...seen.values()]
  const late = all.filter((entry) => entry.deck !== 'ready' && entry.deck !== 'scheduled')
  return { count: all.length, ready: all.length - late.length, late }
}

const mb = (bytes) => (bytes === undefined || !Number.isFinite(bytes) ? '—' : `${Math.round(bytes / MB).toLocaleString('en-US')} MB`)
const seconds = (ms) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} s`)
const percent = (share) => `${(share * 100).toFixed(1)}%`
const verdict = (ok) => (ok ? 'met' : '**MISSED**')

/** The Markdown report of one run. `run` carries what the driver knows: setup, timeline, events, samples. */
export function renderReport(run) {
  const { sessionStartMs, sessionEndMs } = run
  const { samples, leftOut } = consistentSamples(run.samples)
  const inSession = samples.filter((sample) => sample.atMs >= sessionStartMs && sample.atMs <= sessionEndMs)
  const stats = summarize(inSession)
  const name = metricName(samples, run.osName)
  // Only the session's own: after Stop the Perform screen's pre-flight loads the next session's first two records.
  const preparations = preparationEvents(samples).filter((event) => event.startMs >= sessionStartMs - 1000 && event.startMs <= sessionEndMs)
  const lines = []
  const line = (text = '') => lines.push(text)
  const relative = (ms) => (ms === undefined ? '—' : `${Math.floor((ms - sessionStartMs) / 60000)}:${String(Math.floor(((ms - sessionStartMs) % 60000) / 1000)).padStart(2, '0')}`)

  line(`# Renderer memory, ${run.title}`)
  line()
  line(`Measured by \`pnpm verify:memory\` (scripts/verify-memory.mjs) on ${run.date}. Issue #16. "MB" is 10^6 bytes.`)
  line()
  line('## Setup')
  line()
  for (const [key, value] of run.setup) line(`- **${key}:** ${value}`)
  line()
  line('## Result')
  line()
  if (!stats) {
    line('No samples of the app window were taken during the session.')
    return lines.join('\n') + '\n'
  }
  line(
    `Renderer of the app window, ${name}, ${stats.count.toLocaleString('en-US')} samples over ${seconds(stats.durationMs)} of session (largest gap between samples: ${stats.maxGapMs} ms)${
      leftOut > 0 ? `; ${leftOut.toLocaleString('en-US')} samples without the ${name} were left out` : ''
    }.`,
  )
  line()
  line('| | measured | target (#16) | |')
  line('|---|---|---|---|')
  line(`| median | ${mb(stats.median)} | ≤ ${mb(TARGETS.medianBytes)} | ${verdict(stats.median <= TARGETS.medianBytes)} |`)
  line(`| 95th percentile | ${mb(stats.p95)} | | |`)
  line(`| peak | ${mb(stats.peak)} at ${relative(stats.peakAtMs)} | ≤ ${mb(TARGETS.peakBytes)} | ${verdict(stats.peak <= TARGETS.peakBytes)} |`)
  line(`| time above 500 MB | ${percent(stats.aboveShare)} (${seconds(stats.aboveMs)}) | ≤ ${percent(TARGETS.above500Share)} | ${verdict(stats.aboveShare <= TARGETS.above500Share)} |`)
  line()
  if (run.idle) line(`Before the session (library imported, records confirmed, nothing loaded): ${mb(run.idle)} median.`)
  const all = summarize(inSession.map((sample) => ({ ...sample, renderer: { workingSetBytes: sample.all.workingSetBytes, ...(sample.all.privateBytes !== undefined ? { privateBytes: sample.all.privateBytes } : {}) } })))
  if (all) line(`Whole app (every Electron process), ${name}: median ${mb(all.median)}, peak ${mb(all.peak)}.`)
  const side = processesSideBySide(inSession)
  const isolation = helperIsolation(samples)
  if (side.helper || inSession.some((sample) => 'helpers' in sample)) {
    line()
    line(`App renderer, decode helper and whole app side by side (${name}; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):`)
    line()
    line('| | median | 95th percentile | peak |')
    line('|---|---|---|---|')
    line(`| app renderer | ${mb(side.renderer?.median)} | ${mb(side.renderer?.p95)} | ${mb(side.renderer?.peak)} |`)
    line(`| decode helper, while one was running or waiting (${percent(side.presentShare)} of samples) | ${mb(side.helper?.median)} | ${mb(side.helper?.p95)} | ${mb(side.helper?.peak)} |`)
    line(`| whole app | ${mb(side.wholeApp?.median)} | ${mb(side.wholeApp?.p95)} | ${mb(side.wholeApp?.peak)} |`)
    line()
    line(
      isolation.ok
        ? `Helper isolation: **held**. ${isolation.helperPids.length} distinct helper pids over ${isolation.helperSamples.toLocaleString('en-US')} samples, none of them the app window's (pid ${isolation.appPids.join(', ')}).`
        : isolation.helperSamples === 0
          ? 'Helper isolation: **NOT SHOWN**: no decode helper was seen in any sample.'
          : `Helper isolation: **BROKEN**: in ${isolation.sharedSamples} samples a helper shared the app window's process.`,
    )
  }
  const others = new Map()
  for (const sample of inSession) {
    for (const [kind, value] of Object.entries(sample.others ?? {})) {
      const bytes = value.privateBytes ?? value.workingSetBytes
      const seen = others.get(kind) ?? []
      seen.push(bytes)
      others.set(kind, seen)
    }
  }
  if (others.size > 0) {
    line()
    line('| other processes | median | peak |')
    line('|---|---|---|')
    for (const [kind, values] of [...others].sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = [...values].sort((a, b) => a - b)
      line(`| ${kind} | ${mb(quantile(sorted, 0.5))} | ${mb(sorted[sorted.length - 1])} |`)
    }
  }

  line()
  const steady = steadyState(inSession)
  if (steady) {
    line('## Steady state')
    line()
    line(`Over the ${steady.count.toLocaleString('en-US')} samples in which nothing was being decoded or prepared: renderer ${mb(steady.renderer)} (median), of which audio on the decks ${mb(steady.deckBytes)} (median ${steady.deckCount} decks; at most ${mb(steady.maxDeckBytes)}), prepared deck sources waiting off the decks ${mb(steady.preparedBytes)} (at most ${mb(steady.maxPreparedBytes)}), and everything else ${mb(steady.rest)}.`)
    line()
  }

  const breakdownTable = (heading, sample) => {
    const parts = breakdownOf(sample)
    line(heading)
    line()
    line('| held by | record | MB |')
    line('|---|---|---|')
    for (const row of parts.rows) line(`| ${row.what} | ${row.recordId ? (run.titles?.[row.recordId] ?? row.recordId) : ''} | ${mb(row.bytes)} |`)
    line(`| **Audio the app holds (sum of the above)** | | **${mb(parts.accounted)}** |`)
    line(`| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | ${mb(parts.rest)} |`)
    line()
    if (run.idle !== undefined && parts.rest !== undefined) {
      line(`Against the ${mb(run.idle)} the renderer held before the session, "everything else" is ${mb(parts.rest - run.idle)} above the idle app here: mostly the transient working memory of what was being decoded.`)
      line()
    }
  }
  const ledger = ledgerSummary(inSession)
  if (ledger) {
    line('## Audio-memory ledger')
    line()
    line(
      `${ledger.tier === 'low' ? 'Low' : 'Standard'} tier${ledger.forced ? ' (forced with SELECTOR_MEMORY_TIER)' : ''}, limit ${mb(ledger.limitBytes)}${ledger.systemMemoryBytes ? ` (${(ledger.systemMemoryBytes / 2 ** 30).toFixed(0)} GiB installed)` : ''}. The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).`,
    )
    line()
    line('| | during the session |')
    line('|---|---|')
    line(`| most held at a sample | ${mb(ledger.maxUsedBytes)} |`)
    line(`| ledger peak (every change, since the app started) | ${mb(ledger.peakBytes)} (${ledger.peakBytes <= ledger.limitBytes ? 'within the limit' : '**over the limit**'}) |`)
    line(`| loads admitted | ${ledger.admissions} |`)
    line(`| loads that waited | ${ledger.waits} (total ${seconds(ledger.totalWaitMs)}, longest ${seconds(ledger.longestWaitMs)}) |`)
    line(`| spares and caches let go to make room | ${ledger.evictions} |`)
    line(`| times over the limit | ${ledger.overBudget} |`)
    line(`| loads through the built-in decoder | ${ledger.platformDecodes} |`)
    line()
  }
  const locks = lockIns(inSession)
  if (locks.count > 0) {
    line(
      `Lock-in: ${locks.ready} of ${locks.count} upcoming records had their deck ready when they were locked in${locks.late.length > 0 ? `; not ready: ${locks.late.map((entry) => `${relative(entry.atMs)} (${entry.deck ?? 'no deck'})`).join(', ')}` : ''}.`,
    )
    line()
  }

  const waits = ledgerWaits(run.sessionLog)
  if (run.sessionLog) {
    const longest = waits.reduce((max, wait) => Math.max(max, wait.seconds), 0)
    line(
      waits.length === 0
        ? 'Audio-memory waits in the session log: none.'
        : `Audio-memory waits in the session log: ${waits.length}, longest ${longest.toFixed(1)} s (${longest > MAX_LEDGER_WAIT_SEC ? `**over the ${MAX_LEDGER_WAIT_SEC} s limit**` : `limit ${MAX_LEDGER_WAIT_SEC} s`}).`,
    )
    line()
  }
  if (run.stopRelease) {
    line(
      run.stopRelease.zeroAfterMs !== null
        ? `After Stop the audio-memory ledger was back to 0 after ${(run.stopRelease.zeroAfterMs / 1000).toFixed(1)} s (limit ${STOP_RELEASE_MS / 1000} s).`
        : `**After Stop the audio-memory ledger still held ${mb(run.stopRelease.residualBytes)} at ${STOP_RELEASE_MS / 1000} s** (it must return to 0).`,
    )
    line()
  }
  const soak = soakOf(run, inSession)
  if (soak) {
    line('## Soak')
    line()
    line(
      `${soak.hours} hours (session ${seconds(sessionEndMs - sessionStartMs)}), sampled every ${run.soak.intervalMs / 1000} s. Growth is the least-squares slope of the per-minute medians from the end of the ${(soak.warmupMs / 60_000).toFixed(0)}-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than ${SOAK_MAX_GROWTH_MB_PER_HOUR} MB/h and peaks at most ${mb(TARGETS.peakBytes)}.`,
    )
    line()
    line('| | growth after warm-up | per-minute medians | |')
    line('|---|---|---|---|')
    const growth = (value) => (value.mbPerHour === null ? '—' : `${value.mbPerHour.toFixed(2)} ± ${value.standardError.toFixed(2)} MB/h`)
    line(`| app renderer | ${growth(soak.renderer)} | ${soak.renderer.minutes} | ${soak.renderer.mbPerHour === null ? '**not measurable**' : verdict(soak.renderer.mbPerHour < SOAK_MAX_GROWTH_MB_PER_HOUR)} |`)
    line(`| app renderer less the audio the app holds (no deck-to-deck noise) | ${growth(soak.rest)} | ${soak.rest.minutes} | reported |`)
    line(`| decode helper (minutes with one) | ${growth(soak.helper)} | ${soak.helper.minutes} | reported |`)
    line(`| whole app | ${growth(soak.wholeApp)} | ${soak.wholeApp.minutes} | reported |`)
    line()
    line('| hour | renderer median | renderer peak | samples |')
    line('|---|---|---|---|')
    for (const hour of soak.hourly) line(`| ${hour.hour}–${hour.hour + 1} | ${mb(hour.median)} | ${mb(hour.peak)} | ${hour.samples} |`)
    line()
    line('Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.')
    line()
  }

  line('## What the renderer held at its peak')
  line()
  breakdownTable(
    `At ${relative(stats.peakAtMs)}, ${mb(stats.peak)} (${stats.peakSample.engine?.blend ? 'during a blend' : 'no blend playing'}; session ${stats.peakSample.session?.status}; screen: ${stats.peakSample.screen}):`,
    stats.peakSample,
  )
  const blendPeak = summarize(inSession.filter((sample) => sample.engine?.blend))
  if (blendPeak && blendPeak.peakAtMs !== stats.peakAtMs) {
    breakdownTable(`The highest point during a blend, at ${relative(blendPeak.peakAtMs)}: ${mb(blendPeak.peak)} (screen: ${blendPeak.peakSample.screen}):`, blendPeak.peakSample)
  }

  line('## Each preparation')
  line()
  line(`${preparations.filter((event) => event.ran).length} preparations ran (${preparations.filter((event) => !event.ran).length} more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).`)
  line()
  line('| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |')
  line('|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const event of preparations.filter((candidate) => candidate.ran)) {
    line(
      `| ${relative(event.decodeStartMs ?? event.startMs)} | ${event.title} | ${event.format} | ${event.decodedBytes > 0 ? mb(event.decodedBytes) : '—'} | ${event.blend ? 'yes' : 'no'} | ${event.otherDecode ? 'yes' : 'no'} | ${mb(event.before)} | ${mb(event.floor)} | ${mb(event.peak)} | ${mb(event.peak !== undefined && event.floor !== undefined ? event.peak - event.floor : undefined)} | ${seconds(event.endMs - (event.decodeStartMs ?? event.startMs))} | ${event.inHelper ? 'helper' : 'renderer'} | ${mb(event.helperPeak)} |`,
    )
  }
  line()
  const byFormat = new Map()
  for (const event of preparations.filter((candidate) => candidate.ran && candidate.peak !== undefined && candidate.floor !== undefined)) {
    const list = byFormat.get(event.format) ?? []
    list.push(event)
    byFormat.set(event.format, list)
  }
  if (byFormat.size > 0) {
    line('Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:')
    line()
    line('| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |')
    line('|---|---|---|---|---|---|---|---|')
    for (const [format, list] of [...byFormat].sort((a, b) => a[0].localeCompare(b[0]))) {
      const alone = list.filter((event) => !event.otherDecode).map((event) => event.peak - event.floor).sort((a, b) => a - b)
      const blendPeaks = list.filter((event) => event.blend).map((event) => event.peak)
      const helperPeaks = list.map((event) => event.helperPeak).filter((value) => value !== undefined).sort((a, b) => a - b)
      line(
        `| ${format} | ${list.length} (${alone.length}) | ${alone.length ? mb(quantile(alone, 0.5)) : '—'} | ${alone.length ? mb(alone[alone.length - 1]) : '—'} | ${mb(Math.max(...list.map((event) => event.peak)))} | ${blendPeaks.length ? mb(Math.max(...blendPeaks)) : '—'} | ${helperPeaks.length ? mb(quantile(helperPeaks, 0.5)) : '—'} | ${helperPeaks.length ? mb(helperPeaks[helperPeaks.length - 1]) : '—'} |`,
      )
    }
    line()
  }

<<<<<<< HEAD
  const factors = decodeFactors(preparations, run.records, { contextRate: run.golden?.contextRate, ...(run.osName ? { platform: platformOfOs(run.osName) } : {}) })
=======
  const factors = decodeFactors(preparations, run.records, { contextRate: run.golden?.contextRate })
>>>>>>> origin/main
  if (factors) {
    line('## Platform-decode factor')
    line()
    line(
<<<<<<< HEAD
      `The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts \`predictSpikeBytes\`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above ${DRIFT_FLAG_SHARE * 100}% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than ${UNDER_PREDICTION_SHARE * 100}% above it is flagged too (a decode that needed more than the gate let it start on).`,
=======
      `The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts \`predictSpikeBytes\`). Medians over the preparations that had the helper to themselves. A drift above ${DRIFT_FLAG_SHARE * 100}% either way is flagged, not failed (issue #16, "Risk: estimates drift").`,
>>>>>>> origin/main
    )
    line()
    if (factors.length === 0) line('No preparation had the decode helper to itself, so no factor was measured.')
    else {
<<<<<<< HEAD
      line('| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |')
      line('|---|---|---|---|---|---|---|---|---|')
      for (const row of factors)
        line(
          `| ${row.format} | ${row.preparations} | ${mb(row.decodedBytes)} | ${mb(row.helperPeak)} / ${mb(row.highestPeak)} | ${mb(row.predictedBytes)} | ${row.measured.toFixed(2)} / ${row.highest.toFixed(2)} | ${row.predicted.toFixed(2)} | ${signed(row.drift)} / ${signed(row.highestDrift)} | ${row.flagged ? '**FLAGGED**' : `within ${DRIFT_FLAG_SHARE * 100}%`} |`,
=======
      line('| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |')
      line('|---|---|---|---|---|---|---|---|---|')
      for (const row of factors)
        line(
          `| ${row.format} | ${row.preparations} | ${mb(row.decodedBytes)} | ${mb(row.helperPeak)} | ${mb(row.predictedBytes)} | ${row.measured.toFixed(2)} | ${row.predicted.toFixed(2)} | ${row.drift > 0 ? '+' : ''}${(row.drift * 100).toFixed(0)}% | ${row.flagged ? '**FLAGGED**' : 'within 20%'} |`,
>>>>>>> origin/main
        )
    }
    line()
  }

  if (run.events.length > 0) {
    line('## Other events')
    line()
    line('| at | event | renderer peak in it |')
    line('|---|---|---|')
    for (const event of run.events) {
      const peak = event.toMs !== undefined ? peakBetween(samples, event.atMs, event.toMs) : undefined
      line(`| ${relative(event.atMs)} | ${event.what} | ${peak ? mb(peak.value) : ''} |`)
    }
    line()
  }
  if (run.golden) {
    line('## Decode helper against the app window (golden check)')
    line()
    line(
      `Before the session, every record of the crate was decoded (whole) and prepared (its first play, ${run.golden.targetBpm} BPM) once in a decode helper and once in the app window, at ${run.golden.contextRate} Hz, and the results compared by SHA-256 of their samples (the deck's with its span).`,
    )
    line()
    line('| record | format | decode: same | decoded | prepare: same | prepared | helper stages |')
    line('|---|---|---|---|---|---|---|')
    for (const result of run.golden.results) {
      if (result.error) {
        line(`| ${run.titles?.[result.recordId] ?? result.recordId} | | **error** | ${result.error} | | | |`)
        continue
      }
      const side = (pair) => `${pair.helper.sha256.slice(0, 12)}… ${pair.helper.channels} × ${pair.helper.frames.toLocaleString('en-US')} at ${pair.helper.sampleRate} Hz${pair.same ? '' : ` (app window: ${pair.here.sha256.slice(0, 12)}…, ${pair.here.frames.toLocaleString('en-US')} frames)`}`
      line(`| ${run.titles?.[result.recordId] ?? result.title} | ${result.format} | ${result.decode.same ? 'yes' : '**NO**'} | ${side(result.decode)} | ${result.prepare.same ? 'yes' : '**NO**'} | ${side(result.prepare)} | ${result.stages.join(' → ')} |`)
    }
    line()
  }
  if (run.notes.length > 0) {
    line('## Notes')
    line()
    for (const note of run.notes) line(`- ${note}`)
    line()
  }
  return lines.join('\n') + '\n'
}

/** The share of the session's samples the gate may leave out for want of the renderer's private figure. */
export const MAX_LEFT_OUT_SHARE = 0.01

/**
 * The gate of the nightly benchmark (issue #16, step 9): the session's renderer figures against the #16 targets, with
 * the decode helper's and the whole app's next to them (reported, never gated: the whole-app goal is a follow-up
 * issue). `failures` is empty when every renderer target is met. A run without samples of the app window fails: a gate
 * that measured nothing must not pass.
 */
export function gateOf(run, { medianGate = true } = {}) {
  const { sessionStartMs, sessionEndMs } = run
  const { samples } = consistentSamples(run.samples)
  const inSession = samples.filter((sample) => sample.atMs >= sessionStartMs && sample.atMs <= sessionEndMs)
  const stats = summarize(inSession)
  const side = processesSideBySide(inSession)
  const steady = steadyState(inSession)
  const failures = []
  // Samples left out for want of the private figure are not measured: a few (a read that had not answered yet) are
  // harmless, but a gate over a run that lost many of them would pass on what it did not see.
  const withRenderer = run.samples.filter((sample) => sample.renderer && sample.atMs >= sessionStartMs && sample.atMs <= sessionEndMs).length
  const leftOut = withRenderer - (stats?.count ?? 0)
  if (withRenderer > 0 && leftOut / withRenderer > MAX_LEFT_OUT_SHARE)
    failures.push(`${percent(leftOut / withRenderer)} of the session's samples had no ${metricName(samples, run.osName)} for the renderer (at most ${percent(MAX_LEFT_OUT_SHARE)} may be left out)`)
  if (!stats) failures.push('no sample of the app window was taken during the session')
  else {
    if (medianGate && stats.median > TARGETS.medianBytes) failures.push(`renderer median ${mb(stats.median)} is over the target of ${mb(TARGETS.medianBytes)}`)
    if (stats.peak > TARGETS.peakBytes) failures.push(`renderer peak ${mb(stats.peak)} is over the target of ${mb(TARGETS.peakBytes)}`)
    if (stats.aboveShare > TARGETS.above500Share) failures.push(`the renderer spent ${percent(stats.aboveShare)} of the session above 500 MB; the target is at most ${percent(TARGETS.above500Share)}`)
  }
  // Issue #16, C7/C8 (step 10b): every upcoming record's deck ready when it was locked in, and no audio-memory wait
  // over 10 s. A run without a lock-in (a session shorter than one record) has nothing to say here and is not failed.
  const locks = lockIns(inSession)
  const clock = (ms) => `${Math.floor((ms - sessionStartMs) / 60000)}:${String(Math.floor(((ms - sessionStartMs) % 60000) / 1000)).padStart(2, '0')}`
  if (locks.late.length > 0)
    failures.push(`${locks.late.length} of ${locks.count} lock-ins found the next deck not ready (${locks.late.map((entry) => `${clock(entry.atMs)}: ${entry.deck ?? 'no deck'}`).join(', ')})`)
  const waits = ledgerWaits(run.sessionLog)
  const longestWait = waits.reduce((longest, wait) => (!longest || wait.seconds > longest.seconds ? wait : longest), null)
  const overlong = waits.filter((wait) => wait.seconds > MAX_LEDGER_WAIT_SEC)
  if (overlong.length > 0) failures.push(`${overlong.length} audio-memory ${overlong.length === 1 ? 'wait was' : 'waits were'} longer than ${MAX_LEDGER_WAIT_SEC} s (longest: "${longestWait.line}")`)
  const preparations = preparationEvents(samples).filter((event) => event.ran && event.startMs >= sessionStartMs - 1000 && event.startMs <= sessionEndMs)
<<<<<<< HEAD
  const factors = decodeFactors(preparations, run.records, { contextRate: run.golden?.contextRate, ...(run.osName ? { platform: platformOfOs(run.osName) } : {}) })
=======
  const factors = decodeFactors(preparations, run.records, { contextRate: run.golden?.contextRate })
>>>>>>> origin/main
  // The soak (issue #16, C10): growth after the warm-up, and the ledger back to 0 within 2 s of Stop.
  const soak = soakOf(run, inSession)
  if (soak) {
    if (soak.renderer.mbPerHour === null) failures.push('the soak had too few minutes after its warm-up to measure growth')
    else if (!(soak.renderer.mbPerHour < SOAK_MAX_GROWTH_MB_PER_HOUR)) failures.push(`the renderer grew ${soak.renderer.mbPerHour.toFixed(2)} MB/h after the warm-up; the target is below ${SOAK_MAX_GROWTH_MB_PER_HOUR} MB/h`)
  }
  if (run.stopRelease && run.stopRelease.zeroAfterMs === null)
    failures.push(`the audio-memory ledger still held ${mb(run.stopRelease.residualBytes)} ${STOP_RELEASE_MS / 1000} s after Stop (it must return to 0)`)
  const figures = (value) => (value ? { median: value.median, p95: value.p95, peak: value.peak } : null)
  return {
    medianGated: medianGate,
    lockIns: locks.count > 0 ? { count: locks.count, ready: locks.ready } : null,
    longestWaitSec: longestWait?.seconds ?? null,
    waits: waits.length,
    decodeFactors: factors,
    soak: soak
      ? { mbPerHour: soak.renderer.mbPerHour, standardError: soak.renderer.standardError, restMbPerHour: soak.rest.mbPerHour, restStandardError: soak.rest.standardError, minutes: soak.renderer.minutes, hours: soak.hours, warmupMs: soak.warmupMs }
      : null,
    stopRelease: run.stopRelease ?? null,
    metric: metricName(samples, run.osName),
    renderer: stats ? { median: stats.median, p95: stats.p95, peak: stats.peak, aboveShare: stats.aboveShare, samples: stats.count, maxGapMs: stats.maxGapMs } : null,
    steadyRenderer: steady?.renderer ?? null,
    helper: figures(side.helper),
    helperPresentShare: side.presentShare,
    wholeApp: figures(side.wholeApp),
    targets: TARGETS,
    failures,
  }
}

/** The gate as a short Markdown table, for a CI job's summary page. */
export function renderGate(gate, title) {
  const lines = [`### ${title}`, '']
  lines.push(`${gate.failures.length === 0 ? '**Renderer targets met.**' : `**Renderer targets MISSED:** ${gate.failures.join('; ')}.`} Figures are ${gate.metric}; the helper and whole-app figures are reported, not gated.`)
  lines.push('')
  lines.push('| | median | 95th percentile | peak | time above 500 MB |')
  lines.push('|---|---|---|---|---|')
  const row = (name, value, above) => lines.push(`| ${name} | ${mb(value?.median)} | ${mb(value?.p95)} | ${mb(value?.peak)} | ${above ?? ''} |`)
  row(`app renderer (target: median ≤ ${mb(TARGETS.medianBytes)}, peak ≤ ${mb(TARGETS.peakBytes)}, ≤ ${percent(TARGETS.above500Share)} above 500 MB)`, gate.renderer, gate.renderer ? percent(gate.renderer.aboveShare) : '—')
  row(`decode helper (while one existed: ${percent(gate.helperPresentShare)} of samples)`, gate.helper)
  row('whole app', gate.wholeApp)
  lines.push('')
  if (gate.steadyRenderer !== null) lines.push(`Renderer in the steady state (nothing being decoded or prepared): ${mb(gate.steadyRenderer)} median.`, '')
  if (gate.medianGated === false) lines.push(`The median is gated over the night's runs together (peak of their medians ≤ ${mb(TARGETS.medianBytes)} + ${(MEDIAN_TOLERANCE_SHARE * 100).toFixed(0)}%), not per run.`, '')
  lines.push(
    `Lock-ins with the next deck ready: ${gate.lockIns ? `${gate.lockIns.ready} of ${gate.lockIns.count}` : 'none in this session'}. Audio-memory waits: ${gate.waits ?? 0}${gate.longestWaitSec !== null && gate.longestWaitSec !== undefined ? `, longest ${gate.longestWaitSec.toFixed(1)} s` : ''} (at most ${MAX_LEDGER_WAIT_SEC} s).${
      gate.stopRelease ? ` Ledger after Stop: ${gate.stopRelease.zeroAfterMs !== null ? `0 after ${(gate.stopRelease.zeroAfterMs / 1000).toFixed(1)} s` : `**${mb(gate.stopRelease.residualBytes)} still held after ${STOP_RELEASE_MS / 1000} s**`}.` : ''
    }`,
    '',
  )
  if (gate.soak)
    lines.push(
      `Soak: ${gate.soak.hours} h, growth after the ${(gate.soak.warmupMs / 60_000).toFixed(0)}-minute warm-up ${gate.soak.mbPerHour === null ? 'not measurable' : `${gate.soak.mbPerHour.toFixed(2)} ± ${gate.soak.standardError.toFixed(2)} MB/h`} over ${gate.soak.minutes} per-minute medians (target below ${SOAK_MAX_GROWTH_MB_PER_HOUR} MB/h); less the audio the app holds: ${gate.soak.restMbPerHour === null ? '—' : `${gate.soak.restMbPerHour.toFixed(2)} ± ${gate.soak.restStandardError.toFixed(2)} MB/h`}.`,
      '',
    )
  const flags = driftFlags(gate.decodeFactors)
<<<<<<< HEAD
  if (gate.decodeFactors) lines.push(flags.length > 0 ? `**Decode-factor drift above ${DRIFT_FLAG_SHARE * 100}% or over the estimate (flagged, not failed):** ${flags.join('; ')}.` : `Decode-factor drift: within ${DRIFT_FLAG_SHARE * 100}% for every format measured, and no preparation over the estimate (${gate.decodeFactors.map((row) => row.format).join(', ') || 'none'}).`, '')
=======
  if (gate.decodeFactors) lines.push(flags.length > 0 ? `**Decode-factor drift above ${DRIFT_FLAG_SHARE * 100}% (flagged, not failed):** ${flags.join('; ')}.` : `Decode-factor drift: within ${DRIFT_FLAG_SHARE * 100}% for every format measured (${gate.decodeFactors.map((row) => row.format).join(', ') || 'none'}).`, '')
>>>>>>> origin/main
  return lines.join('\n') + '\n'
}

// ---- Step 10b: the decode-factor drift flag, the lock-in and wait gate, three runs, the soak -------------------------

/**
 * The decode helper's predicted spike: a copy of `predictSpikeBytes` in src/main/deckBuilder.ts (the figure its
 * free-memory gate launches a helper on), kept here because this script runs in plain Node, which cannot import the
 * app's TypeScript. scripts/memory-report.test.mjs checks the copy against the original, so the two cannot drift
 * apart unnoticed. Since #16 step 4b these are the only estimates of Chromium's decoder memory the app makes: the
 * renderer's audio-memory ledger (engine/memoryBudget.ts, `estimatePreparationBytes`) holds the app's own buffers and
 * leaves the platform decoder out, because that decode no longer happens in the app window.
 */
export const HELPER_BASE_BYTES = 60 * MB
<<<<<<< HEAD
const SPIKE_FORMAT_OF = { m4a: 'm4a', mp4: 'm4a', aac: 'm4a', mp3: 'mp3', flac: 'flac', ogg: 'ogg', wav: 'pcm', aiff: 'pcm', aif: 'pcm' }
/** MB per minute of audio, per platform and format (#16 step 10e; the derivation is in benchmarks/memory/README.md). */
export const SPIKE_MB_PER_MINUTE = {
  darwin: { m4a: 145, flac: 100, mp3: 95, ogg: 95, pcm: 35 },
  win32: { m4a: 115, flac: 55, mp3: 55, ogg: 60, pcm: 25 },
  linux: { m4a: 65, flac: 45, mp3: 45, ogg: 50, pcm: 25 },
}
const UNKNOWN_DURATION_SEC = 600

function spikeRowOf(platform) {
  const own = SPIKE_MB_PER_MINUTE[platform]
  if (own) return own
  const rows = Object.values(SPIKE_MB_PER_MINUTE)
  return Object.fromEntries(Object.keys(rows[0]).map((format) => [format, Math.max(...rows.map((row) => row[format]))]))
}

/** A report's `osName` ('windows', 'macos', 'linux') as `process.platform`: the spike table's rows are per platform. */
export const platformOfOs = (osName) => ({ windows: 'win32', macos: 'darwin', linux: 'linux' })[osName] ?? osName

export function predictedSpikeBytes(facts, platform = process.platform) {
  const minutes = (facts?.durationSec && facts.durationSec > 0 ? facts.durationSec : UNKNOWN_DURATION_SEC) / 60
  const perMinute = spikeRowOf(platform)[SPIKE_FORMAT_OF[(facts?.format ?? '').toLowerCase()] ?? 'm4a'] * MB
=======
export const SPIKE_BYTES_PER_MINUTE = { m4a: 120 * MB, mp4: 120 * MB, aac: 120 * MB, wav: 35 * MB, aiff: 35 * MB, aif: 35 * MB }
export const DEFAULT_SPIKE_BYTES_PER_MINUTE = 60 * MB
const UNKNOWN_DURATION_SEC = 600

export function predictedSpikeBytes(facts) {
  const minutes = (facts?.durationSec && facts.durationSec > 0 ? facts.durationSec : UNKNOWN_DURATION_SEC) / 60
  const perMinute = SPIKE_BYTES_PER_MINUTE[(facts?.format ?? '').toLowerCase()] ?? DEFAULT_SPIKE_BYTES_PER_MINUTE
>>>>>>> origin/main
  return HELPER_BASE_BYTES + Math.round(minutes * perMinute) + Math.max(0, facts?.sizeBytes ?? 0)
}

/** Issue #16, "Risk: estimates drift": the report flags a format whose measured factor is this far off the estimate. */
export const DRIFT_FLAG_SHARE = 0.2
<<<<<<< HEAD
/**
 * The estimate is the free-memory gate's upper bound (#16 step 10e), so a single preparation above it matters even
 * when the median is well inside 20%: the highest measured factor is flagged once it is more than this above the
 * estimate.
 */
export const UNDER_PREDICTION_SHARE = 0.03
=======
>>>>>>> origin/main

/** WAV and AIFF are decoded at the file's own rate (src/renderer/src/audio/decode.ts); the rest at the context rate. */
const decodesAtFileRate = (format) => ['wav', 'aiff', 'aif'].includes((format ?? '').toLowerCase())

/**
 * The platform-decode factor per format, measured this run (issue #16: "the benchmark re-measures it every nightly
 * run, and the report flags a drift above 20%"): the decode helper's peak during a deck preparation over the bytes of
 * the record decoded whole (seconds × decode rate × channels × 4), against the same ratio for the helper's predicted
<<<<<<< HEAD
 * spike (`predictedSpikeBytes`, on the platform the run was measured on). Only preparations that ran in the helper
 * with the decoder to themselves count (an overlapping audition or analysis decode would add its own memory).
 * `records` gives each record's facts as the library knows them: { format, sizeBytes, durationSec, sampleRate,
 * channels }. A drift above zero means the helper needed more than the gate assumed (the risk: a launch on too little
 * free memory); below zero, less (the gate waits longer than it needs to). Both are flagged past 20%; neither fails a
 * run. Since the estimate is an upper bound, the median sits below it by design (5–20% on the runs it was derived
 * from), and the highest factor is reported beside it: a highest above the estimate is flagged on its own.
 */
export function decodeFactors(preparations, records, { contextRate = 48000, platform = process.platform } = {}) {
=======
 * spike (`predictedSpikeBytes`). Only preparations that ran in the helper with the decoder to themselves count (an
 * overlapping audition or analysis decode would add its own memory). `records` gives each record's facts as the
 * library knows them: { format, sizeBytes, durationSec, sampleRate, channels }. A drift above zero means the helper
 * needed more than the gate assumed (the risk: a launch on too little free memory); below zero, less (the gate waits
 * longer than it needs to). Both are flagged past 20%; neither fails a run.
 */
export function decodeFactors(preparations, records, { contextRate = 48000 } = {}) {
>>>>>>> origin/main
  if (!records) return null
  const byFormat = new Map()
  for (const event of preparations) {
    const facts = records[event.recordId]
    if (!event.ran || !event.inHelper || event.otherDecode || event.helperPeak === undefined || !facts?.durationSec) continue
    const format = (facts.format ?? event.format ?? '').toLowerCase()
    const rate = decodesAtFileRate(format) ? facts.sampleRate || contextRate : contextRate
    const decodedBytes = facts.durationSec * rate * (facts.channels || 2) * 4
<<<<<<< HEAD
    const predictedBytes = predictedSpikeBytes(facts, platform)
    const list = byFormat.get(format) ?? []
    list.push({ measured: event.helperPeak / decodedBytes, predicted: predictedBytes / decodedBytes, helperPeak: event.helperPeak, predictedBytes, decodedBytes })
=======
    const list = byFormat.get(format) ?? []
    list.push({ measured: event.helperPeak / decodedBytes, predicted: predictedSpikeBytes(facts) / decodedBytes, helperPeak: event.helperPeak, predictedBytes: predictedSpikeBytes(facts), decodedBytes })
>>>>>>> origin/main
    byFormat.set(format, list)
  }
  const median = (values) => quantile([...values].sort((a, b) => a - b), 0.5)
  return [...byFormat]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([format, list]) => {
      const measured = median(list.map((entry) => entry.measured))
      const predicted = median(list.map((entry) => entry.predicted))
      const drift = measured / predicted - 1
<<<<<<< HEAD
      // The preparation that came closest to (or went over) its own estimate.
      const worst = list.reduce((top, entry) => (entry.measured / entry.predicted > top.measured / top.predicted ? entry : top))
      const highestDrift = worst.measured / worst.predicted - 1
      const underPredicted = highestDrift > UNDER_PREDICTION_SHARE
=======
>>>>>>> origin/main
      return {
        format,
        preparations: list.length,
        decodedBytes: median(list.map((entry) => entry.decodedBytes)),
        helperPeak: median(list.map((entry) => entry.helperPeak)),
<<<<<<< HEAD
        highestPeak: Math.max(...list.map((entry) => entry.helperPeak)),
        predictedBytes: median(list.map((entry) => entry.predictedBytes)),
        measured,
        highest: worst.measured,
        predicted,
        drift,
        highestDrift,
        underPredicted,
        flagged: Math.abs(drift) > DRIFT_FLAG_SHARE || underPredicted,
=======
        predictedBytes: median(list.map((entry) => entry.predictedBytes)),
        measured,
        predicted,
        drift,
        flagged: Math.abs(drift) > DRIFT_FLAG_SHARE,
>>>>>>> origin/main
      }
    })
}

/** One line per flagged format, for a summary. */
export const driftFlags = (factors) =>
  (factors ?? [])
    .filter((row) => row.flagged)
<<<<<<< HEAD
    .map((row) =>
      Math.abs(row.drift) > DRIFT_FLAG_SHARE
        ? `${row.format}: measured ${row.measured.toFixed(2)}× the decoded bytes, estimated ${row.predicted.toFixed(2)}× (${signed(row.drift)}; the helper ${row.drift > 0 ? 'needed more than' : 'needed less than'} the free-memory gate assumes)`
        : `${row.format}: the highest preparation measured ${row.highest.toFixed(2)}× the decoded bytes, ${signed(row.highestDrift)} over its estimate (the free-memory gate's upper bound; the median, ${signed(row.drift)}, is within ${DRIFT_FLAG_SHARE * 100}%)`,
    )

/** A share as a signed percentage: +32%, -42%. */
const signed = (share) => `${share > 0 ? '+' : ''}${(share * 100).toFixed(0)}%`
=======
    .map((row) => `${row.format}: measured ${row.measured.toFixed(2)}× the decoded bytes, estimated ${row.predicted.toFixed(2)}× (${row.drift > 0 ? '+' : ''}${(row.drift * 100).toFixed(0)}%; the helper ${row.drift > 0 ? 'needed more than' : 'needed less than'} the free-memory gate assumes)`)
>>>>>>> origin/main

/**
 * Every audio-memory wait the session log reports (the engine logs each wait over a second, MixEngine; Prepare's
 * audition each wait at all, prepare/audition.ts), in seconds, with the line.
 */
export function ledgerWaits(sessionLog) {
  const waits = []
  for (const line of sessionLog ?? []) {
    const match = /\bwaited ([\d.]+) s (?:for|to load)\b/.exec(line)
    if (match) waits.push({ seconds: Number(match[1]), line })
  }
  return waits
}

/** How many lines the session keeps (MAX_LOG_ENTRIES in src/core/session.ts). */
export const SESSION_LOG_CAPACITY = 500

/**
 * Adds to `into` (the log gathered so far) the lines of `latest` (the session's last `capacity` lines, newest last)
 * it does not have yet. The two overlap where the end of `into` equals the start of `latest`; the longest such overlap
 * is taken, so a line that repeats (the log has no timestamps) is not mistaken for the join. Returns false when lines
 * may have been missed: `latest` is full and nothing in it overlaps what was gathered, so the session dropped lines
 * between the two reads. A soak outlives the session's log, which is why the driver gathers it as it goes.
 */
export function mergeLog(into, latest, capacity = SESSION_LOG_CAPACITY) {
  for (let overlap = Math.min(into.length, latest.length); overlap > 0; overlap--) {
    let same = true
    for (let i = 0; i < overlap && same; i++) same = into[into.length - overlap + i] === latest[i]
    if (same) {
      into.push(...latest.slice(overlap))
      return true
    }
  }
  const complete = into.length === 0 || latest.length < capacity
  into.push(...latest)
  return complete
}

/** Issue #16: "no ledger wait exceeds 10 s". */
export const MAX_LEDGER_WAIT_SEC = 10

/** C31: the nightly gate's tolerance on the peak of the runs' medians (issue #16, test plan). */
export const MEDIAN_TOLERANCE_SHARE = 0.1

/**
 * The nightly gate over several runs on one runner (issue #16, test plan: "GitHub runners are noisy, so the gate uses
 * the peak of three runs' medians plus a fixed 10% tolerance, recorded in the report"). Read as: the highest of the
 * runs' renderer medians must be at most the median target plus 10% (400 MB → 440 MB). Every per-run gate (peak, time
 * above 500 MB, lock-ins, waits, helper checks) still applies to each run on its own. `gates` are `gateOf` results.
 */
export function combineRuns(gates, { tolerance = MEDIAN_TOLERANCE_SHARE } = {}) {
  const medians = gates.map((gate) => gate.renderer?.median)
  const measured = medians.filter((value) => value !== undefined)
  const peakOfMedians = measured.length > 0 ? Math.max(...measured) : undefined
  const thresholdBytes = TARGETS.medianBytes * (1 + tolerance)
  const failures = []
  if (measured.length < gates.length || gates.length === 0) failures.push(`${gates.length - measured.length} of ${gates.length} runs measured no renderer median`)
  else if (peakOfMedians > thresholdBytes) failures.push(`the peak of the ${gates.length} runs' renderer medians, ${mb(peakOfMedians)}, is over ${mb(TARGETS.medianBytes)} + ${(tolerance * 100).toFixed(0)}% = ${mb(thresholdBytes)}`)
  gates.forEach((gate, index) => {
    for (const failure of gate.failures) failures.push(`run ${index + 1}: ${failure}`)
  })
  return { runs: gates.length, medians, peakOfMedians, tolerance, thresholdBytes, failures }
}

/** The combined gate as Markdown: one row per run, the verdict, and the flags (drift) that do not fail. */
export function renderCombined(combined, gates, title) {
  const lines = [`### ${title}`, '']
  lines.push(
    combined.failures.length === 0
      ? `**Gate passed.** Peak of the ${combined.runs} runs' renderer medians: ${mb(combined.peakOfMedians)} ≤ ${mb(TARGETS.medianBytes)} + ${(combined.tolerance * 100).toFixed(0)}% tolerance = ${mb(combined.thresholdBytes)}.`
      : `**Gate FAILED:** ${combined.failures.join('; ')}.`,
  )
  lines.push('')
  lines.push(`Per run (${gates[0]?.metric ?? 'renderer'}; each run is also gated on its own peak ≤ ${mb(TARGETS.peakBytes)}, ≤ ${percent(TARGETS.above500Share)} above 500 MB, every lock-in ready and no ledger wait over ${MAX_LEDGER_WAIT_SEC} s; the helper and whole app are reported, not gated):`)
  lines.push('')
  lines.push('| run | renderer median | p95 | peak | above 500 MB | lock-ins ready | longest wait | helper peak | whole app peak | run gate |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  gates.forEach((gate, index) => {
    lines.push(
      `| ${index + 1} | ${mb(gate.renderer?.median)} | ${mb(gate.renderer?.p95)} | ${mb(gate.renderer?.peak)} | ${gate.renderer ? percent(gate.renderer.aboveShare) : '—'} | ${gate.lockIns ? `${gate.lockIns.ready} of ${gate.lockIns.count}` : '—'} | ${gate.longestWaitSec !== undefined && gate.longestWaitSec !== null ? `${gate.longestWaitSec.toFixed(1)} s` : 'none'} | ${mb(gate.helper?.peak)} | ${mb(gate.wholeApp?.peak)} | ${gate.failures.length === 0 ? 'passed' : '**failed**'} |`,
    )
  })
  lines.push('')
  // One row per format, one column per run: the drift of the measured platform-decode factor from the estimate.
  const formats = [...new Set(gates.flatMap((gate) => (gate.decodeFactors ?? []).map((row) => row.format)))].sort()
  const flagged = gates.some((gate) => (gate.decodeFactors ?? []).some((row) => row.flagged))
  if (formats.length === 0) lines.push('Decode-factor drift: no preparation had the decode helper to itself, so none was measured.')
  else {
    lines.push(
      flagged
<<<<<<< HEAD
        ? `**Decode-factor drift above ${DRIFT_FLAG_SHARE * 100}%, or a preparation over the estimate (flagged, not failed).** The decode helper's median peak over the decoded record's bytes, against the helper's estimate (\`predictSpikeBytes\`, an upper bound): + means it needed more than estimated (a launch on too little free memory), − less; "highest" is the preparation closest to its estimate.`
        : `Decode-factor drift: within ${DRIFT_FLAG_SHARE * 100}% of the helper's estimate for every format measured, and no preparation over it.`,
=======
        ? `**Decode-factor drift above ${DRIFT_FLAG_SHARE * 100}% (flagged, not failed).** The decode helper's peak over the decoded record's bytes, against the helper's estimate (\`predictSpikeBytes\`): + means it needed more than estimated (a launch on too little free memory), − less.`
        : `Decode-factor drift: within ${DRIFT_FLAG_SHARE * 100}% of the helper's estimate for every format measured.`,
>>>>>>> origin/main
    )
    lines.push('')
    lines.push(`| format | ${gates.map((_, index) => `run ${index + 1}`).join(' | ')} |`)
    lines.push(`|---|${gates.map(() => '---').join('|')}|`)
    for (const format of formats) {
      const cells = gates.map((gate) => {
        const row = (gate.decodeFactors ?? []).find((candidate) => candidate.format === format)
        if (!row) return '—'
<<<<<<< HEAD
        const text = `${row.drift > 0 ? '+' : '−'}${Math.abs(row.drift * 100).toFixed(0)}% (${row.measured.toFixed(2)}× vs ${row.predicted.toFixed(2)}×${row.highestDrift === undefined ? '' : `; highest ${row.highestDrift > 0 ? '+' : '−'}${Math.abs(row.highestDrift * 100).toFixed(0)}%`})`
=======
        const text = `${row.drift > 0 ? '+' : '−'}${Math.abs(row.drift * 100).toFixed(0)}% (${row.measured.toFixed(2)}× vs ${row.predicted.toFixed(2)}×)`
>>>>>>> origin/main
        return row.flagged ? `**${text}**` : text
      })
      lines.push(`| ${format} | ${cells.join(' | ')} |`)
    }
  }
  lines.push('')
  return lines.join('\n') + '\n'
}

/** Soak defaults (issue #16 / #2 workstream 5): growth after a one-hour warm-up, below 1 MB per hour. */
export const SOAK_WARMUP_MS = 60 * 60_000
export const SOAK_MAX_GROWTH_MB_PER_HOUR = 1
/** "usedBytes returns to 0 within 2 s of Stop". */
export const STOP_RELEASE_MS = 2000

/** Least-squares slope (and its standard error) of y over x. */
export function slopeOf(points) {
  const n = points.length
  if (n < 3) return null
  let sx = 0
  let sy = 0
  for (const [x, y] of points) {
    sx += x
    sy += y
  }
  const mx = sx / n
  const my = sy / n
  let sxx = 0
  let sxy = 0
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2
    sxy += (x - mx) * (y - my)
  }
  if (sxx === 0) return null
  const slope = sxy / sxx
  let residual = 0
  for (const [x, y] of points) residual += (y - (my + slope * (x - mx))) ** 2
  return { slope, standardError: Math.sqrt(residual / (n - 2) / sxx), intercept: my - slope * mx }
}

/**
 * The soak's growth (issue #16: "growth < 1 MB/h … slope of per-minute medians, hours 1–12"): the per-minute medians
 * of a figure from the end of the warm-up to the end of the session, and the least-squares slope through them in MB
 * per hour. `metric` picks the figure from a sample (the renderer by default). Minutes without a sample are skipped.
 */
export function soakGrowth(samples, { startMs, endMs, warmupMs = SOAK_WARMUP_MS, metric = metricOf } = {}) {
  const from = startMs + warmupMs
  const minutes = new Map()
  for (const sample of samples) {
    if (sample.atMs < from || sample.atMs > endMs) continue
    const value = metric(sample)
    if (value === undefined) continue
    const minute = Math.floor((sample.atMs - startMs) / 60_000)
    const list = minutes.get(minute) ?? []
    list.push(value)
    minutes.set(minute, list)
  }
  const perMinute = [...minutes]
    .sort((a, b) => a[0] - b[0])
    .map(([minute, values]) => ({ minute, median: quantile([...values].sort((a, b) => a - b), 0.5) }))
  // x in hours since the start (the minute's middle), y in MB: the slope is MB per hour.
  const fit = slopeOf(perMinute.map((entry) => [(entry.minute + 0.5) / 60, entry.median / MB]))
  return {
    minutes: perMinute.length,
    spanHours: perMinute.length > 0 ? (perMinute[perMinute.length - 1].minute + 1 - perMinute[0].minute) / 60 : 0,
    mbPerHour: fit?.slope ?? null,
    standardError: fit?.standardError ?? null,
    perMinute,
  }
}

/** The soak's verdict and figures (`run.soak` = { warmupMs, hours }; `run.stopRelease` = what the driver saw after Stop). */
export function soakOf(run, inSession) {
  if (!run.soak) return null
  const range = { startMs: run.sessionStartMs, endMs: run.sessionEndMs, warmupMs: run.soak.warmupMs }
  const renderer = soakGrowth(inSession, range)
  const helper = soakGrowth(inSession, { ...range, metric: helperMetricOf })
  const wholeApp = soakGrowth(inSession, { ...range, metric: wholeAppMetricOf })
  // The renderer less the audio the app knows it holds (decks, prepared sources, preparations, the audition, the
  // analysis's record): which records happen to be on the decks moves the renderer by tens of MB from minute to
  // minute, and that noise is gone here, while a leak (memory the app no longer counts but never let go of) stays.
  // Reported beside the renderer's growth, not gated: the issue's figure is the renderer's.
  const rest = soakGrowth(inSession, { ...range, metric: (sample) => breakdownOf(sample).rest })
  const hourly = []
  for (let hour = 0; run.sessionStartMs + hour * 3_600_000 < run.sessionEndMs; hour++) {
    const inHour = inSession.filter((sample) => sample.atMs >= run.sessionStartMs + hour * 3_600_000 && sample.atMs < run.sessionStartMs + (hour + 1) * 3_600_000)
    const stats = summarize(inHour)
    if (stats) hourly.push({ hour, median: stats.median, peak: stats.peak, samples: stats.count })
  }
  return { warmupMs: run.soak.warmupMs, hours: run.soak.hours, renderer, rest, helper, wholeApp, hourly, stopRelease: run.stopRelease ?? null }
}
