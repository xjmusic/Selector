// The deck worklet's CPU cost per render quantum, in the real Electron AudioWorklet (issue #16, step 6b).
//
//   pnpm build && node scripts/bench-worklet.mjs [--seconds <n>] [--decks <n>] [--throttle <rates>] [--sources <list>]
//                                                [--context auto|realtime|offline] [--summary <file.md>]
//
//   --seconds <n>     length of each run (default 20)
//   --decks <n>       decks playing at once (default 3)
//   --throttle <r,…>  Chromium CPU throttling rates to run under (default 1,6; 1 = none)
//   --sources <s,…>   what the decks hold: int16 (the app), float32 (source + plan), stretched (the old whole buffer)
//                     (default int16,stretched)
//   --context <c>     realtime: an AudioContext on the output; offline: an OfflineAudioContext (the same work per call,
//                     without the real-time thread's scheduling); auto (default): real time, and offline where the
//                     audio clock does not run (a CI runner without a sound device), said so in the table
//   --summary <file>  also write the table there (the nightly job appends it to its summary page)
//
// Each run plays the decks in a real AudioContext with every deck pushed to 2x and a 1/8-beat loop roll (the fade
// tail on every loop), see src/renderer/src/diagnostics/workletBench.ts, while Chromium's trace records every
// `AudioWorkletProcessor::Process` call (category disabled-by-default-audio-worklet). An AudioWorkletGlobalScope has
// no high-resolution clock, so the worklet cannot time itself; the trace is the browser's own timing of each call.
// The calls are grouped into render quanta (one call per deck per quantum, in order) and the per-quantum total is
// compared with the quantum's budget (128 frames at the context rate, 2.67 ms at 48 kHz).
//
// Pass: p99 of the per-quantum time < 25% of the budget, and no `processorerror`. Exit code 0 when every run passes.
// Throttling is DevTools' Emulation.setCPUThrottlingRate on the app's page; whether Chromium applies it to the audio
// thread as well is reported, not assumed: compare the throttled and unthrottled figures.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const seconds = Number(option('--seconds', '20'))
const decks = Number(option('--decks', '3'))
const throttles = option('--throttle', '1,6').split(',').map(Number)
const sources = option('--sources', 'int16,stretched').split(',')
const contextOption = option('--context', 'auto')
const summaryPath = option('--summary')
if (!['auto', 'realtime', 'offline'].includes(contextOption)) {
  console.error('bench-worklet: --context must be auto, realtime or offline')
  process.exit(2)
}
const log = (message) => console.log(`bench-worklet: ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('bench-worklet: there is no build in out/. Run `pnpm build` first.')
  process.exit(2)
}

// A watchdog: a run that never comes back (a context that never starts, a trace that never completes) fails the
// bench instead of holding a CI job until its timeout (seen once on an Ubuntu runner, issue #16 step 9).
const watchdogMs = (throttles.length * sources.length * 2 * (seconds + 60) + 180) * 1000
setTimeout(() => {
  console.error(`bench-worklet: no result after ${Math.round(watchdogMs / 1000)} s; giving up`)
  try {
    cleanUp()
  } finally {
    setTimeout(() => process.exit(1), 1000)
  }
}, watchdogMs).unref()

const require = createRequire(import.meta.url)
const userData = mkdtempSync(join(tmpdir(), 'selector-worklet-bench-'))
const child = spawn(require('electron'), ['.', '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  cwd: root,
  env: { ...process.env, SELECTOR_USER_DATA: userData, SELECTOR_HIDDEN: '1', SELECTOR_MEMORY_PROBE: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
})
const cleanUp = () => {
  child.kill()
  setTimeout(() => rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }), 500)
}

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
})

/** A DevTools protocol session over one WebSocket, with its events. */
async function session(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error(`could not open ${url}`))
  })
  let nextId = 0
  const pending = new Map()
  const listeners = new Map()
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data)
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data)
      pending.delete(data.id)
    } else if (data.method) listeners.get(data.method)?.(data.params)
  }
  // A closed connection answers every command still waiting, with an error, rather than leaving the bench waiting.
  socket.onclose = () => {
    for (const resolve of pending.values()) resolve({ error: { message: 'the DevTools connection closed' } })
    pending.clear()
  }
  const send = async (method, params = {}) => {
    const id = ++nextId
    const reply = await new Promise((resolve) => {
      pending.set(id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })
    if (reply.error) throw new Error(`${method}: ${reply.error.message}`)
    return reply.result
  }
  return { send, on: (method, listener) => listeners.set(method, listener), close: () => socket.close() }
}

let pageTarget
for (let attempt = 0; attempt < 150 && !pageTarget; attempt++) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    // The app window's page, not a decode helper's (src/renderer/decoder/index.html, pre-started with the app since
    // #16 step 4b): attaching to a helper that is then let go left this script waiting forever (issue #16, step 9).
    pageTarget = targets.find((candidate) => candidate.type === 'page' && candidate.url.includes('index.html') && !candidate.url.includes('/decoder/'))
  } catch {
    /* not up yet */
  }
  if (!pageTarget) await sleep(200)
}
if (!pageTarget) throw new Error('the app window never appeared on the DevTools port')
const page = await session(pageTarget.webSocketDebuggerUrl)
const browser = await session((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl)
const evaluate = async (expression) => {
  const reply = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
  return reply.result.value
}
// Two minutes: on a hosted runner the first start after the smoke run took more than the 30 s this once allowed.
for (let i = 0; i < 600 && !(await evaluate(`typeof window.__selectorMemoryProbe === 'object'`)); i++) await sleep(200)
if (!(await evaluate(`typeof window.__selectorMemoryProbe === 'object'`))) {
  cleanUp()
  throw new Error('the memory probe was not installed within two minutes (is this build older than the probe?)')
}

/** Records the trace around `work()` and returns the durations (µs) of each Process call, in order, with its node. */
async function traced(work) {
  const complete = new Promise((resolve) => browser.on('Tracing.tracingComplete', resolve))
  await browser.send('Tracing.start', {
    traceConfig: { includedCategories: ['disabled-by-default-audio-worklet'], excludedCategories: ['*'], recordMode: 'recordContinuously' },
    transferMode: 'ReturnAsStream',
    streamFormat: 'json',
    bufferUsageReportingInterval: 1000,
  })
  const result = await work()
  await browser.send('Tracing.end')
  const { stream } = await complete
  let text = ''
  for (;;) {
    const chunk = await browser.send('IO.read', { handle: stream, size: 1 << 20 })
    text += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data
    if (chunk.eof) break
  }
  await browser.send('IO.close', { handle: stream })
  const parsed = JSON.parse(text)
  const events = (Array.isArray(parsed) ? parsed : parsed.traceEvents).filter((event) => event.name === 'AudioWorkletProcessor::Process')
  // Complete events ('X') carry their duration; begin/end pairs ('B'/'E') are matched per thread.
  const calls = []
  const open = new Map()
  for (const event of events.sort((a, b) => a.ts - b.ts)) {
    if (event.ph === 'X') calls.push({ ts: event.ts, dur: event.dur, tid: event.tid })
    else if (event.ph === 'B') open.set(event.tid, event)
    else if (event.ph === 'E' && open.has(event.tid)) {
      const begin = open.get(event.tid)
      open.delete(event.tid)
      calls.push({ ts: begin.ts, dur: event.ts - begin.ts, tid: event.tid })
    }
  }
  return { result, calls }
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]

const rows = []
let allPass = true
try {
  for (const throttle of throttles) {
    for (const source of sources) {
      await page.send('Emulation.setCPUThrottlingRate', { rate: throttle })
      const run = (context) => {
        log(`${decks} decks, ${source}, pitch 2x + 1/8-beat loop roll, ${seconds} s, ${context}, CPU throttling ${throttle}x…`)
        return traced(() => evaluate(`window.__selectorMemoryProbe.workletBench(${JSON.stringify({ decks, seconds, source, context })})`))
      }
      let { result, calls } = await run(contextOption === 'offline' ? 'offline' : 'realtime')
      let note = ''
      // A real-time context whose clock stood still (no sound device) called the worklet a few times or never.
      if (contextOption === 'auto' && result.renderedSec < seconds / 2) {
        note = `the real-time clock ran ${result.renderedSec.toFixed(1)} of ${seconds} s (no sound device?), so offline`
        log(`  ${note}`)
        ;({ result, calls } = await run('offline'))
      }
      await page.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      // One call per deck per quantum, in order: the first `decks` calls are one quantum, and so on. The first and
      // last second are left out (decks starting and stopping).
      const skip = Math.round(result.sampleRate / 128) * decks
      const steady = calls.slice(skip, Math.max(skip, calls.length - skip))
      const quanta = []
      for (let i = 0; i + decks <= steady.length; i += decks) {
        let total = 0
        for (let d = 0; d < decks; d++) total += steady[i + d].dur
        quanta.push(total / 1000)
      }
      const perCall = steady.map((call) => call.dur / 1000).sort((a, b) => a - b)
      quanta.sort((a, b) => a - b)
      const budgetMs = (128 / result.sampleRate) * 1000
      const p99 = quantile(quanta, 0.99)
      const pass = quanta.length > 0 && p99 < 0.25 * budgetMs && result.processorErrors === 0
      allPass &&= pass
      rows.push({
        throttle,
        source,
        quanta: quanta.length,
        budgetMs,
        p50: quantile(quanta, 0.5),
        p99,
        max: quanta.at(-1),
        perCallP99: quantile(perCall, 0.99),
        processorErrors: result.processorErrors,
        deckMB: result.deckBytes / 1e6,
        context: result.context ?? 'realtime',
        note,
        pass,
      })
      log(
        `  ${quanta.length} quanta: p50 ${quantile(quanta, 0.5)?.toFixed(3)} ms, p99 ${p99?.toFixed(3)} ms (${((p99 / budgetMs) * 100).toFixed(1)}% of ${budgetMs.toFixed(2)} ms), max ${quanta.at(-1)?.toFixed(3)} ms; processorerror ${result.processorErrors}: ${pass ? 'PASS' : 'FAIL'}`,
      )
    }
  }
} finally {
  page.close()
  browser.close()
  cleanUp()
}

const fixed = (value, digits = 3) => (Number.isFinite(value) ? value.toFixed(digits) : '—')
const table = [
  `Machine: ${cpus()[0]?.model ?? 'unknown'} (${cpus().length} threads), ${process.platform}. ${decks} decks, each pushed to 2x with a 1/8-beat loop roll, 44.1 kHz source on the output's rate. Pass: p99 per quantum under 25% of the quantum, no processorerror.`,
  '',
  '| CPU throttling | context | deck holds | quanta | per quantum p50 | p99 | max | p99 / budget | processorerror | result |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (row) =>
      `| ${row.throttle}x | ${row.context}${row.note ? ` (${row.note})` : ''} | ${row.source} (${row.deckMB.toFixed(1)} MB) | ${row.quanta} | ${fixed(row.p50)} ms | ${fixed(row.p99)} ms | ${fixed(row.max)} ms | ${fixed((row.p99 / row.budgetMs) * 100, 1)}% of ${row.budgetMs.toFixed(2)} ms | ${row.processorErrors} | ${row.pass ? 'pass' : 'FAIL'} |`,
  ),
].join('\n')
console.log('')
console.log(table)
if (summaryPath) writeFileSync(summaryPath, `### Deck worklet CPU (bench:worklet)\n\n${table}\n`)
process.exit(allPass ? 0 : 1)
