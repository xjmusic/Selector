import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent } from '@shared/ipc'

/** A page with a hand-cranked requestAnimationFrame and a bridge whose window state the test controls. */
function fakePage(options: { shownAnswer?: boolean } = {}) {
  let nextHandle = 1
  const frames = new Map<number, (time: number) => void>()
  const docListeners = new Map<string, (() => void)[]>()
  const appListeners: ((event: AppEvent) => void)[] = []
  const page = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    frames,
    appListeners,
    /** Runs the frames requested so far, as Chromium would at its next frame. */
    crank(time = 0): number {
      const due = [...frames.entries()]
      frames.clear()
      for (const [, callback] of due) callback(time)
      return due.length
    },
    setVisibility(state: 'visible' | 'hidden') {
      page.visibilityState = state
      for (const listener of docListeners.get('visibilitychange') ?? []) listener()
    },
    send(event: AppEvent) {
      for (const listener of appListeners) listener(event)
    },
  }
  vi.stubGlobal('document', {
    get visibilityState() {
      return page.visibilityState
    },
    addEventListener(type: string, listener: () => void) {
      docListeners.set(type, [...(docListeners.get(type) ?? []), listener])
    },
  })
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
    const handle = nextHandle++
    frames.set(handle, callback)
    return handle
  })
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle))
  vi.stubGlobal('window', {
    selector: {
      onEvent(listener: (event: AppEvent) => void) {
        appListeners.push(listener)
        return () => appListeners.splice(appListeners.indexOf(listener), 1)
      },
      app: { isWindowShown: () => Promise.resolve(options.shownAnswer ?? true) },
    },
  })
  return page
}

describe('perform/frame', () => {
  beforeEach(() => vi.resetModules())
  afterEach(() => vi.unstubAllGlobals())

  it('runs once per frame while subscribed, and stops when the last listener leaves', async () => {
    const page = fakePage()
    const { onFrame } = await import('./frame')
    const calls: number[] = []
    const stop = onFrame((time) => calls.push(time))
    expect(page.crank(16)).toBe(1)
    expect(page.crank(32)).toBe(1)
    expect(calls).toEqual([16, 32])
    stop()
    expect(page.frames.size).toBe(0)
    expect(page.crank()).toBe(0)
  })

  it('asks the main process at the first subscriber and paints nothing in a window that is not shown', async () => {
    const page = fakePage({ shownAnswer: false })
    const { onFrame } = await import('./frame')
    let calls = 0
    onFrame(() => calls++)
    // The answer is not in yet: a shown window must not wait for it.
    expect(page.frames.size).toBe(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(page.frames.size).toBe(0)
    // A hidden window (the memory benchmark's): however long the set, no frame is requested.
    for (let i = 0; i < 1000; i++) page.crank()
    expect(calls).toBe(0)
  })

  it('stops when the window is minimised or hidden and resumes when it is shown again', async () => {
    const page = fakePage()
    const { onFrame } = await import('./frame')
    let calls = 0
    onFrame(() => calls++)
    await Promise.resolve()
    page.crank()
    page.send({ type: 'window-shown', shown: false })
    expect(page.frames.size).toBe(0)
    page.crank()
    expect(calls).toBe(1)
    page.send({ type: 'window-shown', shown: true })
    expect(page.frames.size).toBe(1)
    page.crank()
    expect(calls).toBe(2)
    // Shown twice: still one frame in flight, never two loops.
    page.send({ type: 'window-shown', shown: true })
    expect(page.frames.size).toBe(1)
  })

  it('also stops for a hidden page, and needs both to run again', async () => {
    const page = fakePage()
    const { onFrame } = await import('./frame')
    onFrame(() => undefined)
    await Promise.resolve()
    page.setVisibility('hidden')
    expect(page.frames.size).toBe(0)
    page.send({ type: 'window-shown', shown: false })
    page.setVisibility('visible')
    expect(page.frames.size).toBe(0)
    page.send({ type: 'window-shown', shown: true })
    expect(page.frames.size).toBe(1)
  })

  it('subscribes to the bridge once, however many listeners come and go', async () => {
    const page = fakePage()
    const { onFrame } = await import('./frame')
    for (let i = 0; i < 10_000; i++) onFrame(() => undefined)()
    expect(page.appListeners.length).toBe(1)
    expect(page.frames.size).toBe(0)
  })
})
