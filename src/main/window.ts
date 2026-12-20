import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, app, screen, session, shell } from 'electron'
import { BUILD_EDITION, productNameOf } from '@shared/edition'
import { appWindowIcon } from './appIcon'
import { fitWindowState, readWindowState, writeWindowState, type WindowState } from './windowState'

const DEV_SERVER_URL = process.env.ELECTRON_RENDERER_URL
const RENDERER_FILE = join(__dirname, '../renderer/index.html')

const isHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url)

/** True for the app's own page (and, in development, anything on the dev server). */
function isAppUrl(url: string): boolean {
  try {
    const target = new URL(url)
    if (DEV_SERVER_URL) return target.origin === new URL(DEV_SERVER_URL).origin
    // Windows paths are case-insensitive and Chromium may report the drive letter in either case.
    const fold = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path)
    return target.protocol === 'file:' && fold(target.pathname) === fold(pathToFileURL(RENDERER_FILE).pathname)
  } catch {
    return false
  }
}

/**
 * Process-wide hardening, applied to every webContents ever created (including
 * provider windows): no <webview>, and nothing the page asks the OS for is
 * granted except audio output device selection and MIDI controllers.
 *
 * Choosing the audio output (Settings → Audio) depends on what is NOT here:
 * there is no permission *check* handler, and without one Electron answers
 * every check with "granted", which is what lets `enumerateDevices()` return
 * the devices' names without a microphone prompt (verified in Electron 45).
 * Should a check handler ever be added, it must keep answering true for
 * 'media' checks of audio from the app's own page, or the output picker will
 * list nameless devices.
 */
export function hardenSessions(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
  const allowed = new Set(['speaker-selection', 'midi', 'midiSysex'])
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(allowed.has(permission))
  })
}

const WINDOW_LIMITS = { minWidth: 1100, minHeight: 700, defaultWidth: 1440, defaultHeight: 900 }
/** Moving or resizing fires continuously; the state is written once the window has been still for this long. */
const STATE_WRITE_DELAY_MS = 400

/**
 * @param options.stateFile where the window's size and position are remembered between launches; omitted
 *   (the automated smoke test) the window always opens at its default size and nothing is written.
 */
export function createMainWindow(options: { show: boolean; stateFile?: string }): BrowserWindow {
  const stored = options.stateFile ? readWindowState(options.stateFile) : null
  const bounds = fitWindowState(
    stored,
    screen.getAllDisplays().map((display) => display.workArea),
    WINDOW_LIMITS,
  )
  const win = new BrowserWindow({
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    width: bounds.width,
    height: bounds.height,
    minWidth: WINDOW_LIMITS.minWidth,
    minHeight: WINDOW_LIMITS.minHeight,
    show: false,
    // --surface-0 of the renderer's tokens.css, so the window does not flash another colour before the page paints.
    backgroundColor: '#202020',
    title: productNameOf(BUILD_EDITION),
    // Title bar, taskbar and alt-tab on Windows and Linux; from source the window would otherwise carry electron.exe's icon.
    icon: appWindowIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      // The renderer decodes audio files from anywhere, so it gets the OS sandbox. A sandboxed preload can require
      // nothing but 'electron': electron.vite.config.ts keeps the preload build to one file for that reason.
      sandbox: true,
      // A DJ app must keep its clock and audio scheduling running while another window has focus.
      backgroundThrottling: false,
    },
  })

  // The page's own <title> is the plain product name, and would replace the title above when it loads. The window
  // keeps the edition's name ("XJ Selector Demo" for the demo), which the page does not know when it is parsed.
  win.on('page-title-updated', (event) => event.preventDefault())

  win.once('ready-to-show', () => {
    if (!options.show) return
    // Maximised before it is shown, so it does not flash at its restored size first.
    if (bounds.maximized) win.maximize()
    win.show()
  })

  const stateFile = options.stateFile
  if (stateFile) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
      // The size to come back to when un-maximised, not the maximised one.
      const normal = win.getNormalBounds()
      const state: WindowState = { x: normal.x, y: normal.y, width: normal.width, height: normal.height, maximized: win.isMaximized() }
      writeWindowState(stateFile, state)
    }
    const saveSoon = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(save, STATE_WRITE_DELAY_MS)
    }
    win.on('resize', saveSoon)
    win.on('move', saveSoon)
    win.on('maximize', saveSoon)
    win.on('unmaximize', saveSoon)
    win.on('close', save)
  }

  // The window only ever shows the app. Links open in the user's browser, and only http(s).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const blockForeign = (event: Electron.Event, url: string): void => {
    if (isAppUrl(url)) return
    event.preventDefault()
    if (isHttpUrl(url)) void shell.openExternal(url)
  }
  win.webContents.on('will-navigate', blockForeign)
  win.webContents.on('will-redirect', blockForeign)

  if (DEV_SERVER_URL) void win.loadURL(DEV_SERVER_URL)
  else void win.loadFile(RENDERER_FILE)
  return win
}
