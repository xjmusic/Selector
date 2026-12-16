import { writeSync } from 'node:fs'
import { app, type BrowserWindow } from 'electron'

/** The line scripts/smoke.mjs parses: `SMOKE_RESULT <json>`. */
export interface SmokeResult {
  ok: boolean
  checks: string[]
  errors: string[]
}

/**
 * The checks to run, by name, from SELECTOR_SMOKE_ONLY (comma-separated); all of them when it is unset. CI's
 * packaging job on Windows and macOS runs only `codec-support` this way (issue #16, step 10b): the codecs of each OS's
 * Electron build, on every pull request, without the full self-test that only the Linux smoke job runs.
 */
export function smokeOnly(value: string | undefined): string[] | null {
  const names = (value ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  return names.length > 0 ? names : null
}

/**
 * Runs in the page. Waits for React to mount (did-finish-load fires before the
 * first commit) and for the renderer to install its self-test, then runs the
 * self-test, or falls back to "the bridge exists and the root rendered".
 */
const pageScript = (only: string[] | null): string => `(async () => {
  const mounted = () => !!document.querySelector('[data-testid="app-root"]')
  const deadline = Date.now() + 15000
  while (!window.__selectorSmoke && !mounted() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  // The self-test may be installed by an effect that runs just after the first paint.
  for (let i = 0; i < 10 && !window.__selectorSmoke; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  if (window.__selectorSmoke) return await window.__selectorSmoke(${JSON.stringify(only)})
  return { ok: !!window.selector && mounted(), checks: ['boot'], errors: [] }
})()`

const describe = (error: unknown): string => (error instanceof Error ? (error.stack ?? error.message) : String(error))

function normalise(raw: unknown): SmokeResult {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof SmokeResult, unknown>>
  const strings = (list: unknown): string[] => (Array.isArray(list) ? list.map((item) => String(item)) : [])
  return { ok: value.ok === true, checks: strings(value.checks), errors: strings(value.errors) }
}

/**
 * Headless self-test (SELECTOR_SMOKE=1). Collects every failure signal from
 * the main process and the renderer, and ends the process with exactly one
 * SMOKE_RESULT line: exit code 0 only if the renderer's self-test passed and
 * nothing at all went wrong on the way.
 */
export class SmokeRun {
  private readonly errors: string[] = []
  private finished = false
  private readonly timer: NodeJS.Timeout

  constructor(timeoutMs: number) {
    process.on('uncaughtException', (error) => this.errors.push(`main uncaughtException: ${describe(error)}`))
    process.on('unhandledRejection', (reason) => this.errors.push(`main unhandledRejection: ${describe(reason)}`))
    this.timer = setTimeout(() => this.abort(`smoke test timed out after ${timeoutMs}ms`), timeoutMs)
  }

  /** Records a failure and ends the run now (for errors that mean the page will never report). */
  abort(message: string): void {
    this.errors.push(message)
    this.finish({ ok: false, checks: [], errors: [] })
  }

  /** Records a failure without ending the run: a main-process check the renderer's self-test cannot see. */
  expect(condition: boolean, message: string): void {
    if (!condition) this.errors.push(message)
  }

  watch(win: BrowserWindow): void {
    const contents = win.webContents
    contents.on('console-message', (details) => {
      if (details.level === 'error') {
        this.errors.push(`renderer console error: ${details.message} (${details.sourceId}:${details.lineNumber})`)
      }
    })
    contents.on('preload-error', (_event, preloadPath, error) => {
      this.errors.push(`preload-error in ${preloadPath}: ${describe(error)}`)
    })
    contents.on('render-process-gone', (_event, details) => {
      this.abort(`render-process-gone: ${details.reason} (exit code ${details.exitCode})`)
    })
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame) this.abort(`did-fail-load ${code} ${description} for ${url}`)
    })
    contents.once('did-finish-load', () => {
      contents.executeJavaScript(pageScript(smokeOnly(process.env.SELECTOR_SMOKE_ONLY)), true).then(
        (raw) => this.finish(normalise(raw)),
        (error) => this.abort(`renderer self-test threw: ${describe(error)}`),
      )
    })
  }

  private finish(result: SmokeResult): void {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.timer)
    const errors = [...result.errors, ...this.errors]
    const final: SmokeResult = { ok: result.ok && errors.length === 0, checks: result.checks, errors }
    const line = `SMOKE_RESULT ${JSON.stringify(final)}\n`
    try {
      // Synchronous so the line is through the pipe before the process exits.
      writeSync(1, line)
    } catch {
      process.stdout.write(line)
    }
    app.exit(final.ok ? 0 : 1)
  }
}
