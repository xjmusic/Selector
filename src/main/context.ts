import type { BrowserWindow } from 'electron'
import type { API_SHAPE, AppEvent, SelectorApi } from '@shared/ipc'
import type { OnboardingState } from '@shared/types'
import type { LibraryStore } from './store/LibraryStore'
import type { SecretStore } from './store/SecretStore'
import type { SettingsStore } from './store/SettingsStore'
import type { UsageReporting } from './usageReporting'

/** Namespaces of SelectorApi that are invoke channels (everything except onEvent). */
export type InvokeNamespace = keyof typeof API_SHAPE

/** The methods of a namespace that are invoke channels; preload-only methods (`app.getPathForFile`) are not in API_SHAPE. */
type InvokeMethod<N extends InvokeNamespace> = (typeof API_SHAPE)[N][number]

/**
 * Main-process implementation of one SelectorApi namespace. Arguments are
 * deliberately `unknown`: they come from the renderer and every handler must
 * validate them (see validate.ts) before use. Results may be sync or async.
 */
export type NamespaceHandlers<N extends InvokeNamespace> = {
  [M in InvokeMethod<N> & keyof SelectorApi[N]]: SelectorApi[N][M] extends (...args: never[]) => Promise<infer R>
    ? (...args: unknown[]) => R | Promise<R>
    : never
}

/**
 * Registers `impl` as the handlers of every channel of `namespace`
 * (`channelOf(namespace, method)`), replacing any previous registration.
 * Calls from anything but the app's own window are rejected.
 */
export type HandleFn = <N extends InvokeNamespace>(namespace: N, impl: NamespaceHandlers<N>) => void

/** Everything a main-process feature module needs; built once in index.ts. */
export interface MainContext {
  library: LibraryStore
  settings: SettingsStore
  secrets: SecretStore
  /** Pushes an event to the app's renderer window(s) on EVENT_CHANNEL. */
  broadcast(event: AppEvent): void
  handle: HandleFn
  /** The app window, e.g. as parent for dialogs and auth windows. Null while none is open. */
  getMainWindow(): BrowserWindow | null
  /** Electron's userData folder (settings.json, secrets.json; put provider caches here). */
  userDataDir: string
  /**
   * Opt-in usage reporting (src/main/usageReporting.ts). Always there: in a build that reports nothing (run from a
   * checkout, built without a key) every call on it does nothing, so no caller asks first.
   */
  usage: UsageReporting
  /** Called after the renderer changed the tutorial's progress: keeps the Help menu's "Show Tutorial Tips" tick in step. */
  onOnboardingChanged?(onboarding: OnboardingState): void
}
