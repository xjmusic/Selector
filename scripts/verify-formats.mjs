// Proves, on real files, what the README claims about formats: generates a DJ's folder (scripts/gen-fixture.mjs),
// imports it by folder into the built app the way a drop does, lets the app analyse it, and checks every record
// against the ground truth.
//
//   pnpm verify:formats                 build, generate the fixture, verify, clean up
//   node scripts/verify-formats.mjs [--fixture <dir>] [--quick] [--keep] [--markdown]
//
//   --fixture <dir>  use (or create) the fixture in <dir> instead of a temporary folder; kept afterwards
//   --quick          short arrangements (about 2 minutes a track): faster, same formats
//   --keep           keep the temporary userData folder (the imported library) for a look afterwards
//   --markdown       print the result table as Markdown (for a pull request)
//
// Needs ffmpeg on PATH (to encode the fixture) and a build in out/. The app runs with its window hidden
// (SELECTOR_HIDDEN=1) on a throwaway SELECTOR_USER_DATA, and is driven over the DevTools protocol on a port the
// operating system picks. Exit code 0 only if every check passed.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const fixtureArg = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : undefined

/** The tempo the app detects must be this close to the tempo the track was synthesized at. */
const BPM_TOLERANCE = 0.05
/** Lossy encoders pad the ends; anything beyond this is a decoding problem. */
const DURATION_TOLERANCE_SEC = 0.25
const ANALYSIS_TIMEOUT_MS = 15 * 60_000

const fail = (message) => {
  console.error(`verify-formats: ${message}`)
  process.exit(1)
}
if (!existsSync(join(root, 'out', 'main', 'index.js'))) fail('there is no build in out/. Run `pnpm build` first (or `pnpm verify:formats`, which does).')
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  fail('ffmpeg was not found on PATH. It is needed to encode the fixture; nothing was verified.')
}

// ---- Fixture ------------------------------------------------------------------

const fixtureDir = fixtureArg ?? mkdtempSync(join(tmpdir(), 'selector-formats-fixture-'))
if (!existsSync(join(fixtureDir, 'truth.json'))) {
  console.log(`verify-formats: generating the fixture in ${fixtureDir} (a minute or two)…`)
  execFileSync(process.execPath, [join(root, 'scripts', 'gen-fixture.mjs'), fixtureDir, ...(flag('--quick') ? ['--quick'] : [])], { stdio: 'inherit' })
}
const truth = JSON.parse(readFileSync(join(fixtureDir, 'truth.json'), 'utf8'))
const folder = join(fixtureDir, 'DJ Music')

// ---- The app, hidden, with a DevTools port ---------------------------------------

const require = createRequire(import.meta.url)
const userData = mkdtempSync(join(tmpdir(), 'selector-formats-'))
const child = spawn(require('electron'), ['.', '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  cwd: root,
  env: { ...process.env, SELECTOR_USER_DATA: userData, SELECTOR_HIDDEN: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
})
let finished = false
const cleanUp = () => {
  finished = true
  child.kill()
  // The app needs a moment to let go of its files on Windows; failing to delete a temp folder is not a failure.
  setTimeout(() => {
    try {
      if (!flag('--keep')) rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      else console.log(`verify-formats: the imported library is kept in ${userData}`)
      if (!fixtureArg) rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    } catch {
      /* best effort */
    }
  }, 500)
}
child.on('exit', (code) => {
  if (!finished) fail(`the app exited on its own (code ${code}) before the verification was done`)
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function connect() {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      // The app window's page, not a decode helper's (src/renderer/decoder/index.html, pre-started with the app since
      // #16 step 4b): attaching to a helper that is then let go left this script waiting forever (issue #16, step 9).
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html') && !target.url.includes('/decoder/'))
      if (page) return new WebSocket(page.webSocketDebuggerUrl)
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
/** Evaluates an async expression in the app's page and returns its (JSON) value. */
async function page(expression) {
  const id = ++nextId
  const reply = await new Promise((resolve) => {
    pending.set(id, resolve)
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
  if (reply.error) throw new Error(reply.error.message)
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text)
  return reply.result.result.value
}

// ---- Import, analyse, compare -------------------------------------------------------

const problems = []
const check = (ok, message) => {
  if (!ok) problems.push(message)
  return ok
}

let rows = []
let timing = {}
try {
  for (let i = 0; i < 150 && !(await page(`!!document.querySelector('[data-testid="app-root"]') && typeof window.selector === 'object'`)); i++) await sleep(200)

  const importStarted = Date.now()
  const result = await page(`window.selector.library.importPaths([${JSON.stringify(folder)}], { importId: 'verify-formats' })`)
  timing.importMs = Date.now() - importStarted

  // What was left out, and why.
  const skippedByName = new Map(result.skipped.map((skip) => [skip.name, skip]))
  for (const expected of truth.skipped) {
    const got = skippedByName.get(basename(expected.file))
    check(got?.reason === expected.reason, `${expected.file}: expected to be skipped as "${expected.reason}", got ${got ? `"${got.reason}"` : 'no mention of it'}`)
  }
  for (const skip of result.skipped) {
    check(truth.skipped.some((expected) => basename(expected.file) === skip.name), `${skip.name}: skipped as "${skip.reason}" but the fixture does not expect that`)
  }
  for (const ignored of truth.ignored) check(!skippedByName.has(basename(ignored)), `${ignored}: should be passed over without a word, but was reported`)
  check(result.imported.length === truth.tracks.length, `imported ${result.imported.length} records, the fixture holds ${truth.tracks.length} playable tracks`)
  check(result.alreadyInLibrary.length === 1, `expected exactly one duplicate to be recognised, got ${result.alreadyInLibrary.length}`)

  // The background analysis runs by itself, as it does for a human; wait until every record is analysed or has failed.
  const analysisStarted = Date.now()
  let library
  for (;;) {
    library = await page(`window.selector.library.get()`)
    const waiting = library.records.filter((record) => record.audio && !record.analysisKey && !record.analysisError)
    if (waiting.length === 0) break
    if (Date.now() - analysisStarted > ANALYSIS_TIMEOUT_MS) {
      check(false, `${waiting.length} records were still not analysed after ${ANALYSIS_TIMEOUT_MS / 60_000} minutes`)
      break
    }
    await sleep(500)
  }
  timing.analysisMs = Date.now() - analysisStarted

  check(library.playlists.length === 1 && library.playlists[0].name === 'DJ Music', `expected one playlist named "DJ Music", got ${JSON.stringify(library.playlists.map((p) => p.name))}`)

  // A record is matched to its source by size: every file of the fixture has its own.
  const bySize = new Map(library.records.map((record) => [record.audio?.sizeBytes, record]))
  for (const track of truth.tracks) {
    const record = bySize.get(statSync(join(folder, track.file)).size)
    const row = { kind: track.kind, tags: '—', art: '—', truthBpm: track.bpm, bpm: undefined, duration: undefined, ok: false }
    rows.push(row)
    if (!check(!!record, `${track.file}: no record in the library`)) continue
    const before = problems.length

    const artists = record.artists.join(', ')
    const tagsOk = record.title === track.expect.title && artists === track.expect.artists.join(', ')
    check(tagsOk, `${track.file}: imported as "${record.title}" by "${artists}", expected "${track.expect.title}" by "${track.expect.artists.join(', ')}"`)
    row.tags = track.hasTags ? (tagsOk ? 'read' : 'WRONG') : tagsOk ? 'none; from file name' : 'WRONG'
    if (track.hasTags && track.album) check(record.album === track.album, `${track.file}: album "${record.album}", expected "${track.album}"`)
    if (track.tagBpm) check(Math.abs((record.tagHints?.bpm ?? NaN) - track.tagBpm) < 0.01, `${track.file}: tag BPM read as ${record.tagHints?.bpm}, the tag says ${track.tagBpm}`)
    else check(record.tagHints?.bpm === undefined, `${track.file}: a tag BPM of ${record.tagHints?.bpm} although the file carries none`)

    if (track.hasArt) {
      const served = record.artworkUrl ? await page(`fetch(${JSON.stringify(record.artworkUrl)}).then((r) => r.ok && (r.headers.get('content-type') ?? '').startsWith('image/'))`) : false
      check(served, `${track.file}: the embedded cover art was not stored or is not served`)
      row.art = served ? 'shown' : 'MISSING'
    } else {
      check(!record.artworkFile, `${track.file}: has cover art although the file has none`)
    }

    check(!record.analysisError, `${track.file}: analysis failed: ${record.analysisError?.message}`)
    row.bpm = record.detectedBpm
    check(
      record.detectedBpm !== undefined && Math.abs(record.detectedBpm - track.bpm) <= BPM_TOLERANCE,
      `${track.file}: detected ${record.detectedBpm} BPM, the track is ${track.bpm}`,
    )
    row.duration = record.audio?.durationSec
    check(
      record.audio?.durationSec !== undefined && Math.abs(record.audio.durationSec - track.durationSec) <= DURATION_TOLERANCE_SEC,
      `${track.file}: decoded to ${record.audio?.durationSec} s, the track is ${track.durationSec} s`,
    )
    check(record.audio?.sampleRate !== undefined && record.audio?.channels !== undefined, `${track.file}: no sample rate or channel count after decoding`)
    check(!!record.key, `${track.file}: no musical key after analysis`)
    row.ok = problems.length === before
  }

  // The same folder again: nothing may be copied twice.
  const again = await page(`window.selector.library.importPaths([${JSON.stringify(folder)}], { importId: 'verify-formats-again' })`)
  check(again.imported.length === 0, `importing the same folder again imported ${again.imported.length} records`)
  check(again.alreadyInLibrary.length === truth.tracks.length + 1, `the second import recognised ${again.alreadyInLibrary.length} files as already there, expected ${truth.tracks.length + 1}`)
} catch (error) {
  problems.push(`the run broke off: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  socket.close()
  cleanUp()
}

// ---- Report -------------------------------------------------------------------------

const number = (value, digits) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—')
const table = [
  ['Format', 'Title / artist', 'Cover', 'BPM (truth)', 'BPM (detected)', 'Length', 'Result'],
  ...rows.map((row) => [row.kind, row.tags, row.art, String(row.truthBpm), number(row.bpm, 2), row.duration ? `${Math.floor(row.duration / 60)}:${String(Math.round(row.duration % 60)).padStart(2, '0')}` : '—', row.ok ? 'pass' : 'FAIL']),
  ...truth.skipped.map((skip) => [basename(skip.file), '', '', '', '', '', problems.some((p) => p.startsWith(skip.file)) ? 'FAIL' : `skipped: ${skip.reason}`]),
]
console.log('')
if (flag('--markdown')) {
  console.log(`| ${table[0].join(' | ')} |`)
  console.log(`|${table[0].map(() => '---').join('|')}|`)
  for (const row of table.slice(1)) console.log(`| ${row.join(' | ')} |`)
} else {
  const widths = table[0].map((_, column) => Math.min(52, Math.max(...table.map((row) => row[column].length))))
  for (const row of table) console.log(row.map((cell, column) => (cell.length > widths[column] ? `${cell.slice(0, widths[column] - 1)}…` : cell.padEnd(widths[column]))).join('  '))
}
console.log('')
console.log(`import: ${timing.importMs ?? '—'} ms for ${truth.tracks.length + truth.skipped.length + truth.ignored.length} files · analysis: ${timing.analysisMs !== undefined ? (timing.analysisMs / 1000).toFixed(1) : '—'} s for ${truth.tracks.length} tracks`)
if (problems.length > 0) {
  console.error(`\nverify-formats: FAILED (${problems.length})`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exitCode = 1
} else {
  console.log(`verify-formats: OK — ${truth.tracks.length} tracks imported with the right names, analysed within ${BPM_TOLERANCE} BPM, ${truth.skipped.length} files skipped for the right reasons`)
}
