import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, app, session, shell } from 'electron'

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

export function createMainWindow(options: { show: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    // --surface-0 of the renderer's tokens.css, so the window does not flash another colour before the page paints.
    backgroundColor: '#202020',
    title: 'XJ Selector',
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

  win.once('ready-to-show', () => {
    if (options.show) win.show()
  })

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
