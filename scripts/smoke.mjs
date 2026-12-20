// Launches the built app headlessly and checks that it boots, the preload
// bridge works and the renderer's self-test passes.
//
// Contract with the app (see src/main/index.ts):
//   SELECTOR_SMOKE=1        → do not show windows; after the renderer loads, await
//                             `window.__selectorSmoke()` (if defined) and print one line
//                             `SMOKE_RESULT <json>` where json = { ok: boolean, checks: [...], errors: [...] }
//                             then exit with code 0 (ok) or 1.
//   SELECTOR_SMOKE_NO_AUDIO=1 → (passed through from the caller's environment) the audio engine never opens an
//                             output and runs on its simulated clock, as on a machine without an audio device.
//                             Use it where no device can be relied on (CI); without it the engine probes the
//                             AudioContext clock and only falls back when that clock stands still.
//   SELECTOR_USER_DATA=dir  → use this directory for userData and the default library,
//                             so the smoke test never touches real user data.
//
// Contract with the renderer's 'library-import-folder' check (src/renderer/src/screens/library/smokeChecks.ts):
//   <userData>/smoke-import/Smoke Crate/ holds a small folder of music with the usual mess in it, written
//   below before the app starts. The check imports it by path, the way a dropped folder arrives.
//
// Editions (src/shared/edition.ts): the self-checks are the full edition's. Several of them import more than ten
// tracks, which the demo edition's library does not hold, so against a demo build (`SELECTOR_EDITION=demo`, read
// here from out/main/edition.json) those are left out, and the run says so: it runs DEMO_CHECKS, the few that are
// about the edition itself. `pnpm smoke` builds the full edition unless the environment says otherwise. Checks
// named with SELECTOR_SMOKE_ONLY run against either build: whoever names them answers for their fitting in a
// ten-track library (CI names `codec-support`, which imports nothing).
//
//   <userData>/smoke-import/Edition Crate/ holds twelve short tracks, two more than the demo holds, for the
//   'edition-limit' check, which runs in both editions and expects of each what that edition does.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

/** The edition of the build in out/, as the build itself recorded it; 'full' for a build from before editions. */
function builtEdition() {
  try {
    return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'out', 'main', 'edition.json'), 'utf8')).edition ?? 'full'
  } catch {
    return 'full'
  }
}
/** What a demo build is checked for: that it starts, that it is the demo, and that its library holds ten tracks. */
const DEMO_CHECKS = 'boot,edition,edition-limit'
const smokeOnly = (process.env.SELECTOR_SMOKE_ONLY ?? '').trim() || (builtEdition() === 'full' ? '' : DEMO_CHECKS)
if (builtEdition() !== 'full' && !(process.env.SELECTOR_SMOKE_ONLY ?? '').trim()) {
  console.log(
    `smoke: the build in out/ is the ${builtEdition()} edition, whose library holds 10 tracks. The full self-test imports more, so it is ` +
      `left out here and run against the full edition (pnpm build without SELECTOR_EDITION). Running the demo's own checks: ${DEMO_CHECKS}.`,
  )
}

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const userData = mkdtempSync(join(tmpdir(), 'selector-smoke-'))
const timeoutMs = Number(process.env.SELECTOR_SMOKE_TIMEOUT_MS ?? 120000)

/**
 * A 16-bit mono WAV of a four-on-the-floor kick at `bpm`, long enough for the tempo to be detected, with an
 * optional LIST/INFO tag. Written by hand so the smoke test needs neither ffmpeg nor a fixture in the repository.
 */
function kickWav({ bpm, seconds, toneHz, title, artist }) {
  const sampleRate = 22050
  const frames = Math.round(sampleRate * seconds)
  const pcm = Buffer.alloc(frames * 2)
  const beat = (60 / bpm) * sampleRate
  for (let i = 0; i < frames; i++) {
    const sinceBeat = (i % beat) / sampleRate
    // A kick: a sine that drops in pitch and dies away within the beat, over a quiet tone so the key is not silence.
    const kick = Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-sinceBeat * 30)) * sinceBeat) * Math.exp(-sinceBeat * 9)
    const tone = 0.12 * Math.sin((2 * Math.PI * toneHz * i) / sampleRate)
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, 0.8 * kick + tone)) * 32000), i * 2)
  }
  const chunk = (id, body) => Buffer.concat([Buffer.from(id, 'latin1'), u32(body.length), body, Buffer.alloc(body.length & 1)])
  const u32 = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(n)
    return b
  }
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1, 0)
  fmt.writeUInt16LE(1, 2)
  fmt.writeUInt32LE(sampleRate, 4)
  fmt.writeUInt32LE(sampleRate * 2, 8)
  fmt.writeUInt16LE(2, 12)
  fmt.writeUInt16LE(16, 14)
  const info = title
    ? chunk('LIST', Buffer.concat([Buffer.from('INFO'), chunk('INAM', Buffer.from(`${title}\0`, 'latin1')), chunk('IART', Buffer.from(`${artist}\0`, 'latin1'))]))
    : Buffer.alloc(0)
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('data', pcm), info])
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length), body])
}

const crate = join(userData, 'smoke-import', 'Smoke Crate')
mkdirSync(join(crate, 'sub'), { recursive: true })
const first = kickWav({ bpm: 120, seconds: 16, toneHz: 220 })
writeFileSync(join(crate, '01 - Smoke Artist - First Tune.wav'), first)
writeFileSync(join(crate, 'tagged.wav'), kickWav({ bpm: 126, seconds: 16, toneHz: 196, title: 'Title From The Tag', artist: 'Tag Artist' }))
writeFileSync(join(crate, 'sub', 'the same file again.wav'), first)
writeFileSync(join(crate, 'tracklist.txt'), 'not audio')
writeFileSync(join(crate, 'never finished.mp3'), '')
writeFileSync(join(crate, 'really a web page.mp3'), '<html><body>403 Forbidden</body></html>'.repeat(50))
writeFileSync(join(crate, '.DS_Store'), 'ignored without a word')

// Twelve different tracks (a second each: nothing here analyses them), named so that folder order is their number.
const editionCrate = join(userData, 'smoke-import', 'Edition Crate')
mkdirSync(editionCrate, { recursive: true })
for (let i = 1; i <= 12; i++) {
  writeFileSync(join(editionCrate, `${String(i).padStart(2, '0')} - Smoke Artist - Edition Tune ${i}.wav`), kickWav({ bpm: 120, seconds: 1, toneHz: 200 + i * 10 }))
}

// --js-flags=--expose-gc gives the smoke run's pages a `gc()` (and only the smoke run's: the app never gets this
// switch). The run's memory gate (renderer/src/smoke.ts, issue #16 step 9) collects garbage before each check, so a
// check's peak is what it holds and makes, not the garbage of the checks before it that V8 had no reason to collect yet.
const child = spawn(electronPath, ['.', '--js-flags=--expose-gc', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  env: { ...process.env, SELECTOR_SMOKE: '1', SELECTOR_SMOKE_ONLY: smokeOnly, SELECTOR_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let out = ''
let result = null
const onData = (chunk) => {
  const text = chunk.toString()
  out += text
  process.stdout.write(text)
  const m = out.match(/SMOKE_RESULT (\{.*\})/)
  if (m && !result) {
    try {
      result = JSON.parse(m[1])
    } catch {
      /* wait for the rest of the line */
    }
  }
}
child.stdout.on('data', onData)
child.stderr.on('data', onData)

const timer = setTimeout(() => {
  console.error(`\nsmoke: timed out after ${timeoutMs}ms`)
  child.kill()
}, timeoutMs)

child.on('exit', (code) => {
  clearTimeout(timer)
  try {
    rmSync(userData, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
  if (result?.ok && code === 0) {
    console.log(`\nsmoke: OK (${result.checks?.length ?? 0} checks)`)
    process.exit(0)
  }
  console.error(`\nsmoke: FAILED (exit code ${code})`, result ? JSON.stringify(result, null, 2) : 'no SMOKE_RESULT line')
  process.exit(1)
})
