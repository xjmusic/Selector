/**
 * One requestAnimationFrame loop for the whole Perform screen. The timeline,
 * the meters and the deck read-outs all read the session's non-reactive
 * getters from here, so React never renders per frame. The loop runs only
 * while something is subscribed and the document is visible.
 */
type FrameListener = (timeMs: number) => void

const listeners = new Set<FrameListener>()
let handle = 0
let watching = false

function tick(timeMs: number): void {
  handle = 0
  for (const listener of [...listeners]) listener(timeMs)
  schedule()
}

function schedule(): void {
  if (handle !== 0 || listeners.size === 0 || document.visibilityState !== 'visible') return
  handle = requestAnimationFrame(tick)
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') schedule()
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
