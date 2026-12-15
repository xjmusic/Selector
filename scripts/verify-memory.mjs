// Measures the renderer's memory through a real session (issue #16, step 1): generates the 10-minute reference
// crate (scripts/gen-fixture.mjs --long), imports it into the built app, confirms its ground-truth structure, plays
// a session at 126 BPM with a Reroll every 15 seconds, opens one record in Prepare half-way through with a cue output
// (when the machine has a second output), and samples every process's memory every 50 ms the whole time.
//
//   pnpm verify:memory                       build, generate the crate, measure 15 minutes, write the report
//   node scripts/verify-memory.mjs [--minutes <n>] [--fixture <dir>] [--out <file.md>] [--raw <file.jsonl>]
//                                  [--interval <ms>] [--reroll <s>] [--tier low|standard] [--prepare-ahead <beats|off>]
//                                  [--audible] [--keep] [--gate] [--summary <file.md>]
//
//   --minutes <n>     session length (default 15; a quick local or CI run can use 2 or 3)
//   --fixture <dir>   use (or create) the crate in <dir> instead of a temporary folder; kept afterwards
//   --out <file.md>   where the report goes (default benchmarks/memory/<date>-<os>.md)
//   --raw <file>      also write every sample as JSON lines (large: never commit it)
//   --interval <ms>   sampling interval (default 50)
//   --reroll <s>      seconds between rerolls (default 15)
//   --tier <tier>     force the audio-memory tier (SELECTOR_MEMORY_TIER): measure the low tier on a large machine
//   --prepare-ahead <beats|off>  prepare each deck after the current one this close to its transition (the session
//                     controller's `setPrepareAhead`; default PREPARE_AHEAD_BEATS), or `off`: as soon as it is planned
//   --audible         play at the usual master level; by default the master is at 0 so a run is silent
//   --keep            keep the temporary userData folder (the imported library)
//   --gate            exit code 1 when the app renderer misses a #16 target (median, peak, time above 500 MB); the
//                     decode helper's and the whole app's figures are reported beside it, never gated (issue #16,
//                     step 9: the nightly benchmark, .github/workflows/nightly-memory.yml)
//   --summary <file>  also write the renderer, helper and whole-app figures and the gate's verdict as a short
//                     Markdown table (the nightly job appends it to its summary page)
//
//   node scripts/verify-memory.mjs --rerender <file.jsonl> [--out <file.md>]
//                     writes the report again from a run's --raw samples and the <file.jsonl>.run.json beside them
//                     (after a change to scripts/memory-report.mjs; nothing is launched or measured)
//
// Needs ffmpeg on PATH (to encode the crate) and a build in out/. The app runs hidden (SELECTOR_HIDDEN=1) on a
// throwaway SELECTOR_USER_DATA with SELECTOR_MEMORY_PROBE=1, which makes the renderer install its memory probe
// (src/renderer/src/diagnostics/memoryProbe.ts); it is driven over the DevTools protocol like verify-formats.mjs.
// The renderer figure is private bytes on Windows, resident anonymous memory (RssAnon, read from /proc by the main
// process) on Linux, and on macOS the app window's own private footprint, read by its preload (Electron's process
// metrics give private bytes on Windows only). Exit code 0 when the session ran and a report was written; the #16
// targets are reported, and gated only with --gate (which also fails a run that lost more than 1% of its renderer
// samples for want of that figure). Since step 4b it also checks the decode helper: before the session every record is
// decoded and prepared in the helper and in the app window and compared by SHA-256, and the session's samples must
// show the helper in processes other than the app window's; either failing gives exit code 1.
import { execFileSync, spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, platform, release, tmpdir, totalmem } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gateOf, helperIsolation, preparationEvents, renderGate, renderReport, summarize } from './memory-report.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)

const minutes = Number(option('--minutes', '15'))
const intervalMs = Number(option('--interval', '50'))
const rerollSec = Number(option('--reroll', '15'))
const fixtureArg = option('--fixture')
const rawPath = option('--raw')
const tier = option('--tier')
const prepareAhead = option('--prepare-ahead')
const summaryPath = option('--summary')
if (prepareAhead !== undefined && prepareAhead !== 'off' && !(Number(prepareAhead) >= 0)) {
  console.error('verify-memory: --prepare-ahead must be a number of beats or off')
  process.exit(2)
}
const TARGET_BPM = 126
/** How long the Prepare screen stays open with a record loaded mid-set. */
const PREPARE_OPEN_SEC = 20
/** Sampled before the session (the idle app with the crate imported) and after Stop. */
const IDLE_SEC = 5
/** Wait after the import's garbage is collected, before the idle figure is taken. */
const SETTLE_SEC = 10
const ANALYSIS_TIMEOUT_MS = 20 * 60_000

const fail = (message) => {
  console.error(`verify-memory: ${message}`)
  process.exit(1)
}
const defaultOut = (run) => join(root, 'benchmarks', 'memory', `${run.date}-${run.osName}.md`)

const rerender = option('--rerender')
if (rerender) {
  const run = JSON.parse(readFileSync(`${rerender}.run.json`, 'utf8'))
  const samples = readFileSync(rerender, 'utf8').split('\n').filter((text) => text.trim() !== '').map((text) => JSON.parse(text))
  const outPath = option('--out', defaultOut(run))
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, renderReport({ ...run, samples }))
  console.log(`verify-memory: report written again to ${relative(root, outPath) || outPath} from ${samples.length} samples`)
  process.exit(0)
}
if (!(minutes > 0) || !(intervalMs >= 10) || !(rerollSec > 0)) fail('--minutes, --interval and --reroll must be positive numbers (interval at least 10 ms)')
if (tier !== undefined && tier !== 'low' && tier !== 'standard') fail('--tier must be low or standard')
if (!existsSync(join(root, 'out', 'main', 'index.js'))) fail('there is no build in out/. Run `pnpm build` first (or `pnpm verify:memory`, which does).')
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  fail('ffmpeg was not found on PATH. It is needed to encode the reference crate; nothing was measured.')
}

const log = (message) => console.log(`verify-memory: ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- The reference crate ------------------------------------------------------------

const fixtureDir = fixtureArg ?? mkdtempSync(join(tmpdir(), 'selector-memory-crate-'))
if (!existsSync(join(fixtureDir, 'truth.json'))) {
  log(`generating the 10-minute reference crate in ${fixtureDir} (two or three minutes)…`)
  execFileSync(process.execPath, [join(root, 'scripts', 'gen-fixture.mjs'), fixtureDir, '--long'], { stdio: 'inherit' })
}
const truth = JSON.parse(readFileSync(join(fixtureDir, 'truth.json'), 'utf8'))
if (!truth.tracks.every((track) => track.structure)) fail(`${fixtureDir} holds a crate without structure labels; generate it with --long (or remove it so this script does)`)
const folder = join(fixtureDir, 'DJ Music')

// ---- The app, hidden, with a DevTools port and the memory probe ---------------------------

const require = createRequire(import.meta.url)
const userData = mkdtempSync(join(tmpdir(), 'selector-memory-'))
// The main process's log (its "[decoder]" lines: each helper job, its free-memory gate, a slow helper start) is kept,
// with the time since the session started, and written beside the report: it is what says why a renderer peak happened
// (issue #16 step 9). Not the page's console: --enable-logging halved the sampling rate. A decode that falls back to
// the app window says so in the session log instead (audio/decode.ts).
const child = spawn(require('electron'), ['.', '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  cwd: root,
  env: { ...process.env, SELECTOR_USER_DATA: userData, SELECTOR_HIDDEN: '1', SELECTOR_MEMORY_PROBE: '1', ...(tier ? { SELECTOR_MEMORY_TIER: tier } : {}) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const appLog = []
// Set when the session starts (declared here: the app logs before the rest of the script's state exists).
let appLogStartMs
const keepAppLog = (chunk) => {
  for (const line of chunk.toString().split(/\r?\n/)) {
    if (!/\[(decoder|decode|engine|session|analysis)\]/.test(line)) continue
    const at = appLogStartMs === undefined ? 'before' : `${((Date.now() - appLogStartMs) / 1000).toFixed(1)} s`
    if (appLog.length < 5000) appLog.push(`${at}\t${line.replace(/^.*?"\[/, '[').replace(/", source: .*$/, '').slice(0, 400)}`)
  }
}
child.stdout.on('data', keepAppLog)
child.stderr.on('data', keepAppLog)
let finished = false
const cleanUp = () => {
  finished = true
  child.kill()
  setTimeout(() => {
    try {
      if (!flag('--keep')) rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      else log(`the imported library is kept in ${userData}`)
      if (!fixtureArg) rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    } catch {
      /* best effort */
    }
  }, 500)
}
child.on('exit', (code) => {
  if (!finished) fail(`the app exited on its own (code ${code}) before the measurement was done`)
})

const port = await new Promise((resolve, reject) => {
  let stderr = ''
  const timer = setTimeout(() => reject(new Error(`the app did not announce a DevTools port within 30 s:\n${stderr}`)), 30_000)
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
    const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr)
    if (match) {
      clearTimeout(timer)
      resolve(Number(match[1]))
    }
  })
}).catch((error) => {
  cleanUp()
  fail(error.message)
})

async function connect() {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      // The app window's page, not a decode helper's (src/renderer/decoder/index.html, pre-started with the app since
      // #16 step 4b): attaching to a helper that is then let go left this script waiting forever (issue #16, step 9).
      const target = targets.find((candidate) => candidate.type === 'page' && candidate.url.includes('index.html') && !candidate.url.includes('/decoder/'))
      if (target) return new WebSocket(target.webSocketDebuggerUrl)
    } catch {
      /* not up yet */
    }
    await sleep(200)
  }
  throw new Error('the app window never appeared on the DevTools port')
}
const socket = await connect()
await new Promise((resolve, reject) => {
  socket.onopen = resolve
  socket.onerror = () => reject(new Error('could not open the DevTools connection'))
})
let nextId = 0
const pending = new Map()
socket.onmessage = (message) => {
  const data = JSON.parse(message.data)
  if (data.id && pending.has(data.id)) {
    pending.get(data.id)(data)
    pending.delete(data.id)
  }
}
// A closed connection answers every command still waiting, with an error, rather than leaving the script waiting.
socket.onclose = () => {
  for (const resolve of pending.values()) resolve({ error: { message: 'the DevTools connection closed' } })
  pending.clear()
}
/** Sends one DevTools protocol command to the app's page. */
async function cdp(method, params = {}) {
  const id = ++nextId
  const reply = await new Promise((resolve) => {
    pending.set(id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })
  if (reply.error) throw new Error(`${method}: ${reply.error.message}`)
  return reply.result
}
/** Evaluates an async expression in the app's page and returns its (JSON) value. */
async function page(expression) {
  const reply = { result: await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) }
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text)
  return reply.result.result.value
}
const probe = (call) => page(`window.__selectorMemoryProbe.${call}`)

// ---- Import, confirm, play, measure ---------------------------------------------------------

const samples = []
const rawStream = rawPath ? createWriteStream(rawPath) : null
const drain = async () => {
  const taken = await probe('drain()')
  for (const sample of taken) {
    samples.push(sample)
    rawStream?.write(`${JSON.stringify(sample)}\n`)
  }
}
const events = []
const notes = []
const titles = {}
let sessionStartMs
let sessionEndMs
let idleStartMs
let broken
const rerolls = { ok: 0, refused: new Map() }
let sessionLog = []
let cueLabel = null
let golden = null

try {
  // Two minutes: the first start on a Windows CI runner (Defender scanning a fresh build) took more than 30 s.
  for (let i = 0; i < 600 && !(await page(`!!document.querySelector('[data-testid="app-root"]') && typeof window.__selectorMemoryProbe === 'object'`)); i++) await sleep(200)
  if (!(await page(`typeof window.__selectorMemoryProbe === 'object'`))) throw new Error('the memory probe was not installed (is this build older than the probe?)')

  log(`importing ${truth.tracks.length} records…`)
  const result = await page(`window.selector.library.importPaths([${JSON.stringify(folder)}], { importId: 'verify-memory' })`)
  if (result.imported.length !== truth.tracks.length) throw new Error(`imported ${result.imported.length} records, the crate holds ${truth.tracks.length}`)
  const playlistId = result.playlistIds[0]

  log('waiting for the background analysis…')
  const analysisStarted = Date.now()
  let library
  for (;;) {
    library = await page(`window.selector.library.get()`)
    const waiting = library.records.filter((record) => record.audio && !record.analysisKey && !record.analysisError)
    if (waiting.length === 0) break
    if (Date.now() - analysisStarted > ANALYSIS_TIMEOUT_MS) throw new Error(`${waiting.length} records were still not analysed after ${ANALYSIS_TIMEOUT_MS / 60_000} minutes`)
    await sleep(1000)
  }
  const failed = library.records.filter((record) => record.analysisError)
  if (failed.length > 0) throw new Error(`analysis failed for ${failed.map((record) => `${record.title}: ${record.analysisError.message}`).join('; ')}`)
  log(`analysed in ${((Date.now() - analysisStarted) / 1000).toFixed(0)} s`)

  // A record is matched to its source by size: every file of the crate has its own.
  const bySize = new Map(library.records.map((record) => [record.audio?.sizeBytes, record]))
  const structures = truth.tracks.map((track) => {
    const record = bySize.get(statSync(join(folder, track.file)).size)
    if (!record) throw new Error(`${track.file}: no record in the library`)
    titles[record.id] = `${track.title} (${track.kind})`
    return { recordId: record.id, ...track.structure, format: record.audio.format }
  })
  const problems = await probe(`acceptStructure(${JSON.stringify(structures)})`)
  if (problems.length > 0) throw new Error(`the structure could not be confirmed: ${problems.join('; ')}`)
  const confirmed = (await page(`window.selector.library.get()`)).records.filter((record) => record.prep.confirmed && record.analysisKey)
  if (confirmed.length !== truth.tracks.length) throw new Error(`${confirmed.length} of ${truth.tracks.length} records are confirmed after accepting the structure`)

  // The decode helper against the app window, on every format of the crate (issue #16, step 4b): the same decode and
  // the same deck, byte for byte. Before the idle figure, which the collection below then starts clean from.
  if (await page(`typeof window.__selectorMemoryProbe.golden === 'function' && !!window.selector.decoder`)) {
    log('comparing the decode helper with the app window on every record (golden check)…')
    golden = { targetBpm: TARGET_BPM, ...(await probe(`golden(${JSON.stringify(structures.map((structure) => structure.recordId))}, ${TARGET_BPM})`)) }
    const bad = golden.results.filter((result) => result.error || !result.decode.same || !result.prepare.same)
    log(bad.length === 0 ? `golden check: all ${golden.results.length} records identical` : `golden check: ${bad.length} of ${golden.results.length} records differ or failed`)
  }

  await page(`window.selector.settings.set({ targetBpm: ${TARGET_BPM}, masterGain: ${flag('--audible') ? 0.9 : 0} })`)
  const outputs = await probe('outputs()')
  if (outputs.cueCandidates.length > 0) {
    cueLabel = outputs.cueCandidates[0]
    if (!(await probe(`setCue(${JSON.stringify(cueLabel)})`))) {
      notes.push(`The cue output "${cueLabel}" could not be chosen; Prepare was not opened.`)
      cueLabel = null
    }
  } else {
    notes.push(`This machine has no second audio output (${outputs.devices.length} listed), so Prepare was not opened with a cue output mid-set.`)
  }

  // The idle app: the crate imported and confirmed, nothing loaded. Confirming left the last record decoded for grid
  // nudges (45 s); a session start lets go of it too, so it is not counted in the idle figure either.
  await probe('releaseDecoded()')
  // Importing and analysing nine long records leaves garbage that a real DJ's app would have long collected by the
  // time a set starts. Collect it (the page's heap; DevTools can, the app cannot be asked to) and let things settle.
  await cdp('HeapProfiler.collectGarbage')
  await sleep(SETTLE_SEC * 1000)
  await probe(`startSampling(${intervalMs})`)
  idleStartMs = Date.now()
  await sleep(IDLE_SEC * 1000)
  await drain()

  // On the Perform screen, where a DJ plays a set (the window is hidden, so nothing is painted).
  await probe(`go('perform')`)
  log(`playing a ${minutes}-minute session at ${TARGET_BPM} BPM with a reroll every ${rerollSec} s…`)
  sessionStartMs = Date.now()
  appLogStartMs = sessionStartMs
  if (prepareAhead !== undefined) await probe(`setPrepareAhead(${prepareAhead === 'off' ? 'null' : Number(prepareAhead)})`)
  const started = await probe(`start(${JSON.stringify(playlistId)})`)
  if (!started.ok) throw new Error(`the session did not start: ${started.reason}`)
  events.push({ atMs: sessionStartMs, what: 'Start' })
  const endAt = sessionStartMs + minutes * 60_000
  const prepareAt = cueLabel ? sessionStartMs + (minutes * 60_000) / 2 : Infinity
  let nextReroll = sessionStartMs + rerollSec * 1000
  let prepareOpen = null
  while (Date.now() < endAt) {
    await sleep(1000)
    await drain()
    const now = Date.now()
    if (now >= nextReroll) {
      nextReroll += rerollSec * 1000
      const reroll = await probe('reroll()')
      if (reroll.ok) rerolls.ok++
      else rerolls.refused.set(reroll.reason, (rerolls.refused.get(reroll.reason) ?? 0) + 1)
    }
    if (!prepareOpen && now >= prepareAt) {
      // A record nobody is playing or preparing; the M4A one if it is free (its platform decode is the largest).
      const snapshot = await probe('snapshot()')
      const busy = new Set([...(snapshot.engine?.decks ?? []), ...(snapshot.engine?.prepared ?? []), ...(snapshot.engine?.preparing ?? [])].map((entry) => entry.recordId))
      const free = structures.filter((structure) => !busy.has(structure.recordId))
      const choice = free.find((structure) => structure.format === 'm4a') ?? free[0]
      if (choice) {
        prepareOpen = { atMs: Date.now(), what: `Prepare opened on ${titles[choice.recordId]} (audition on the cue output "${cueLabel}"), back to Perform after ${PREPARE_OPEN_SEC} s` }
        await probe(`go('prepare', ${JSON.stringify(choice.recordId)})`)
      } else {
        notes.push('Every record was busy when Prepare was due; it was not opened.')
        prepareOpen = { done: true }
      }
    }
    if (prepareOpen && !prepareOpen.done && now >= prepareOpen.atMs + PREPARE_OPEN_SEC * 1000) {
      await probe(`go('perform')`)
      prepareOpen.toMs = Date.now() + 2000
      prepareOpen.done = true
      events.push(prepareOpen)
    }
    const status = (await probe('session()')).status
    if (status === 'error' || status === 'stopped' || status === 'idle') throw new Error(`the session ended by itself (status ${status})`)
  }
  const session = await probe('session()')
  sessionLog = session.log
  await probe('stop()')
  sessionEndMs = Date.now()
  events.push({ atMs: sessionEndMs, toMs: sessionEndMs + IDLE_SEC * 1000, what: 'Stop' })
  await sleep(IDLE_SEC * 1000)
  await probe('stopSampling()')
  await drain()
} catch (error) {
  broken = error instanceof Error ? error.message : String(error)
} finally {
  socket.close()
  cleanUp()
  rawStream?.end()
}

if (broken && sessionStartMs === undefined) fail(`the run broke off before the session: ${broken}`)
if (broken) {
  sessionEndMs ??= samples.at(-1)?.atMs ?? Date.now()
  notes.unshift(`**The run broke off:** ${broken}. The figures below cover what was sampled until then.`)
}

// ---- Report -----------------------------------------------------------------------------------

const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
})()
const electronVersion = JSON.parse(readFileSync(join(dirname(require.resolve('electron')), 'package.json'), 'utf8')).version
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const osName = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform()] ?? platform()
const date = new Date().toISOString().slice(0, 10)
const idleStats = summarize(samples.filter((sample) => sample.atMs >= idleStartMs && sample.atMs < sessionStartMs))
const preparations = preparationEvents(samples).filter((event) => event.ran && event.startMs >= sessionStartMs - 1000 && event.startMs <= sessionEndMs)
// The alerts the Perform screen showed (late deck, running out, silence, …), each counted once per appearance.
const alerts = new Map()
let shown = null
for (const sample of samples.filter((candidate) => candidate.atMs >= sessionStartMs && candidate.atMs <= sessionEndMs)) {
  const alert = sample.session?.alert ?? null
  if (alert && alert !== shown) alerts.set(alert, (alerts.get(alert) ?? 0) + 1)
  shown = alert
}
if (alerts.size > 0) notes.push(`Alerts shown during the session: ${[...alerts].map(([alert, count]) => `${count} × "${alert}"`).join('; ')}`)
else notes.push('No alert was shown during the session (no late deck, no record running out).')
// Whether Prepare's audition actually loaded while the set played (#16 step 6c: on the low tier it never did, its
// reservation waiting for memory the set would not give back).
const prepareEvent = events.find((event) => event.what.startsWith('Prepare opened'))
if (prepareEvent) {
  const during = samples.filter((sample) => sample.atMs >= prepareEvent.atMs && sample.atMs <= (prepareEvent.toMs ?? sessionEndMs))
  const loaded = during.find((sample) => (sample.auditionBytes ?? 0) > 0)
  const held = Math.max(0, ...during.map((sample) => sample.auditionBytes ?? 0))
  notes.push(
    loaded
      ? `Prepare's audition loaded during the set: ${((loaded.atMs - prepareEvent.atMs) / 1000).toFixed(1)} s after Prepare opened, holding ${(held / 1e6).toFixed(0)} MB.`
      : `**Prepare's audition did not load** in the ${PREPARE_OPEN_SEC} s Prepare was open during the set.`,
  )
}
// What the audio-memory ledger said in the session log (issue #16, step 2): every wait, eviction and over-budget load.
const memoryLines = sessionLog.filter((entry) => /waited [\d.]+ s for|Not keeping|over the audio-memory budget|Let go of the record kept|Prepare waited/.test(entry))
if (memoryLines.length > 0) {
  const waits = memoryLines.map((entry) => /waited ([\d.]+) s for/.exec(entry)).filter(Boolean).map((match) => Number(match[1]))
  notes.push(
    `Audio-memory lines in the session log: ${memoryLines.length}${waits.length > 0 ? ` (${waits.length} waits, longest ${Math.max(...waits).toFixed(1)} s)` : ''}. ${memoryLines
      .slice(0, 6)
      .map((entry) => `"${entry}"`)
      .join('; ')}${memoryLines.length > 6 ? '; …' : ''}`,
  )
}
// A record loaded in the app window because no decode helper could start: its decode then counts in the renderer.
const inWindow = sessionLog.filter((entry) => /in the app window/.test(entry))
if (inWindow.length > 0) notes.push(`Loaded in the app window instead of a decode helper (${inWindow.length}): ${inWindow.slice(0, 4).map((entry) => `"${entry}"`).join('; ')}${inWindow.length > 4 ? '; …' : ''}`)
const fromAppLog = appLog.filter((line) => /in the app window|did not start within|helper ready after|starting anyway/.test(line))
if (fromAppLog.length > 0) notes.push(`From the app's log (${fromAppLog.length}): ${fromAppLog.slice(0, 6).map((line) => `"${line.replace('\t', ': ')}"`).join('; ')}${fromAppLog.length > 6 ? '; …' : ''}`)
const warnings = sessionLog.filter((entry) => entry.startsWith('warning:'))
if (warnings.length > 0) notes.push(`Warnings in the session log: ${warnings.slice(0, 8).map((entry) => `"${entry}"`).join('; ')}${warnings.length > 8 ? '; …' : ''}`)
// The decode helper (issue #16, step 4b): in processes of its own, and byte for byte the app window's output.
const isolation = helperIsolation(samples)
const goldenFailures = golden ? golden.results.filter((result) => result.error || !result.decode.same || !result.prepare.same) : []
if (golden && !isolation.ok) {
  notes.unshift(
    isolation.helperSamples === 0
      ? '**Decode helper not seen:** no sample showed a helper process, so its isolation from the app window is not shown.'
      : `**Decode helper not isolated:** in ${isolation.sharedSamples} samples a helper shared the app window's process.`,
  )
}
if (goldenFailures.length > 0) notes.unshift(`**Golden check failed** for ${goldenFailures.map((result) => titles[result.recordId] ?? result.recordId).join(', ')}.`)
const refused = [...rerolls.refused].map(([reason, count]) => `${count} × "${reason}"`).join(', ')

const run = {
  title: `${osName}, ${date}`,
  date,
  osName,
  setup: [
    ['App', `XJ Selector ${appVersion} (commit ${commit}), Electron ${electronVersion}, built app run hidden`],
    ['Machine', `${cpus()[0]?.model.trim() ?? 'unknown CPU'} (${cpus().length} threads), ${(totalmem() / 2 ** 30).toFixed(0)} GiB RAM, ${platform()} ${release()}`],
    ['Crate', `the 10-minute reference crate (scripts/gen-fixture.mjs --long): ${truth.tracks.map((track) => track.kind).join(', ')}; structure confirmed from its ground truth`],
    ['Session', `${minutes} minutes at ${TARGET_BPM} BPM, master level ${flag('--audible') ? '0.9' : '0 (silent; the engine runs exactly as usual)'}; a Reroll every ${rerollSec} s: ${rerolls.ok} accepted${refused ? `, refused: ${refused}` : ''}; ${preparations.length} preparations`],
    ...(tier ? [['Memory tier', `forced to ${tier} (SELECTOR_MEMORY_TIER)`]] : []),
    ...(prepareAhead !== undefined
      ? [['Preparation', prepareAhead === 'off' ? 'every deck prepared as soon as it is planned (--prepare-ahead off; before #16 step 6b)' : `decks after the current one prepared from ${prepareAhead} beats (at least the lock lead + 32) before their transition (--prepare-ahead)`]]
      : []),
    ['Cue output', cueLabel ? `"${cueLabel}"; Prepare opened once half-way` : 'none on this machine; Prepare not opened'],
    ['Sampling', `every ${intervalMs} ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session`],
  ],
  sessionStartMs,
  sessionEndMs,
  events,
  notes,
  titles,
  idle: idleStats?.median,
  ...(golden ? { golden } : {}),
}
// What --rerender needs besides the samples.
if (rawPath) writeFileSync(`${rawPath}.run.json`, JSON.stringify(run, null, 1))
const report = renderReport({ ...run, samples })

const outPath = option('--out', defaultOut(run))
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, report)
writeFileSync(`${outPath.replace(/\.md$/, '')}.app.log`, `${appLog.join('\n')}\n`)
console.log('')
console.log(report)
log(`report written to ${relative(root, outPath) || outPath}${rawPath ? `; raw samples in ${rawPath}` : ''}`)
const gate = gateOf({ ...run, samples })
const gateText = renderGate(gate, `verify:memory, ${run.title}, ${minutes} minutes${tier ? `, ${tier} tier` : ''}`)
console.log('')
console.log(gateText)
if (summaryPath) {
  mkdirSync(dirname(summaryPath), { recursive: true })
  writeFileSync(summaryPath, gateText)
}
if (flag('--gate') && gate.failures.length > 0) {
  log(`the renderer missed the #16 targets: ${gate.failures.join('; ')}`)
  process.exitCode = 1
}
if (broken) process.exitCode = 1
if (golden && (!isolation.ok || goldenFailures.length > 0)) {
  log(`the decode helper check failed: ${!isolation.ok ? 'isolation not shown; ' : ''}${goldenFailures.length} golden mismatches`)
  process.exitCode = 1
}
// Done. Leave even if something still holds the event loop: on a macOS runner a process of the app outlived the kill
// with this script's stderr pipe open, and the job sat there for half an hour after the report was written.
setTimeout(() => process.exit(process.exitCode ?? 0), 3000)
