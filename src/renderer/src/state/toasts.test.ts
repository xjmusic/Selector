import { afterEach, describe, expect, it, vi } from 'vitest'
import { attempt, errorMessage, useToasts } from './toasts'

afterEach(() => {
  useToasts.setState({ toasts: [] })
  vi.useRealTimers()
})

describe('errorMessage', () => {
  it('strips the Electron invoke prefix', () => {
    expect(
      errorMessage(new Error("Error invoking remote method 'selector:playlists.listRemote': Error: Spotify is not connected")),
    ).toBe('Spotify is not connected')
  })
  it('passes plain messages and strings through', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('plain')).toBe('plain')
    expect(errorMessage({})).toBe('Unknown error')
  })
})

describe('toasts', () => {
  it('pushes, caps and auto-dismisses', () => {
    vi.useFakeTimers()
    const { push } = useToasts.getState()
    for (let i = 0; i < 7; i++) push('info', `m${i}`)
    expect(useToasts.getState().toasts.map((t) => t.message)).toEqual(['m2', 'm3', 'm4', 'm5', 'm6'])
    vi.advanceTimersByTime(6000)
    expect(useToasts.getState().toasts).toEqual([])
  })
  it('dismisses the notes shown before a moment, but keeps errors and later ones', () => {
    const { push } = useToasts.getState()
    push('info', 'about the previous record')
    push('error', 'a failure')
    const cut = performance.now() + 1
    useToasts.setState((state) => ({ toasts: [...state.toasts, { id: 999, kind: 'success', message: 'later', at: cut + 5 }] }))
    useToasts.getState().dismissBefore(cut)
    expect(useToasts.getState().toasts.map((t) => t.message)).toEqual(['a failure', 'later'])
  })
  it('attempt returns the value, or toasts and returns undefined', async () => {
    expect(await attempt('Doing', async () => 7)).toBe(7)
    expect(
      await attempt('Sync', async () => {
        throw new Error('offline')
      }),
    ).toBeUndefined()
    expect(useToasts.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: 'Sync: offline' })
  })
})
