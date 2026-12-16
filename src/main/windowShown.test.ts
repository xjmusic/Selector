import { afterEach, describe, expect, it, vi } from 'vitest'
import { RECHECK_MS, watchWindowShown, windowShown, type ShowableWindow } from './windowShown'

type Event = 'show' | 'hide' | 'minimize' | 'restore' | 'focus' | 'maximize' | 'unmaximize'

function fakeWindow(state: { visible: boolean; minimized: boolean; destroyed?: boolean }): ShowableWindow & { emit(event: Event): void } {
  const listeners = new Map<Event, (() => void)[]>()
  return {
    isVisible: () => {
      if (state.destroyed) throw new Error('Object has been destroyed')
      return state.visible
    },
    isMinimized: () => {
      if (state.destroyed) throw new Error('Object has been destroyed')
      return state.minimized
    },
    isDestroyed: () => !!state.destroyed,
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) listener()
    },
  }
}

describe('windowShown', () => {
  it('is true only for a visible window that is not minimised', () => {
    expect(windowShown({ isVisible: () => true, isMinimized: () => false })).toBe(true)
    expect(windowShown({ isVisible: () => false, isMinimized: () => false })).toBe(false)
    expect(windowShown({ isVisible: () => true, isMinimized: () => true })).toBe(false)
  })
})

describe('watchWindowShown', () => {
  afterEach(() => vi.useRealTimers())

  it('reports each change once, in order, and nothing when the state does not change', () => {
    const state = { visible: false, minimized: false }
    const win = fakeWindow(state)
    const seen: boolean[] = []
    watchWindowShown(win, (shown) => seen.push(shown))
    win.emit('hide') // already hidden: nothing
    state.visible = true
    win.emit('show')
    win.emit('show')
    // Minimised: reported from the event even if the window still says it is not minimised.
    win.emit('minimize')
    state.minimized = true
    win.emit('minimize')
    state.minimized = false
    win.emit('restore')
    state.visible = false
    win.emit('hide')
    expect(seen).toEqual([true, false, true, false])
  })

  it('a window restored while hidden stays not shown', () => {
    const state = { visible: true, minimized: false }
    const win = fakeWindow(state)
    const seen: boolean[] = []
    watchWindowShown(win, (shown) => seen.push(shown))
    state.visible = false
    win.emit('hide')
    win.emit('restore')
    expect(seen).toEqual([false])
  })

  it('a restore that arrives before the window stops saying it is minimised is caught by the re-check', () => {
    vi.useFakeTimers()
    const state = { visible: true, minimized: false }
    const win = fakeWindow(state)
    const seen: boolean[] = []
    watchWindowShown(win, (shown) => seen.push(shown))
    state.minimized = true
    win.emit('minimize')
    // 'restore' fires, but the window's state has not caught up yet.
    win.emit('restore')
    expect(seen).toEqual([false])
    state.minimized = false
    vi.advanceTimersByTime(RECHECK_MS)
    expect(seen).toEqual([false, true])
  })

  it('a window brought back without a restore event is shown again when it takes focus or is maximised', () => {
    const state = { visible: true, minimized: false }
    const win = fakeWindow(state)
    const seen: boolean[] = []
    watchWindowShown(win, (shown) => seen.push(shown))
    state.minimized = true
    win.emit('minimize')
    state.minimized = false
    win.emit('maximize')
    state.minimized = true
    win.emit('minimize')
    state.minimized = false
    win.emit('focus')
    expect(seen).toEqual([false, true, false, true])
  })

  it('does not read a window destroyed before its re-check', () => {
    vi.useFakeTimers()
    const state = { visible: true, minimized: false, destroyed: false }
    const win = fakeWindow(state)
    const seen: boolean[] = []
    watchWindowShown(win, (shown) => seen.push(shown))
    win.emit('hide')
    state.destroyed = true
    expect(() => vi.advanceTimersByTime(RECHECK_MS)).not.toThrow()
    expect(seen).toEqual([false])
  })
})
