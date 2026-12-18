/**
 * Whether the app window can be seen at all: shown and not minimised (issue #16 step 10d).
 *
 * The page cannot tell by itself. The window runs with background throttling off (the set's clock must keep running
 * behind other windows), and then Chromium tells the page nothing: `document.visibilityState` stays "visible" in a
 * hidden or minimised window. The main process knows and says so (src/main/windowShown.ts).
 *
 * Why it matters: a page that keeps rendering into a window that is never drawn grows without end. Chromium keeps
 * the timing record of every rendered frame (long-animation-frame and paint timing) until the frame's presentation
 * time arrives, which for a window that is not drawn is never. Measured in the hidden app window during a set:
 * about 3,500 such records an hour, their native allocations, and the Oilpan pages they pin, some 20-25 MB an hour
 * in all. While the window cannot be seen, the app therefore renders nothing (App.tsx skips the rendering of its
 * whole tree, perform/frame.ts stops its animation-frame loop), and the records stop. The pile of a window that was
 * hidden is let go when it is shown again: one presentation answers every frame before it.
 */
import type { AppEvent } from '@shared/ipc'

/** True until the main process has answered, so a shown window never waits for the answer. */
let shown = true
let watching = false
const listeners = new Set<() => void>()

export function getWindowShown(): boolean {
  return shown
}

/**
 * The element that had keyboard focus when the window went out of sight. Skipping the rendering of the app's tree
 * (App.tsx, `content-visibility: hidden`) takes the focus away from anything inside it, measured in Electron 45: a DJ
 * who minimised the window with a fader or the search field focused would come back to nothing focused.
 */
let focusToRestore: HTMLElement | null = null

/** Sets the value (from the main process; exported for tests) and tells the subscribers when it changed. */
export function setWindowShown(next: boolean): void {
  if (next === shown) return
  shown = next
  if (!next && typeof document !== 'undefined' && typeof HTMLElement !== 'undefined') {
    const active = document.activeElement
    focusToRestore = active instanceof HTMLElement && active !== document.body ? active : null
  }
  for (const listener of [...listeners]) listener()
}

/**
 * Gives the focus back to what had it before the window went out of sight, once the tree is rendered again (App.tsx
 * calls this after the commit that shows it). Only if nothing else has taken the focus meanwhile.
 */
export function restoreFocusAfterShown(): void {
  if (!shown) return
  const element = focusToRestore
  focusToRestore = null
  if (!element || !element.isConnected || typeof document === 'undefined') return
  const active = document.activeElement
  if (active === null || active === document.body) element.focus({ preventScroll: true })
}

/** For useSyncExternalStore and perform/frame.ts. Starts following the main process on first use. */
export function subscribeWindowShown(listener: () => void): () => void {
  watchWindowShown()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Follows the main process's word on the window, once; does nothing without the bridge (unit tests). */
export function watchWindowShown(): void {
  if (watching) return
  const bridge = typeof window !== 'undefined' ? window.selector : undefined
  if (!bridge?.onEvent || !bridge.app?.isWindowShown) return
  watching = true
  // Listening first, then asking: a change between the two is not lost, and the answer is the state after it.
  bridge.onEvent((event: AppEvent) => {
    if (event.type === 'window-shown') setWindowShown(event.shown)
  })
  const ask = (): void => void bridge.app.isWindowShown().then(setWindowShown, () => undefined)
  ask()
  // A page that gets the focus is in a window someone is looking at: ask again rather than trust that every way back
  // from minimised was reported (the main process re-reads its state too). Asking, not assuming, keeps a hidden
  // benchmark window that is focused by a script from starting to render.
  if (typeof window.addEventListener === 'function') window.addEventListener('focus', ask)
}
