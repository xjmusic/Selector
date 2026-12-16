import { getWindowShown, subscribeWindowShown } from '../state/windowShown'

/**
 * Keeps a tutorial coach mark's DOM target measured (CoachLayer's useDomAnchor) without ever running on its own.
 *
 * DOM changes, resizes, scrolls and a slow re-measure timer each schedule one measurement in the next animation frame
 * (or after a short timeout, where frames do not come). Two things here are deliberate (issue #16 step 10f):
 *
 * - The ResizeObserver is told about a target only when the set of targets changed. `observe()` delivers an initial
 *   notification at the next frame even for a target it already watched (it unobserves and observes again), and the
 *   first version re-observed every target after every measurement: notification, measurement, observe, notification…
 *   a loop of one forced layout and one rendered frame every two frames, forever, for as long as a coach mark was up,
 *   in a shown window and a hidden one alike. Measured in the hidden app window during a set: 30 animation frames a
 *   second with nothing on screen changing, and the renderer growing with them (each rendered frame leaves a timing
 *   record in a window that is never presented, see state/windowShown.ts).
 * - Nothing is measured while the window cannot be seen (hidden or minimised, state/windowShown.ts): the app's tree is
 *   not rendered then (App.tsx), so there is no box to find, and every DOM change would otherwise ask for a frame. The
 *   first moment the window is shown again measures afresh.
 */

/** The parts of a ResizeObserver this uses. */
export interface ResizeObserverLike {
  observe(target: Element): void
  disconnect(): void
}

/** What the watcher needs from the page; the defaults are the browser's, tests pass their own. */
export interface AnchorWatchEnv {
  requestFrame(callback: () => void): number
  cancelFrame(handle: number): void
  setTimer(callback: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  setRepeat(callback: () => void, ms: number): unknown
  clearRepeat(timer: unknown): void
  createResizeObserver(callback: () => void): ResizeObserverLike
  /** Calls `callback` on every DOM change that may move the target; returns the function that stops it. */
  watchMutations(callback: () => void): () => void
  /** Calls `callback` on scrolls and window resizes; returns the function that stops it. */
  watchViewport(callback: () => void): () => void
  /** Whether the window can be seen at all (shown, not minimised). */
  windowShown(): boolean
  /** Calls `callback` when that changes; returns the function that stops it. */
  watchWindowShown(callback: () => void): () => void
}

export interface AnchorWatchOptions {
  /** Measures the target; called at most once per scheduled measurement. */
  measure(): void
  /** The elements whose size changes move the target (the document root and the target's own elements). */
  targets(): readonly Element[]
  /** Re-measures at least this often: a target can move without anything the observers see. */
  remeasureMs: number
  /** Where frames do not come, the measurement runs after this long instead. */
  fallbackMs: number
}

/**
 * Tells `observer` to watch exactly `targets`, and does nothing when it already does (same elements, same order).
 * Returns the list now observed.
 */
export function observeTargets(observer: ResizeObserverLike, observed: readonly Element[], targets: readonly Element[]): readonly Element[] {
  if (targets.length === observed.length && targets.every((target, i) => target === observed[i])) return observed
  observer.disconnect()
  for (const target of targets) observer.observe(target)
  return targets
}

/** Starts watching; returns the function that stops it. */
export function watchAnchor(options: AnchorWatchOptions, env: AnchorWatchEnv = browserEnv()): () => void {
  let frame = 0
  let fallback: unknown = null
  let observed: readonly Element[] = []
  let stopped = false

  const cancel = (): void => {
    if (frame !== 0) env.cancelFrame(frame)
    if (fallback !== null) env.clearTimer(fallback)
    frame = 0
    fallback = null
  }
  const run = (): void => {
    cancel()
    if (stopped || !env.windowShown()) return
    options.measure()
    // The target itself may only appear later; its own size changes are watched once it is there.
    observed = observeTargets(resize, observed, options.targets())
  }
  const schedule = (): void => {
    if (stopped || frame !== 0 || fallback !== null || !env.windowShown()) return
    frame = env.requestFrame(run)
    fallback = env.setTimer(run, options.fallbackMs)
  }

  const resize = env.createResizeObserver(schedule)
  const stopMutations = env.watchMutations(schedule)
  const stopViewport = env.watchViewport(schedule)
  const stopShown = env.watchWindowShown(schedule)
  const repeat = env.setRepeat(schedule, options.remeasureMs)
  schedule()
  return () => {
    stopped = true
    cancel()
    resize.disconnect()
    stopMutations()
    stopViewport()
    stopShown()
    env.clearRepeat(repeat)
  }
}

/** The browser's own, for the app. */
function browserEnv(): AnchorWatchEnv {
  return {
    requestFrame: (callback) => requestAnimationFrame(() => callback()),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    setRepeat: (callback, ms) => setInterval(callback, ms),
    clearRepeat: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
    createResizeObserver: (callback) => new ResizeObserver(() => callback()),
    watchMutations(callback) {
      const mutations = new MutationObserver(() => callback())
      const root = document.querySelector('.app') ?? document.body
      mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tutorial', 'data-record-id', 'disabled', 'class'] })
      return () => mutations.disconnect()
    },
    watchViewport(callback) {
      window.addEventListener('scroll', callback, { capture: true, passive: true })
      window.addEventListener('resize', callback)
      return () => {
        window.removeEventListener('scroll', callback, { capture: true })
        window.removeEventListener('resize', callback)
      }
    },
    windowShown: getWindowShown,
    watchWindowShown: subscribeWindowShown,
  }
}

