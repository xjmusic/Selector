/**
 * One requestAnimationFrame loop for the whole Perform screen. The timeline,
 * the meters and the deck read-outs all read the session's non-reactive
 * getters from here, so React never renders per frame. The loop runs only
 * while something is subscribed and the window can be seen.
 *
 * "Can be seen" takes two signals. `document.visibilityState` alone is not
 * enough: the app window runs with background throttling off (the set's clock
 * must keep running behind other windows), and then Chromium tells the page
 * nothing, so a hidden or minimised window stays "visible". The main process
 * says when the window is shown, hidden, minimised or restored
 * (src/main/windowShown.ts). Painting into a window that is not drawn is not
 * only wasted: Chromium keeps every painted frame's timing records until the
 * frame is presented, which for that window is never, and the renderer grew by
 * some 25 MB an hour over a long set (issue #16 step 10d).
 */
import type { AppEvent } from '@shared/ipc'

type FrameListener = (timeMs: number) => void

const listeners = new Set<FrameListener>()
let handle = 0
let watching = false
/** What the main process last said; true until it has answered, so a shown window never waits for the answer. */
let windowShown = true

function tick(timeMs: number): void {
  handle = 0
  for (const listener of [...listeners]) listener(timeMs)
  schedule()
}

/** The window can be seen: shown and not minimised, and the page not hidden. */
export function canBeSeen(): boolean {
  return windowShown && document.visibilityState === 'visible'
}

function schedule(): void {
  if (handle !== 0 || listeners.size === 0 || !canBeSeen()) return
  handle = requestAnimationFrame(tick)
}

function onVisibility(): void {
  if (canBeSeen()) schedule()
  else if (handle !== 0) {
    cancelAnimationFrame(handle)
    handle = 0
  }
}

/** Sets whether the app window is shown (from the main process; exported for tests). */
export function setWindowShown(shown: boolean): void {
  if (shown === windowShown) return
  windowShown = shown
  onVisibility()
}

/** Follows the main process's word on the window, from the first subscriber on; not in unit tests (no bridge). */
function watchWindow(): void {
  const bridge = typeof window !== 'undefined' ? window.selector : undefined
  if (!bridge?.onEvent || !bridge.app?.isWindowShown) return
  // Listening first, then asking: a change between the two is not lost, and the answer is the state after it.
  bridge.onEvent((event: AppEvent) => {
    if (event.type === 'window-shown') setWindowShown(event.shown)
  })
  void bridge.app.isWindowShown().then(setWindowShown, () => undefined)
}

/** Calls `listener` once per animation frame until the returned function is called. */
export function onFrame(listener: FrameListener): () => void {
  listeners.add(listener)
  if (!watching) {
    watching = true
    document.addEventListener('visibilitychange', onVisibility)
    watchWindow()
  }
  schedule()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && handle !== 0) {
      cancelAnimationFrame(handle)
      handle = 0
    }
  }
}
