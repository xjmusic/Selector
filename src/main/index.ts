import { join, resolve } from 'node:path'
import { app, dialog, net, powerMonitor, safeStorage, shell, type BrowserWindow } from 'electron'
import type { MainContext } from './context'
import type { ProviderWindows } from './providers'
import { appWindowIcon, installAppIcon } from './appIcon'
import { broadcast, handle, registerHandlers, trustWindow } from './ipc'
import { installMediaProtocol, registerMediaScheme } from './media'
import { PRODUCT_NAME, installAppMenu, setTipsVisibleInMenu } from './menu'
import { DATA_NAME } from '@shared/edition'
import { EVENT_CHANNEL, type AppEvent, type MenuCommand } from '@shared/ipc'
import type { OnboardingPatch } from '@shared/types'
import { SmokeRun } from './smoke'
import { LibraryStore } from './store/LibraryStore'
import { SecretStore } from './store/SecretStore'
import { SettingsStore } from './store/SettingsStore'
import { TrustedFolders } from './store/audioLocation'
import { createMainWindow, hardenSessions } from './window'
import { watchWindowShown } from './windowShown'
import { installDecoder } from './decoderService'
import type { DeckBuilder } from './deckBuilder'
import { USAGE } from './usage'
import { UsageReporting } from './usageReporting'

const isSmoke = process.env.SELECTOR_SMOKE === '1'
// Only meaningful together with SELECTOR_SMOKE: the smoke run then never opens an audio output (see AppInfo.smokeNoAudio).
const isSmokeNoAudio = isSmoke && process.env.SELECTOR_SMOKE_NO_AUDIO === '1'
const userDataOverride = process.env.SELECTOR_USER_DATA
// The app runs as usual (background analysis and all) but never shows its window: for scripts that drive the real
// thing over the DevTools protocol (scripts/verify-formats.mjs). Honoured only together with SELECTOR_USER_DATA,
// so it can never hide the window of someone's own library.
const isHidden = process.env.SELECTOR_HIDDEN === '1' && !!userDataOverride
// SELECTOR_HIDDEN=minimized: the window is shown without focus and minimised at once (scripts/verify-memory.mjs
// --window minimized, issue #16 step 10d: what a DJ's minimised window does to memory over a long set).
const isMinimized = process.env.SELECTOR_HIDDEN === 'minimized' && !!userDataOverride
// The renderer installs its memory probe (scripts/verify-memory.mjs drives a session through it). Under the same
// condition as the hidden window, so it can never be switched on for someone's own library.
const isMemoryProbe = process.env.SELECTOR_MEMORY_PROBE === '1' && !!userDataOverride
// The renderer's audio-memory tier, forced (to measure or test the low tier on a large machine). Test-only, under the
// same condition as the probe, or in a smoke run; anything else than 'low' or 'standard' is ignored.
const forcedTier = process.env.SELECTOR_MEMORY_TIER
const memoryTier = (isSmoke || !!userDataOverride) && (forcedTier === 'low' || forcedTier === 'standard') ? forcedTier : null

// The app's name decides the userData folder (%APPDATA%/XJ Selector, ~/Library/Application
// Support/XJ Selector, ~/.config/XJ Selector). Electron already takes it from productName in
// package.json, in development and when packaged alike; setting it here as well means a
// change to the packaging metadata can never move people's settings to a second folder.
//
// It is DATA_NAME in both editions, not the edition's product name: the demo and the full edition
// share the data folder and the default library on purpose, so a library made in the demo is there
// when the full edition is installed. (They also share the single-instance lock below, which is
// keyed on that folder: two programs must never write one library.json.) What a person reads, the
// window title, the menus, the About panel and the dialogs, says PRODUCT_NAME, the edition's.
app.setName(DATA_NAME)

// Everything below (single-instance lock, settings, secrets) is keyed on
// userData, so the override has to be in place before anything else runs.
if (userDataOverride) app.setPath('userData', resolve(userDataOverride))

// scripts/smoke.mjs gives up after SELECTOR_SMOKE_TIMEOUT_MS (default 120 s);
// report a little earlier so the failure carries our collected errors.
const smokeBudgetMs = Math.max(10_000, Number(process.env.SELECTOR_SMOKE_TIMEOUT_MS ?? 120_000) - 15_000)
const smoke = isSmoke ? new SmokeRun(Number.isFinite(smokeBudgetMs) ? smokeBudgetMs : 105_000) : null

registerMediaScheme()

// Before any window: Windows reads the app's ID when a window first appears on the taskbar.
installAppIcon()

let mainWindow: BrowserWindow | null = null
/** Set once `start` has registered the handlers and providers; a window opened earlier would find none of them. */
let started = false
let providerWindows: ProviderWindows | null = null
/** The decode helpers' scheduler (issue #16, step 4b), once `start` has made it. */
let decoder: DeckBuilder<Electron.WebContents> | null = null

function openMainWindow(): BrowserWindow {
  // The smoke run always gets the default window and leaves no state behind.
  const win = createMainWindow({
    show: !isSmoke && !isHidden && !isMinimized,
    ...(isSmoke ? {} : { stateFile: join(app.getPath('userData'), 'window-state.json') }),
  })
  mainWindow = win
  // The renderer stops painting frames nobody can see (windowShown.ts); it asks for the state once it is up.
  if (!isSmoke) watchWindowShown(win, (shown) => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(EVENT_CHANNEL, { type: 'window-shown', shown } satisfies AppEvent)
  })
  if (isMinimized) {
    win.once('ready-to-show', () => {
      win.showInactive()
      win.minimize()
    })
  }
  trustWindow(win)
  smoke?.watch(win)
  // An icon file the build failed to ship loads as an empty image, and the window silently falls back to Electron's.
  smoke?.expect(!appWindowIcon().isEmpty(), 'the XJ window icon did not load (build/icon.* missing from out/main?)')
  win.on('close', (event) => {
    // Closing the window (or quitting, which closes it) tears down the audio engine and with it a playing session,
    // its log and its plan. Sound coming out of the window is the sign that something would be cut off.
    if (isSmoke || !win.webContents.isCurrentlyAudible()) return
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: PRODUCT_NAME,
      message: 'Music is playing',
      detail: `Closing ${PRODUCT_NAME} stops the music and ends the session.`,
      buttons: ['Stop and Close', 'Keep Playing'],
      defaultId: 1,
      cancelId: 1,
    })
    if (choice !== 0) event.preventDefault()
  })
  win.once('closed', () => {
    if (mainWindow === win) mainWindow = null
    // The decode helpers are hidden windows: left alive they would keep the app running with nothing to show.
    decoder?.release()
    // The provider windows are top-level windows of their own. Left open they keep the process, and its
    // single-instance lock, alive with no library window, so a relaunch would appear to do nothing.
    providerWindows?.closeWindows()
  })
  return win
}

/** The app's window, brought to the front; opened again if it was closed while the process lived on. */
function showMainWindow(): void {
  if (!started) return
  const win = mainWindow ?? openMainWindow()
  if (win.isMinimized()) win.restore()
  win.focus()
}

/** How often to look whether a drive holding music came or went. */
const DRIVE_WATCH_MS = 4000

/** How long quitting waits for writes in progress. A write that takes longer is stuck, and must not hold the app open. */
const QUIT_FLUSH_TIMEOUT_MS = 3000

/**
 * Opens the library where the settings say it is. If that folder cannot be
 * used (typically an unplugged external drive) the user may fall back to the
 * default location for this run; the setting is kept, so the chosen library
 * comes back when the drive does.
 */
async function openLibrary(settings: SettingsStore, defaultDir: string, trust: TrustedFolders): Promise<LibraryStore> {
  const dir = settings.getLibraryDir()
  try {
    return await LibraryStore.open(dir, { trust })
  } catch (error) {
    if (isSmoke || resolve(dir) === resolve(defaultDir)) throw error
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: PRODUCT_NAME,
      message: 'The music library could not be opened',
      detail: `${dir}\n\n${error instanceof Error ? error.message : String(error)}\n\nOpen the default library at ${defaultDir} instead?`,
      buttons: ['Use Default Library', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    })
    if (choice !== 0) throw error
    return LibraryStore.open(defaultDir, { trust })
  }
}

function reportRecovery(library: LibraryStore): void {
  if (library.recovery === 'none' || isSmoke) return
  const detail =
    library.recovery === 'backup'
      ? 'library.json was missing or damaged. The previous saved version (library.json.bak) was restored; your most recent change may be missing.'
      : 'Neither library.json nor its backup could be read. They were renamed to *.corrupt-… and an empty library was started. Audio files in the records folder were not touched.'
  void dialog.showMessageBox({ type: 'warning', title: PRODUCT_NAME, message: 'The library index was recovered', detail })
}

async function start(): Promise<void> {
  await app.whenReady()
  hardenSessions()

  const userDataDir = app.getPath('userData')
  // Under the override everything, library included, stays inside that folder so tests never touch real music.
  // <Music>/XJ Selector in both editions (see app.setName above).
  const defaultLibraryDir = userDataOverride ? join(userDataDir, 'library') : join(app.getPath('music'), DATA_NAME)

  const settings = new SettingsStore(userDataDir, defaultLibraryDir)
  await settings.load()
  // Folders outside the library that audio may be read from (issue #13): in the app's own data folder, so a
  // library brought from elsewhere cannot bring its own permissions along.
  const trust = new TrustedFolders(userDataDir)
  await trust.load()
  const library = await openLibrary(settings, defaultLibraryDir, trust)
  // Someone coming from a version without the tutorial is not walked through what they have already done.
  await settings.upgradeOnboarding(library.snapshot())
  const secrets = new SecretStore(userDataDir, safeStorage)

  // Opt-in usage reporting (src/main/usageReporting.ts; PRIVACY.md). It has a client only in a packaged build
  // that carries a stream key: run from a checkout, in a self-test, or built without a key, this is an object
  // whose every method does nothing. With a client, still nothing is written or sent until the person says yes.
  const usage = new UsageReporting({
    packaged: app.isPackaged,
    key: USAGE.signalKey,
    channel: USAGE.channel,
    build: app.getVersion(),
    folder: join(userDataDir, 'signal'),
    locale: app.getLocale(),
    smoke: isSmoke,
    // Electron's own fetch, so the system's proxy settings are followed. Main process only: the window's
    // Content-Security-Policy allows no connection out, and nothing here changes that.
    fetch: (input, init) => net.fetch(input, init as RequestInit),
  })
  usage.start()
  // Asleep is not in use: the session's clock stops with the computer.
  powerMonitor.on('suspend', () => usage.pause())
  powerMonitor.on('resume', () => usage.resume())

  const ctx: MainContext = {
    library,
    settings,
    secrets,
    broadcast,
    handle,
    getMainWindow: () => mainWindow,
    userDataDir,
    usage,
    onOnboardingChanged: (onboarding) => setTipsVisibleInMenu(!onboarding.tipsHidden),
  }

  installMediaProtocol(library)
  const decoderBuilder = installDecoder(library, { smoke: isSmoke })
  decoder = decoderBuilder
  registerHandlers(ctx, {
    smoke: isSmoke,
    smokeNoAudio: isSmokeNoAudio,
    memoryProbe: isMemoryProbe,
    memoryTier,
    decoderPids: () => decoderBuilder.helperPids(),
  })
  const providers = await import('./providers')
  providerWindows = providers.registerProviders(ctx)

  // A change made just before quitting (confirming a preparation, renaming a record, a token refresh) is still in
  // a store's write queue when the last window closes. Quitting waits for those, once per attempt to quit; the
  // smoke run and a failed start leave through app.exit, which does not come through here.
  let flushed = false
  app.on('before-quit', (event) => {
    if (flushed) {
      // The quit this handler resumed. Reset, because a window may still refuse to close and the app live on.
      flushed = false
      return
    }
    event.preventDefault()
    const writes = Promise.allSettled([library.flush(), settings.flush(), secrets.flush(), trust.flush(), providerWindows?.settled()])
    const timeout = new Promise<void>((done) => setTimeout(done, QUIT_FLUSH_TIMEOUT_MS))
    void Promise.race([writes, timeout]).then(() => {
      flushed = true
      app.quit()
    })
  })

  // The menu only asks: the renderer carries it out (the import's target playlist, progress and summary; the
  // Settings screen), as for its own buttons.
  const menuCommand = (command: MenuCommand): void => {
    showMainWindow()
    // A window opened just now (macOS, after its last one was closed) has nobody listening yet.
    const contents = mainWindow?.webContents
    if (contents?.isLoading()) contents.once('did-finish-load', () => broadcast({ type: 'menu-command', command }))
    else broadcast({ type: 'menu-command', command })
  }
  const changeOnboarding = async (patch: OnboardingPatch): Promise<void> => {
    const onboarding = await settings.updateOnboarding(patch)
    broadcast({ type: 'onboarding-changed', onboarding })
    setTipsVisibleInMenu(!onboarding.tipsHidden)
  }
  installAppMenu(
    {
      revealLibrary: () => void shell.openPath(library.libraryDir),
      importFiles: () => menuCommand('import-files'),
      importFolder: () => menuCommand('import-folder'),
      openSettings: () => menuCommand('open-settings'),
      showWelcome: () => menuCommand('show-welcome'),
      showDiagnostics: () => menuCommand('show-diagnostics'),
      // From the menu no confirmation is asked: the menu itself is the way back.
      setTipsVisible: (visible) => {
        showMainWindow()
        void changeOnboarding({ tipsHidden: !visible }).catch((error: unknown) => console.error('[main] could not change the tutorial tips', error))
      },
      restartTutorial: () => {
        void changeOnboarding({ reset: true })
          .then(() => menuCommand('tutorial-restarted'))
          .catch((error: unknown) => console.error('[main] could not restart the tutorial', error))
      },
    },
    { tipsVisible: !settings.getOnboarding().tipsHidden },
  )
  started = true
  const win = openMainWindow()
  // The first helper is started once the app's page is up, so the first deck of a set does not wait for one; not
  // before, so it does not compete with the app's own start.
  win.webContents.once('did-finish-load', () => decoder?.warm())
  app.on('will-quit', () => decoder?.dispose())
  // The app is up and waiting for the person: the first step of what usage reporting calls a session.
  win.webContents.once('did-finish-load', () => usage.note('window-up'))
  // The last thing before the process goes: the session's one summary is sent (only after a yes; PRIVACY.md).
  // Held here and not in `before-quit`, because from here the quit can no longer be called off: every window has
  // closed, the "Music is playing" question included, so a session is never ended for a quit that did not happen.
  // The hold is once, asks nothing, and is over within the client's bound (one second, and a little) whatever the
  // network does; `app.quit()` then runs the quit again, where the stores have nothing left to write. A build
  // that reports nothing is not held at all.
  let usageFinished = !usage.available
  app.on('will-quit', (event) => {
    if (usageFinished) return
    event.preventDefault()
    void usage.finish().finally(() => {
      usageFinished = true
      app.quit()
    })
  })
  // Music left where the DJ keeps it (issue #13): where every file is, once the window is up; then a cheap look
  // every few seconds at whether a drive came or went, and a full look whenever the window is returned to
  // (a tag fixed in another program in the meantime).
  const lookAtAudio = (look: () => Promise<void>): void => void look().catch((error: unknown) => console.warn('[main] could not check the music files', error))
  win.webContents.once('did-finish-load', () => lookAtAudio(() => library.refreshAudio()))
  app.on('browser-window-focus', (_event, focused) => {
    if (focused === mainWindow) lookAtAudio(() => library.refreshAudio())
  })
  const driveWatch = setInterval(() => lookAtAudio(() => library.refreshDrives()), DRIVE_WATCH_MS)
  driveWatch.unref()
  app.on('will-quit', () => clearInterval(driveWatch))
  reportRecovery(library)
  if (library.swept.orphanFolders > 0 || library.swept.tempFiles > 0) {
    console.warn(
      `[main] removed leftovers of an interrupted run from the library: ${library.swept.orphanFolders} record folder(s) of unfinished imports, ${library.swept.tempFiles} temporary file(s)`,
    )
  }

  // macOS keeps the app alive without windows. The provider windows do not count: what the dock icon brings back
  // is the library window, whatever else happens to be open.
  app.on('activate', () => showMainWindow())
}

if (!app.requestSingleInstanceLock()) {
  // Two processes writing one library.json would corrupt it; hand over to the running instance.
  if (smoke) smoke.abort('another instance holds the single-instance lock for this userData folder')
  else app.quit()
} else {
  // Also when the window is gone but the process is not (macOS, or the moment between the two on other systems).
  app.on('second-instance', () => showMainWindow())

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
    dialog.showErrorBox(`${PRODUCT_NAME} could not start`, message)
    app.exit(1)
  })
}
