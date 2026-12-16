import { describe, expect, it } from 'vitest'
import { watchWindowShown, windowShown, type ShowableWindow } from './windowShown'

type Event = 'show' | 'hide' | 'minimize' | 'restore'

function fakeWindow(state: { visible: boolean; minimized: boolean }): ShowableWindow & { emit(event: Event): void } {
  const listeners = new Map<Event, (() => void)[]>()
  return {
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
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
})
