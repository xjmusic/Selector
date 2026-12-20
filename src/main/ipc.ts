import { totalmem } from 'node:os'
import { app, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { BUILD_STORE, fullVersionUrl } from '@shared/edition'
import { API_SHAPE, EVENT_CHANNEL, channelOf, type AppEvent, type AppInfo } from '@shared/ipc'
import type { HandleFn, InvokeNamespace, MainContext, NamespaceHandlers } from './context'
import { linuxPrivateBytes, memorySamplesOf } from './diagnostics'
import { createLibraryHandlers } from './libraryHandlers'
import { EditionLimitError } from './store/LibraryStore'
import { asBoolean, asHttpUrl, asObject } from './validate'
import { windowShown } from './windowShown'

/**
 * Windows that run the app's own renderer. Only they may invoke handlers and
 * only they receive events: provider windows (sign-in pages, Beatport) show
 * remote content and must never reach the library or secrets.
 */
const appWindows = new Set<BrowserWindow>()

export function trustWindow(win: BrowserWindow): void {
  appWindows.add(win)
  win.once('closed', () => appWindows.delete(win))
}

export function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  // Sub-frames are excluded too: the app never embeds any, so one would mean injected content.
  if (event.senderFrame !== event.sender.mainFrame) return false
  for (const win of appWindows) {
    if (!win.isDestroyed() && win.webContents === event.sender) return true
  }
  return false
}

type AnyHandler = (...args: unknown[]) => unknown

/**
 * Told of every error a handler answers the window with, before the window is. One listener, set by
 * `registerHandlers`: it counts the demo edition's refusals for a full library (usage reporting), whichever
 * namespace they came through. It never changes what the window is told.
 */
let onRefused: ((error: unknown) => void) | null = null

export const handle: HandleFn = <N extends InvokeNamespace>(namespace: N, impl: NamespaceHandlers<N>): void => {
  const handlers = impl as unknown as Record<string, AnyHandler | undefined>
  for (const method of API_SHAPE[namespace] as readonly string[]) {
    const handler = handlers[method]
    if (typeof handler !== 'function') throw new Error(`Missing handler for ${namespace}.${method}`)
    const channel = channelOf(namespace, method)
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!isTrustedSender(event)) throw new Error(`${namespace}.${method} is not available to this window`)
      try {
        return await handler(...args)
      } catch (error) {
        try {
          onRefused?.(error)
        } catch {
          // Counting a refusal must never replace the refusal.
        }
        throw error
      }
    })
  }
}

export function broadcast(event: AppEvent): void {
  for (const win of appWindows) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(EVENT_CHANNEL, event)
  }
}

/**
 * Registers the `app`, `library`, `settings`, `onboarding`, `usage` and `diagnostics` namespaces and forwards
 * library changes to the renderer. `connections`, `playlists` and `acquire`
 * are registered by providers/index.ts through `ctx.handle`.
 */
export function registerHandlers(
  ctx: MainContext,
  options: {
    smoke: boolean
    smokeNoAudio: boolean
    memoryProbe: boolean
    memoryTier?: AppInfo['memoryTier']
    /** Pids of the decode helpers (src/main/deckBuilder.ts), marked in the memory samples. */
    decoderPids?: () => readonly number[]
  },
): void {
  handle('app', {
    getInfo: async () => ({
      version: app.getVersion(),
      platform: process.platform,
      smoke: options.smoke,
      smokeNoAudio: options.smoke && options.smokeNoAudio,
      // Asked per call: a keyring can become available (or go away) while the app runs.
      secretsEncrypted: await ctx.secrets.encryptionAvailable(),
      memoryProbe: options.memoryProbe,
      systemMemoryBytes: totalmem(),
      memoryTier: options.memoryTier ?? null,
      // Fixed when the app was built (src/shared/edition.ts). The limit is the library's own, so what the window
      // shows is what the store enforces even where a test opened the library as another edition.
      edition: ctx.library.edition,
      store: BUILD_STORE,
      trackLimit: ctx.library.trackLimit,
      fullVersionUrl: fullVersionUrl(BUILD_STORE),
    }),
    isWindowShown: async () => {
      // The smoke run's window is hidden only to stay out of the way: its checks are about what a person would see,
      // layout and canvas included, so it renders as a shown window does.
      if (options.smoke) return true
      const win = ctx.getMainWindow()
      return !!win && windowShown(win)
    },
    openExternal: async (url) => {
      // http(s) only: openExternal on file:, smb: or custom schemes can launch arbitrary programs.
      await shell.openExternal(asHttpUrl(url, 'url'))
    },
  })

  handle('library', createLibraryHandlers(ctx))

  handle('settings', {
    get: () => ctx.settings.get(),
    set: async (patch) => {
      const settings = await ctx.settings.set(asObject(patch, 'patch'))
      broadcast({ type: 'settings-changed', settings })
      return settings
    },
  })

  handle('onboarding', {
    get: () => ctx.settings.getOnboarding(),
    update: async (patch) => {
      const onboarding = await ctx.settings.updateOnboarding(asObject(patch, 'patch'))
      broadcast({ type: 'onboarding-changed', onboarding })
      ctx.onOnboardingChanged?.(onboarding)
      return onboarding
    },
  })

  // Opt-in usage reporting (src/main/usageReporting.ts). The window reads the state, gives the person's answer, and
  // names things that happened from a closed list; what is counted, and whether anything is, is decided there.
  const { usage } = ctx
  handle('usage', {
    getPrivacy: () => usage.privacy(),
    setConsent: (share) => {
      usage.setConsent(asBoolean(share, 'share'))
      return usage.privacy()
    },
    resetLocal: () => {
      usage.resetLocal()
      return usage.privacy()
    },
    privacyOpened: () => usage.privacyOpened(),
    // `record` refuses whatever is not a name of USAGE_EVENTS (src/shared/usage.ts), and takes nothing else.
    record: (event) => usage.record(event),
  })
  // Every change of state (an answer, the switch, a summary sent, a reset) reaches the window, as for the stores.
  usage.onChanged(() => broadcast({ type: 'usage-changed', privacy: usage.privacy() }))
  // The demo edition: music was added to a library with no room left, and the call was refused for it. Through
  // any namespace (an import of bytes, a file attached to a record, a purchase about to be made). An import of
  // files and folders does not throw for it; it leaves the rest out, and says so itself (libraryHandlers.ts).
  onRefused = (error) => {
    if (error instanceof EditionLimitError) usage.note('library-full')
  }

  handle('diagnostics', {
    // Cheap (Chromium keeps these figures per process anyway): scripts/verify-memory.mjs asks every 50 ms.
    getMemory: () => {
      const window = ctx.getMainWindow()
      const pid = window && !window.isDestroyed() && !window.webContents.isDestroyed() ? window.webContents.getOSProcessId() : null
      return memorySamplesOf(app.getAppMetrics(), Date.now(), pid, options.decoderPids?.() ?? [], process.platform === 'linux' ? linuxPrivateBytes : undefined)
    },
  })

  ctx.library.on('changed', (library) => broadcast({ type: 'library-changed', library }))
}
