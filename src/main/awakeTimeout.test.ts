import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { awakeTimeout } from './awakeTimeout'

describe('awakeTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('fires after the time asked when the process runs normally', () => {
    const fired = vi.fn()
    awakeTimeout(15_000, fired)
    vi.advanceTimersByTime(14_999)
    expect(fired).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fired).toHaveBeenCalledTimes(1)
  })

  it('does not count a stall: a 15 s stall uses up only one late tick', () => {
    let clock = 0
    const fired = vi.fn()
    awakeTimeout(15_000, fired, { tickMs: 250, now: () => clock })
    // 2 s awake, then the process stands still for 15 s: the next tick runs on waking.
    for (let i = 0; i < 8; i++) {
      clock += 250
      vi.advanceTimersByTime(250)
    }
    clock += 15_000
    vi.advanceTimersByTime(250)
    expect(fired).not.toHaveBeenCalled()
    // Awake so far: 2 s + 0.5 s for the late tick. The rest, 12.5 s, still has to pass.
    for (let i = 0; i < 49; i++) {
      clock += 250
      vi.advanceTimersByTime(250)
    }
    expect(fired).not.toHaveBeenCalled()
    clock += 250
    vi.advanceTimersByTime(250)
    expect(fired).toHaveBeenCalledTimes(1)
  })

  it('never fires once cancelled', () => {
    const fired = vi.fn()
    const cancel = awakeTimeout(1000, fired)
    vi.advanceTimersByTime(500)
    cancel()
    vi.advanceTimersByTime(5000)
    expect(fired).not.toHaveBeenCalled()
  })
})
