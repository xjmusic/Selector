import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent } from '@shared/ipc'

function fakeBridge(answer: boolean) {
  const appListeners: ((event: AppEvent) => void)[] = []
  let asked = 0
  vi.stubGlobal('window', {
    selector: {
      onEvent(listener: (event: AppEvent) => void) {
        appListeners.push(listener)
        return () => undefined
      },
      app: {
        isWindowShown: () => {
          asked++
          return Promise.resolve(answer)
        },
      },
    },
  })
  return {
    appListeners,
    asked: () => asked,
    send: (event: AppEvent) => appListeners.forEach((listener) => listener(event)),
  }
}

const settle = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('state/windowShown', () => {
  beforeEach(() => vi.resetModules())
  afterEach(() => vi.unstubAllGlobals())

  it('is shown until the main process answers, then follows its answer and its events', async () => {
    const bridge = fakeBridge(false)
    const { getWindowShown, subscribeWindowShown } = await import('./windowShown')
    const seen: boolean[] = []
    subscribeWindowShown(() => seen.push(getWindowShown()))
    expect(getWindowShown()).toBe(true)
    await settle()
    expect(getWindowShown()).toBe(false)
    bridge.send({ type: 'window-shown', shown: true })
    bridge.send({ type: 'window-shown', shown: true })
    bridge.send({ type: 'settings-changed', settings: {} as never })
    bridge.send({ type: 'window-shown', shown: false })
    expect(seen).toEqual([false, true, false])
  })

  it('asks once and listens once, however many subscribers come and go (10,000 here)', async () => {
    const bridge = fakeBridge(true)
    const { subscribeWindowShown, setWindowShown } = await import('./windowShown')
    let calls = 0
    for (let i = 0; i < 10_000; i++) subscribeWindowShown(() => calls++)()
    await settle()
    expect(bridge.asked()).toBe(1)
    expect(bridge.appListeners.length).toBe(1)
    // Every one of them unsubscribed: nobody is told any more.
    setWindowShown(false)
    expect(calls).toBe(0)
  })

  it('does nothing without the bridge (a unit test, or a page without the preload)', async () => {
    vi.stubGlobal('window', {})
    const { getWindowShown, subscribeWindowShown } = await import('./windowShown')
    subscribeWindowShown(() => undefined)
    await settle()
    expect(getWindowShown()).toBe(true)
  })
})
