import { join, resolve } from 'node:path'
import { BrowserWindow, app, dialog, safeStorage, shell } from 'electron'
import type { MainContext } from './context'
import { broadcast, handle, registerHandlers, trustWindow } from './ipc'
import { installMediaProtocol, registerMediaScheme } from './media'
import { installAppMenu } from './menu'
import { SmokeRun } from './smoke'
import { LibraryStore } from './store/LibraryStore'
import { SecretStore } from './store/SecretStore'
import { SettingsStore } from './store/SettingsStore'
import { createMainWindow, hardenSessions } from './window'

const isSmoke = process.env.SELECTOR_SMOKE === '1'
const userDataOverride = process.env.SELECTOR_USER_DATA

// Everything below (single-instance lock, settings, secrets) is keyed on
// userData, so the override has to be in place before anything else runs.
if (userDataOverride) app.setPath('userData', resolve(userDataOverride))

// scripts/smoke.mjs gives up after SELECTOR_SMOKE_TIMEOUT_MS (default 120 s);
// report a little earlier so the failure carries our collected errors.
const smokeBudgetMs = Math.max(10_000, Number(process.env.SELECTOR_SMOKE_TIMEOUT_MS ?? 120_000) - 15_000)
const smoke = isSmoke ? new SmokeRun(Number.isFinite(smokeBudgetMs) ? smokeBudgetMs : 105_000) : null

registerMediaScheme()

let mainWindow: BrowserWindow | null = null

function openMainWindow(): BrowserWindow {
  const win = createMainWindow({ show: !isSmoke })
  mainWindow = win
  trustWindow(win)
  smoke?.watch(win)
  win.once('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  return win
}

/**
 * Opens the library where the settings say it is. If that folder cannot be
 * used (typically an unplugged external drive) the user may fall back to the
 * default location for this run; the setting is kept, so the chosen library
 * comes back when the drive does.
 */
async function openLibrary(settings: SettingsStore, defaultDir: string): Promise<LibraryStore> {
  const dir = settings.getLibraryDir()
  try {
    return await LibraryStore.open(dir)
  } catch (error) {
    if (isSmoke || resolve(dir) === resolve(defaultDir)) throw error
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Selector',
      message: 'The music library could not be opened',
      detail: `${dir}\n\n${error instanceof Error ? error.message : String(error)}\n\nOpen the default library at ${defaultDir} instead?`,
      buttons: ['Use Default Library', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    })
    if (choice !== 0) throw error
    return LibraryStore.open(defaultDir)
  }
}

function reportRecovery(library: LibraryStore): void {
  if (library.recovery === 'none' || isSmoke) return
  const detail =
    library.recovery === 'backup'
      ? 'library.json was missing or damaged. The previous saved version (library.json.bak) was restored; your most recent change may be missing.'
      : 'Neither library.json nor its backup could be read. They were renamed to *.corrupt-… and an empty library was started. Audio files in the records folder were not touched.'
  void dialog.showMessageBox({ type: 'warning', title: 'Selector', message: 'The library index was recovered', detail })
}

async function start(): Promise<void> {
  await app.whenReady()
  hardenSessions()

  const userDataDir = app.getPath('userData')
  // Under the override everything, library included, stays inside that folder so tests never touch real music.
  const defaultLibraryDir = userDataOverride ? join(userDataDir, 'library') : join(app.getPath('music'), 'Selector')

  const settings = new SettingsStore(userDataDir, defaultLibraryDir)
  await settings.load()
  const library = await openLibrary(settings, defaultLibraryDir)
  const secrets = new SecretStore(userDataDir, safeStorage)

  const ctx: MainContext = {
    library,
    settings,
    secrets,
    broadcast,
    handle,
    getMainWindow: () => mainWindow,
    userDataDir,
  }

  installMediaProtocol(library)
  registerHandlers(ctx, { smoke: isSmoke })
  const providers = await import('./providers')
  providers.registerProviders(ctx)

  installAppMenu({ revealLibrary: () => void shell.openPath(library.libraryDir) })
  openMainWindow()
  reportRecovery(library)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow()
  })
}

if (!app.requestSingleInstanceLock()) {
  // Two processes writing one library.json would corrupt it; hand over to the running instance.
  if (smoke) smoke.abort('another instance holds the single-instance lock for this userData folder')
  else app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  start().catch((error: unknown) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
    if (smoke) {
      smoke.abort(`startup failed: ${message}`)
      return
    }
    console.error('[main] startup failed', error)
    dialog.showErrorBox('Selector could not start', message)
    app.exit(1)
  })
}
