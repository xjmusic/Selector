// The streaming decoder's golden test on real-length files (issue #16, step 5; owner's Q3): every MP3 below is
// decoded inside the built app twice, through the in-house demuxer and WebCodecs and through Chromium's
// decodeAudioData, both at the file's own rate, and must come out the same: same length, 0 samples of offset by
// cross-correlation, level within 0.01 dB, and every window a deck could ask for identical to the same frames of
// the whole decode. The small fixtures get the same test in every `pnpm smoke` run (the `mp3-stream` check).
//
// Since 0.1.3 an MP3 is streamed at the file's own rate and the deck's window converted to the device rate by the
// app's own converter (@dsp/resample, #23), where before Chromium's decoder resampled the whole file. Every streamed
// file is also compared at 48 kHz against what a deck played before: 0 samples of offset, level within 0.01 dB, and
// a signal-to-difference ratio of at least DEVICE_RATE_MIN_SNR_DB (audio/streamGolden.ts `compareAtDeviceRate`).
//
//   pnpm verify:decode                        build, generate the files, verify, clean up
//   node scripts/verify-decode.mjs [--fixture <dir>] [--quick] [--markdown]
//
//   --fixture <dir>  also verify the MP3s of the 10-minute reference crate in <dir> (scripts/gen-fixture.mjs --long)
//   --quick          one-minute files only (no ten-minute ones)
//   --markdown       print the result table as Markdown (for a pull request)
//
// Needs ffmpeg with libmp3lame on PATH and a build in out/. The app runs hidden on a throwaway SELECTOR_USER_DATA
// with SELECTOR_MEMORY_PROBE=1, whose probe (src/renderer/src/diagnostics/memoryProbe.ts) runs the comparison.
// Exit code 0 only if every file passed.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const fixtureArg = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : undefined

const fail = (message) => {
  console.error(`verify-decode: ${message}`)
  process.exit(1)
}
const log = (message) => console.log(`verify-decode: ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
if (!existsSync(join(root, 'out', 'main', 'index.js'))) fail('there is no build in out/. Run `pnpm build` first (or `pnpm verify:decode`, which does).')
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  fail('ffmpeg was not found on PATH. It is needed to encode the files; nothing was verified.')
}

// ---- The files -----------------------------------------------------------------------

const work = mkdtempSync(join(tmpdir(), 'selector-decode-'))
const ffmpeg = (...rest) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...rest])
const signal = (rate, seconds) =>
  `aevalsrc=exprs='0.5*sin(2*PI*440*t)*exp(-3*mod(t\\,0.5))+0.3*sin(2*PI*(200+400*mod(t\\,7))*t)|0.4*sin(2*PI*660*t)*exp(-5*mod(t\\,0.25))+0.2*sin(2*PI*(900-300*mod(t\\,5))*t)':s=${rate}:d=${seconds}`
const encode = (name, rate, seconds, codecArgs) => {
  const file = join(work, `${name}.mp3`)
  ffmpeg('-f', 'lavfi', '-i', signal(rate, seconds), '-c:a', 'libmp3lame', ...codecArgs, file)
  return file
}

const files = []
// `refuse`: a file the demuxer must refuse (for Chromium's decoder), because Chromium was measured to put it on a
// timeline the demuxer does not model; the test then checks that it is refused, and says why.
const add = (name, about, file, refuse = false) => files.push({ name, about, file, refuse })
log('encoding the test files…')
add('cbr320', 'CBR 320, 44.1 kHz, Info + LAME tag', encode('cbr320', 44100, 60, ['-b:a', '320k']))
add('v0', 'VBR V0, 44.1 kHz, Xing + LAME tag, ID3v2.4', encode('v0', 44100, 60, ['-q:a', '0', '-id3v2_version', '4', '-metadata', 'title=V0']))
add('v2-48k', 'VBR V2, 48 kHz', encode('v2-48k', 48000, 60, ['-q:a', '2']))
add('cbr192-noxing', 'CBR 192, 44.1 kHz, no Xing/Info header', encode('cbr192-noxing', 44100, 60, ['-b:a', '192k', '-write_xing', '0']))
add('mpeg2-mono', 'MPEG-2, 22.05 kHz mono, 48 kbps', encode('mpeg2-mono', 22050, 60, ['-ac', '1', '-b:a', '48k']))
add('mpeg25', 'MPEG-2.5, 11.025 kHz stereo, 32 kbps', encode('mpeg25', 11025, 60, ['-b:a', '32k']))
add('id3v1', 'VBR V4, ID3v2.3 + ID3v1 tags', encode('id3v1', 44100, 60, ['-q:a', '4', '-id3v2_version', '3', '-write_id3v1', '1', '-metadata', 'title=Tagged']))
{
  // Cover art: a large ID3v2 tag in front of the audio, as shops deliver files.
  const art = join(work, 'art.png')
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=600x600', '-frames:v', '1', art)
  const file = join(work, 'art.mp3')
  ffmpeg('-f', 'lavfi', '-i', signal(44100, 60), '-i', art, '-map', '0', '-map', '1', '-c:a', 'libmp3lame', '-b:a', '256k', '-c:v', 'copy', '-id3v2_version', '3', '-metadata:s:v', 'title=Album cover', file)
  add('art', 'CBR 256 with cover art in ID3v2.3', file)
}
{
  // A Xing header whose LAME tag is gone (older encoders): Chromium then trims nothing.
  const bytes = readFileSync(encode('nolame-src', 44100, 60, ['-q:a', '3']))
  const at = bytes.indexOf('Lavc')
  if (at < 0) fail('the LAME tag was not where it was expected in the encoder output')
  bytes.fill(0, at, at + 36)
  const file = join(work, 'nolame.mp3')
  writeFileSync(file, bytes)
  add('xing-no-lame', 'VBR V3, Xing header without a LAME tag', file)
}
{
  // A download that stopped part-way: the last frame is cut short and the header's frame count is too large.
  const bytes = readFileSync(encode('truncated-src', 44100, 60, ['-b:a', '256k']))
  const file = join(work, 'truncated.mp3')
  writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length * 0.73) + 7))
  add('truncated', 'CBR 256 cut off mid-frame at 73%', file)
}
{
  // Damage between frames, as in a badly cut or badly downloaded file: the demuxer must resync where FFmpeg does.
  const bytes = readFileSync(encode('junk-src', 44100, 60, ['-b:a', '192k']))
  const middle = bytes.indexOf(Buffer.from([0xff, 0xfb]), Math.floor(bytes.length / 2))
  const junk = Buffer.from(Array.from({ length: 333 }, (_, i) => (i * 37 + 11) & 0x7f))
  const file = join(work, 'junk.mp3')
  writeFileSync(file, Buffer.concat([bytes.subarray(0, middle), junk, bytes.subarray(middle)]))
  add('junk', 'CBR 192 with 333 bytes of junk between two frames', file, true)
}
{
  // Two files of the same stream joined end to end, the second's ID3v2 tag and Info frame in the middle.
  const a = readFileSync(encode('join-a', 44100, 20, ['-b:a', '256k']))
  const b = readFileSync(encode('join-b', 44100, 20, ['-b:a', '256k', '-metadata', 'title=Second']))
  const file = join(work, 'joined.mp3')
  writeFileSync(file, Buffer.concat([a, b]))
  add('joined', 'two CBR 256 files joined, a tag and an Info frame in the middle', file, true)
}
{
  // Joined with nothing in between: the second file has no tag and no Info frame, so the stream simply runs on.
  const a = readFileSync(encode('plain-a', 44100, 20, ['-b:a', '256k']))
  const b = readFileSync(encode('plain-b', 44100, 20, ['-b:a', '256k', '-write_xing', '0', '-id3v2_version', '0']))
  const at = b.indexOf(Buffer.from([0xff, 0xfb]))
  const file = join(work, 'joined-plain.mp3')
  writeFileSync(file, Buffer.concat([a, b.subarray(at)]))
  add('joined-plain', 'two CBR 256 streams joined with nothing in between', file, true)
}
{
  // Junk before the first frame (after the ID3v2 tag) and after the last one.
  const bytes = readFileSync(encode('edges-src', 44100, 30, ['-b:a', '192k']))
  const first = bytes.indexOf(Buffer.from([0xff, 0xfb]))
  const junk = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * seed + 3) & 0x7f))
  for (const [name, about, before, after, refuse] of [
    ['lead-junk', 'CBR 192 with junk between the ID3v2 tag and the first frame', junk(517, 29), Buffer.alloc(0), true],
    ['lead-zeros', 'CBR 192 with zeros between the ID3v2 tag and the first frame', Buffer.alloc(517), Buffer.alloc(0), true],
    ['tail-junk', 'CBR 192 with junk after the last frame', Buffer.alloc(0), junk(1031, 13), false],
  ]) {
    const file = join(work, `${name}.mp3`)
    writeFileSync(file, Buffer.concat([bytes.subarray(0, first), before, bytes.subarray(first), after]))
    add(name, about, file, refuse)
  }
}
{
  // An APEv2 tag after the audio (some taggers write one).
  const bytes = readFileSync(encode('ape-src', 44100, 30, ['-q:a', '5']))
  const ape = Buffer.alloc(64)
  ape.write('APETAGEX', 0)
  ape.writeUInt32LE(2000, 8)
  ape.writeUInt32LE(32, 12)
  ape.write('APETAGEX', 32)
  ape.writeUInt32LE(2000, 40)
  ape.writeUInt32LE(32, 44)
  const file = join(work, 'ape.mp3')
  writeFileSync(file, Buffer.concat([bytes, ape]))
  add('ape', 'VBR V5 with an APEv2 tag after the audio', file)
}
if (!flag('--quick')) {
  log('encoding the ten-minute files…')
  add('10min-cbr320', 'ten minutes, CBR 320', encode('10min-cbr320', 44100, 600, ['-b:a', '320k']))
  add('10min-v0', 'ten minutes, VBR V0', encode('10min-v0', 44100, 600, ['-q:a', '0']))
}
if (fixtureArg) {
  const truth = JSON.parse(readFileSync(join(fixtureArg, 'truth.json'), 'utf8'))
  for (const track of truth.tracks.filter((t) => t.file.toLowerCase().endsWith('.mp3'))) add(`crate ${track.id}`, `reference crate: ${track.kind}`, join(fixtureArg, 'DJ Music', track.file))
}

// ---- The app, hidden, with the probe ---------------------------------------------------

const require = createRequire(import.meta.url)
const userData = mkdtempSync(join(tmpdir(), 'selector-decode-app-'))
const child = spawn(require('electron'), ['.', '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  cwd: root,
  env: { ...process.env, SELECTOR_USER_DATA: userData, SELECTOR_HIDDEN: '1', SELECTOR_MEMORY_PROBE: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
})
let finished = false
const cleanUp = () => {
  finished = true
  child.kill()
  setTimeout(() => {
    try {
      rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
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

async function connect() {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const target = targets.find((candidate) => candidate.type === 'page' && candidate.url.includes('index.html'))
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

// ---- Compare ------------------------------------------------------------------------------

const rows = []
let failed = 0
try {
  for (let i = 0; i < 150 && !(await page(`typeof window.__selectorMemoryProbe === 'object'`)); i++) await sleep(200)
  if (!(await page(`typeof window.__selectorMemoryProbe === 'object'`))) throw new Error('the probe was not installed (is this build older than it?)')
  for (const entry of files) {
    const base64 = readFileSync(entry.file).toString('base64')
    let result
    try {
      result = await page(`window.__selectorMemoryProbe.decodeGolden(${JSON.stringify(base64)}, 'mp3', 8)`)
    } catch (error) {
      const message = error.message.split('\n')[0]
      result = entry.refuse && /the streaming decoder refused the file/.test(message) ? { failures: [], refused: message } : { failures: [message] }
    }
    if (entry.refuse && !result.refused) result.failures.push('streamed, but Chromium puts this file on a timeline the demuxer does not model: it must be refused')
    if (!result.refused) {
      try {
        result.device = await page(`window.__selectorMemoryProbe.deviceRateGolden(${JSON.stringify(base64)}, 'mp3', 48000)`)
        result.failures.push(...result.device.failures.map((failure) => `at 48 kHz: ${failure}`))
      } catch (error) {
        result.failures.push(`at 48 kHz: ${error.message.split('\n')[0]}`)
      }
    }
    if (result.failures.length > 0) failed++
    rows.push({ ...entry, ...result })
    if (result.refused) {
      log(`ok   ${entry.name}: refused, as it must be (${result.refused.replace(/^.*refused the file: /, '')})`)
      continue
    }
    log(
      `${result.failures.length === 0 ? 'ok  ' : 'FAIL'} ${entry.name}: ${result.streamFrames ?? '?'}/${result.platformFrames ?? '?'} frames, lag ${result.lagSamples ?? '?'}, level ${result.levelDiffDb?.toFixed(5) ?? '?'} dB, max diff ${result.maxAbsDiff ?? '?'}, ${result.windows?.length ?? 0} windows; at 48 kHz against before: lag ${result.device?.lagSamples ?? '?'}, ${result.device ? (result.device.snrDb === null ? 'identical' : `${result.device.snrDb.toFixed(1)} dB`) : '?'}, level ${result.device?.levelDiffDb?.toFixed(3) ?? '?'} dB${result.failures.length ? ` — ${result.failures.join('; ')}` : ''}`,
    )
  }
} catch (error) {
  cleanUp()
  fail(error.message)
}
cleanUp()

if (flag('--markdown')) {
  console.log('\n| file | streamed / Chromium frames | offset | level | largest sample difference | windows identical | stream / Chromium ms | at 48 kHz against before: offset, signal to difference, level |')
  console.log('|---|---|---|---|---|---|---|---|')
  for (const row of rows) {
    if (row.refused) {
      console.log(`| ${row.name} (${row.about}) | refused (Chromium's decoder plays it) | — | — | — | — | — | unchanged |`)
      continue
    }
    const windows = row.windows ? `${row.windows.filter((w) => w.maxAbsDiff === 0).length} of ${row.windows.length}` : '—'
    console.log(
      `| ${row.name} (${row.about}) | ${row.streamFrames ?? '—'} / ${row.platformFrames ?? '—'} | ${row.lagSamples ?? '—'} | ${row.levelDiffDb !== undefined ? `${row.levelDiffDb.toFixed(5)} dB` : '—'} | ${row.maxAbsDiff ?? '—'} | ${windows} | ${row.streamMs ?? '—'} / ${row.platformMs ?? '—'} | ${row.device ? `${row.device.lagSamples}, ${row.device.snrDb === null ? 'identical (no conversion)' : `${row.device.snrDb.toFixed(1)} dB`}, ${row.device.levelDiffDb.toFixed(3)} dB` : '—'} |`,
    )
  }
}
log(failed === 0 ? `all ${rows.length} files decode identically` : `${failed} of ${rows.length} files failed`)
process.exit(failed === 0 ? 0 : 1)
