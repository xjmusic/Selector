import { mkdirSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, session, shell, type Session, type WebContents } from 'electron'
import type { AcquireStatus, ConnectionState, RecordId } from '@shared/types'
import { appWindowIcon } from '../appIcon'
import type { LibraryStore } from '../store/LibraryStore'
import { ValidationError } from '../validate'
import { downloadsDirOf } from '../store/keptDownloads'
import { DownloadCapture } from './beatport/capture'
import {
  BEATPORT_SIGN_IN_START,
  BEATPORT_PARTITION,
  accountNameFromSession,
  addressTitle,
  beatportSearchUrl,
  hasBeatportSession,
  isAllowedNavigation,
  isBeatportUrl,
  isExternallyOpenable,
} from './beatport/rules'
import { messageOf } from './http'
import type { SecretsLike } from './oauth/account'

export interface BeatportDeps {
  library: LibraryStore
  secrets: SecretsLike
  userDataDir: string
  emitAcquire(status: AcquireStatus): void
  /** Tells the user something about a download that belongs to no single record. */
  notice(message: string): void
  /** Called whenever `state()` may have changed without an IPC call (sign-in or sign-out inside the window). */
  onStateChanged(): void
}

const ACCOUNT_KEY = 'beatport.account'
/** How long `connect` waits for the human to finish signing in before giving up (the window stays usable). */
const CONNECT_TIMEOUT_MS = 10 * 60_000
const SESSION_PROBE_URL = 'https://www.beatport.com/api/auth/session'

/** No preload and no Node: the window shows a third-party site and gets nothing but a browser. */
const GUEST_PREFERENCES: Electron.WebPreferences = {
  partition: BEATPORT_PARTITION,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  sandbox: true,
  webSecurity: true,
}

/**
 * README 5 and 7c. Beatport offers no public purchase API, so buying a record
 * is an assisted flow in a window the app owns: XJ Selector opens the search for
 * the record and waits; the human signs in, buys and starts the download; the
 * downloaded file is captured and attached to the record. Nothing in here
 * clicks, types or submits anything on the page.
 */
export class Beatport {
  private readonly capture: DownloadCapture
  private readonly tempDir: string
  /** Settles when the previous run's unfinished downloads are gone; nothing is written to `tempDir` before that. */
  private readonly tempCleared: Promise<void>
  /** Payment popups opened from the Beatport window. They are windows of their own and must not outlive the app's. */
  private readonly popups = new Set<BrowserWindow>()
  private ses: Session | null = null
  private window: BrowserWindow | null = null
  private connected = false
  private lastError: string | undefined
  private pendingConnect: { promise: Promise<void>; finish(error?: string): void } | null = null
  private cookieCheck: NodeJS.Timeout | undefined

  constructor(private readonly deps: BeatportDeps) {
    this.tempDir = join(deps.userDataDir, 'beatport-downloads')
    this.capture = new DownloadCapture({
      tempDir: this.tempDir,
      downloadsDir: () => downloadsDirOf(deps.library.libraryDir),
      attach: (recordId, tempPath, info) => deps.library.attachDownloadedAudio(recordId, tempPath, info),
      emit: deps.emitAcquire,
      windowOpen: () => this.window !== null,
      describe: (recordId) => deps.library.getRecord(recordId),
      wanted: () => deps.library.snapshot().records.filter((record) => !record.audio),
      notice: deps.notice,
      // A sibling of tempDir, not inside it: tempDir is emptied below on every start.
      rescueDir: join(deps.userDataDir, 'beatport-kept'),
    })
    // Whatever is left here belongs to a download that a previous run never finished: a finished one is moved
    // out (into the library, its downloads folder, or beatport-kept) before the capture lets go of it.
    this.tempCleared = fs.rm(this.tempDir, { recursive: true, force: true }).catch(() => undefined)
  }

  // ------------------------------------------------------------ session

  private session(): Session {
    if (this.ses) return this.ses
    const ses = session.fromPartition(BEATPORT_PARTITION)
    // A shop needs no camera, location, notifications or MIDI.
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.on('will-download', (_event, item, contents) => {
      const pageUrl = contents && !contents.isDestroyed() ? contents.getURL() : ''
      // Not captured → untouched, so Electron asks the user where to save it, as any browser would.
      this.capture.handleDownload(item, isBeatportUrl(pageUrl) ? pageUrl : undefined)
    })
    // Sign-in and sign-out both show up as cookie changes; they arrive in bursts, so coalesce.
    ses.cookies.on('changed', () => {
      if (this.cookieCheck) return
      this.cookieCheck = setTimeout(() => {
        this.cookieCheck = undefined
        void this.refreshConnected()
      }, 500)
    })
    this.ses = ses
    return ses
  }

  private async readConnected(): Promise<boolean> {
    try {
      return hasBeatportSession(await this.session().cookies.get({}), Date.now())
    } catch {
      return false
    }
  }

  /** Re-derives the signed-in state from the cookies and reacts to a change. */
  private async refreshConnected(): Promise<void> {
    const connected = await this.readConnected()
    if (connected === this.connected) return
    this.connected = connected
    if (connected) {
      this.lastError = undefined
      await this.learnAccountName()
      this.pendingConnect?.finish()
    } else {
      await this.deps.secrets.delete(ACCOUNT_KEY).catch(() => undefined)
    }
    this.deps.onStateChanged()
  }

  /** Best effort: the name is only decoration next to "connected". */
  private async learnAccountName(): Promise<void> {
    try {
      const response = await this.session().fetch(SESSION_PROBE_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) return
      const name = accountNameFromSession(await response.json())
      if (name) await this.deps.secrets.set(ACCOUNT_KEY, name.slice(0, 300))
    } catch {
      /* offline or the endpoint changed: stay connected without a name */
    }
  }

  async state(): Promise<ConnectionState> {
    this.connected = await this.readConnected()
    const accountName = this.connected ? await this.deps.secrets.get(ACCOUNT_KEY).catch(() => undefined) : undefined
    return {
      provider: 'beatport',
      // Beatport needs no OAuth client of the user's own.
      configured: true,
      connected: this.connected,
      ...(accountName ? { accountName } : {}),
      ...(this.lastError && !this.connected ? { error: this.lastError } : {}),
    }
  }

  // ------------------------------------------------------------- window

  /** Keeps a webContents on Beatport and its payment providers; everything else goes to the user's browser. */
  private guard(contents: WebContents): void {
    const restrict = (event: { preventDefault(): void; isMainFrame?: boolean }, url: string): void => {
      // Sub-frames host bank 3-D Secure challenges from arbitrary domains and must be left alone.
      if (event.isMainFrame === false || isAllowedNavigation(url)) return
      event.preventDefault()
      if (isExternallyOpenable(url)) void shell.openExternal(url)
    }
    contents.on('will-navigate', restrict)
    contents.on('will-redirect', restrict)
    // No address bar: the OS-drawn title shows where the page really is, and the page may not change it.
    const showAddress = (): void => {
      const win = BrowserWindow.fromWebContents(contents)
      if (win && !win.isDestroyed() && !contents.isDestroyed()) win.setTitle(addressTitle(contents.getURL()))
    }
    // guard() runs once the window exists (openWindow, did-create-window), so its owner is known here.
    BrowserWindow.fromWebContents(contents)?.on('page-title-updated', (event) => {
      event.preventDefault()
      showAddress()
    })
    contents.on('did-navigate', showAddress)
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) showAddress()
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedNavigation(url)) {
        // Payment popups (PayPal) must stay in this session to hand their result back to the checkout.
        return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: appWindowIcon(), webPreferences: GUEST_PREFERENCES } }
      }
      if (isExternallyOpenable(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('did-create-window', (child) => {
      this.popups.add(child)
      child.once('closed', () => this.popups.delete(child))
      this.guard(child.webContents)
    })
  }

  /**
   * Closes the Beatport window and its popups; called when the app's own
   * window closes. Left open, they would keep the process (and its
   * single-instance lock) alive with no way back to the library. `destroy`
   * rather than `close`: a third-party page can veto `close` with a
   * beforeunload handler. A purchase download still arriving is cut short when
   * the app then quits; Beatport lets it be downloaded again.
   */
  closeWindows(): void {
    for (const popup of [...this.popups]) if (!popup.isDestroyed()) popup.destroy()
    const win = this.window
    if (win && !win.isDestroyed()) win.destroy()
  }

  /** Resolves once a download that has fully arrived is in the library or in a folder where it is kept. */
  settled(): Promise<void> {
    return this.capture.settled()
  }

  private openWindow(url: string): BrowserWindow {
    this.session()
    let win = this.window
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 800,
        minHeight: 600,
        title: addressTitle(''),
        // A window of its own on the taskbar: the XJ icon, not Electron's (see src/main/appIcon.ts).
        icon: appWindowIcon(),
        autoHideMenuBar: true,
        backgroundColor: '#141414',
        webPreferences: GUEST_PREFERENCES,
      })
      const created = win
      this.window = created
      this.guard(created.webContents)
      created.webContents.on('did-finish-load', () => this.capture.pageReady())
      created.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
        // -3 is ERR_ABORTED: a navigation replaced by another one, which is routine.
        if (!isMainFrame || errorCode === -3) return
        this.capture.searchFailed(`Beatport could not be loaded (${errorDescription || errorCode}).`)
      })
      created.once('closed', () => {
        if (this.window === created) this.window = null
        this.capture.windowClosed()
        this.pendingConnect?.finish()
      })
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // loadURL rejects when the navigation is redirected or superseded; did-fail-load reports real failures.
    win.loadURL(url).catch(() => undefined)
    return win
  }

  // -------------------------------------------------------- connections

  /**
   * Opens Beatport (see BEATPORT_SIGN_IN_START for why not a login page) and
   * resolves when a signed-in session is observed (see `hasBeatportSession`), when the user closes the window, or
   * after CONNECT_TIMEOUT_MS. It never rejects: `state()` tells the outcome.
   */
  async connect(): Promise<void> {
    this.lastError = undefined
    if (await this.readConnected()) {
      this.connected = true
      return
    }
    // Start from "signed out" so the cookie watcher sees the sign-in as a change.
    this.connected = false
    if (this.pendingConnect) {
      this.window?.focus()
      return this.pendingConnect.promise
    }
    let finish: (error?: string) => void = () => undefined
    const promise = new Promise<void>((resolve) => {
      const timer = setTimeout(
        () => finish('Beatport sign-in timed out. Press Connect again and use the Login button at the top right of the Beatport window.'),
        CONNECT_TIMEOUT_MS,
      )
      finish = (error) => {
        clearTimeout(timer)
        if (this.pendingConnect?.promise !== promise) return
        this.pendingConnect = null
        if (error) this.lastError = error
        resolve()
      }
    })
    this.pendingConnect = { promise, finish }
    const win = this.openWindow(BEATPORT_SIGN_IN_START)
    await promise
    // The window was opened only to sign in; leave it alone if a purchase is under way in it.
    if (this.connected && this.capture.armedRecordId === null && this.window === win && !win.isDestroyed()) win.close()
    else if (!this.connected && !this.lastError) this.lastError = 'Beatport sign-in was not completed.'
  }

  /** Signs out by wiping everything the Beatport partition has stored. */
  async disconnect(): Promise<void> {
    const armed = this.capture.armedRecordId
    if (armed !== null) this.capture.cancel(armed)
    const win = this.window
    if (win && !win.isDestroyed()) win.close()
    const ses = this.session()
    await ses.clearStorageData()
    await ses.clearCache().catch(() => undefined)
    await ses.clearAuthCache().catch(() => undefined)
    await this.deps.secrets.delete(ACCOUNT_KEY).catch(() => undefined)
    this.connected = false
    this.lastError = undefined
  }

  // ------------------------------------------------------------ acquire

  /** README 7c: show the Beatport search for the record and wait for the human to buy and download it. */
  async findOnBeatport(recordId: RecordId): Promise<void> {
    const record = this.deps.library.getRecord(recordId)
    if (!record) throw new ValidationError(`Record not found: ${recordId}`)
    // The demo edition with a full library: said here, before the shop opens, not after a purchase that could
    // then not be attached. (Should the library fill up while the window is open, the download is kept in the
    // library's downloads folder like any other that cannot be attached; a purchase is never lost.)
    this.deps.library.requireRoomForAudio(recordId)
    // The start-up clean-up of the same folder must be over, or it could remove the folder (and a download) under us.
    await this.tempCleared
    try {
      mkdirSync(this.tempDir, { recursive: true })
    } catch (error) {
      throw new Error(`Could not prepare the download folder: ${messageOf(error)}`)
    }
    const alreadyDownloading = this.capture.armedRecordId === recordId && this.capture.busy
    this.capture.arm(recordId)
    if (alreadyDownloading && this.window && !this.window.isDestroyed()) {
      this.window.show()
      this.window.focus()
      return
    }
    this.openWindow(beatportSearchUrl(record))
  }

  async cancel(recordId: RecordId): Promise<void> {
    this.capture.cancel(recordId)
  }
}
