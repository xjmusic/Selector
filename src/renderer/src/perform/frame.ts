/**
 * One requestAnimationFrame loop for the whole Perform screen. The timeline,
 * the meters and the deck read-outs all read the session's non-reactive
 * getters from here, so React never renders per frame. The loop runs only
 * while something is subscribed and the window can be seen.
 *
 * "Can be seen" takes two signals: the page's visibility, and the main
 * process's word that the window is shown and not minimised
 * (state/windowShown.ts). The page's visibility alone stays "visible" in a
 * hidden or minimised window, because background throttling is off; painting
 * there was not only wasted, it made the renderer grow by some 25 MB an hour
 * over a long set (issue #16 step 10d).
 */
import { getWindowShown, subscribeWindowShown } from '../state/windowShown'

type FrameListener = (timeMs: number) => void

const listeners = new Set<FrameListener>()
let handle = 0
let watching = false

function tick(timeMs: number): void {
  handle = 0
  for (const listener of [...listeners]) listener(timeMs)
  schedule()
}

/** The window can be seen: shown and not minimised, and the page not hidden. */
export function canBeSeen(): boolean {
  return getWindowShown() && document.visibilityState === 'visible'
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

/** Calls `listener` once per animation frame until the returned function is called. */
export function onFrame(listener: FrameListener): () => void {
  listeners.add(listener)
  if (!watching) {
    watching = true
    document.addEventListener('visibilitychange', onVisibility)
    subscribeWindowShown(onVisibility)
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
