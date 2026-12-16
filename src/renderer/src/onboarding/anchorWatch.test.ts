import { describe, expect, it } from 'vitest'
import { observeTargets, watchAnchor, type AnchorWatchEnv, type ResizeObserverLike } from './anchorWatch'

const element = (name: string): Element => ({ name }) as unknown as Element
const roots = [({ name: 'root' }) as unknown as Element]

/**
 * A page whose frames, timers and ResizeObserver the test drives. The observer behaves as the specification says:
 * every observe() (also of a target already watched) delivers one notification with the next frame.
 */
function fakePage() {
  let nextHandle = 1
  const frames = new Map<number, () => void>()
  const timers = new Map<number, () => void>()
  const pendingNotifications: (() => void)[] = []
  let mutationListener: (() => void) | null = null
  let shownListener: (() => void) | null = null
  const page = {
    shown: true,
    observeCalls: 0,
    framesRequested: 0,
    timersSet: 0,
    /** One frame: ResizeObserver notifications are delivered, then the animation-frame callbacks run. */
    crank(): number {
      const notify = pendingNotifications.splice(0)
      for (const callback of notify) callback()
      const due = [...frames.values()]
      frames.clear()
      for (const callback of due) callback()
      return due.length
    },
    /** The timeouts fire (a window that gets no frames). */
    fireTimers(): number {
      const due = [...timers.values()]
      timers.clear()
      for (const callback of due) callback()
      return due.length
    },
    mutate: () => mutationListener?.(),
    setShown(shown: boolean) {
      page.shown = shown
      shownListener?.()
    },
    pendingFrames: () => frames.size,
  }
  const env: AnchorWatchEnv = {
    requestFrame(callback) {
      page.framesRequested++
      const handle = nextHandle++
      frames.set(handle, callback)
      return handle
    },
    cancelFrame: (handle) => void frames.delete(handle),
    setTimer(callback) {
      page.timersSet++
      const handle = nextHandle++
      timers.set(handle, callback)
      return handle
    },
    clearTimer: (timer) => void timers.delete(timer as number),
    setRepeat: () => 0,
    clearRepeat: () => undefined,
    createResizeObserver(callback): ResizeObserverLike {
      return {
        observe() {
          page.observeCalls++
          pendingNotifications.push(callback)
        },
        disconnect() {
          pendingNotifications.length = 0
        },
      }
    },
    watchMutations(callback) {
      mutationListener = callback
      return () => (mutationListener = null)
    },
    watchViewport: () => () => undefined,
    windowShown: () => page.shown,
    watchWindowShown(callback) {
      shownListener = callback
      return () => (shownListener = null)
    },
  }
  return { page, env }
}

describe('observeTargets', () => {
  it('leaves the observer alone when it already watches the same elements in the same order', () => {
    const calls: string[] = []
    const observer: ResizeObserverLike = { observe: () => calls.push('observe'), disconnect: () => calls.push('disconnect') }
    const [root, a, b] = [element('root'), element('a'), element('b')]
    const first = observeTargets(observer, [], [root, a])
    expect(calls).toEqual(['disconnect', 'observe', 'observe'])
    calls.length = 0
    expect(observeTargets(observer, first, [root, a])).toBe(first)
    expect(calls).toEqual([])
    // A new element (the target appeared, or was re-mounted): watched afresh.
    observeTargets(observer, first, [root, b])
    expect(calls).toEqual(['disconnect', 'observe', 'observe'])
  })
})

describe('watchAnchor', () => {
  it('settles after a measurement: no frame is asked for while nothing changes (issue #16 step 10f)', () => {
    const { page, env } = fakePage()
    const targets = [element('root'), element('target')]
    let measured = 0
    const stop = watchAnchor({ measure: () => measured++, targets: () => targets, remeasureMs: 750, fallbackMs: 120 }, env)
    // The first measurement, then one more for the observer's initial notifications; after that, nothing.
    for (let i = 0; i < 20; i++) page.crank()
    expect(measured).toBe(2)
    expect(page.framesRequested).toBe(2)
    expect(page.pendingFrames()).toBe(0)
    expect(page.observeCalls).toBe(2)
    // A DOM change measures once more, and the loop settles again.
    page.mutate()
    for (let i = 0; i < 20; i++) page.crank()
    expect(measured).toBe(3)
    expect(page.pendingFrames()).toBe(0)
    stop()
  })

  it('re-observing every target after each measurement would never settle (the loop this replaces)', () => {
    // The old useDomAnchor: disconnect and observe again after every measurement. Kept as a test of the fake, so the
    // test above proves something: with the old behaviour the same page asks for a frame every other frame, forever.
    const { page, env } = fakePage()
    const resize = env.createResizeObserver(() => schedule())
    let frame = 0
    let measured = 0
    const measure = (): void => {
      frame = 0
      measured++
      resize.disconnect()
      resize.observe(element('root'))
    }
    const schedule = (): void => {
      if (frame === 0) frame = env.requestFrame(measure)
    }
    schedule()
    for (let i = 0; i < 20; i++) page.crank()
    expect(measured).toBeGreaterThanOrEqual(10)
    expect(page.pendingFrames()).toBe(0)
  })

  it('measures nothing and asks for no frame while the window cannot be seen, and measures again when it is shown', () => {
    const { page, env } = fakePage()
    page.shown = false
    let measured = 0
    const stop = watchAnchor({ measure: () => measured++, targets: () => roots, remeasureMs: 750, fallbackMs: 120 }, env)
    page.mutate()
    page.crank()
    page.fireTimers()
    expect(measured).toBe(0)
    expect(page.framesRequested).toBe(0)
    expect(page.timersSet).toBe(0)
    page.setShown(true)
    for (let i = 0; i < 5; i++) page.crank()
    expect(measured).toBe(2)
    // Hidden while a measurement is pending: it is dropped, not run into a window nobody sees.
    page.mutate()
    page.setShown(false)
    page.crank()
    expect(measured).toBe(2)
    stop()
  })

  it('measures from the timeout where frames do not come, once', () => {
    const { page, env } = fakePage()
    let measured = 0
    const stop = watchAnchor({ measure: () => measured++, targets: () => roots, remeasureMs: 750, fallbackMs: 120 }, env)
    expect(page.fireTimers()).toBe(1)
    expect(measured).toBe(1)
    // Its animation frame was cancelled: the same measurement does not run twice.
    page.crank()
    expect(measured).toBe(2) // the observer's initial notification, in the frame
    stop()
    page.mutate()
    page.crank()
    page.fireTimers()
    expect(measured).toBe(2)
  })
})
