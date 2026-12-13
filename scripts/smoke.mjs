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
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const userData = mkdtempSync(join(tmpdir(), 'selector-smoke-'))
const timeoutMs = Number(process.env.SELECTOR_SMOKE_TIMEOUT_MS ?? 120000)

const child = spawn(electronPath, ['.', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  env: { ...process.env, SELECTOR_SMOKE: '1', SELECTOR_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' },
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
