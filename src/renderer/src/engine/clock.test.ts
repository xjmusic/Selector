import { describe, expect, it } from 'vitest'
import { clockAdvances, clockFallbackOf, createClock, simulatedTime } from './clock'

describe('createClock', () => {
  it('pins master beat 0 to the start time and converts both ways', () => {
    const clock = createClock(120, 10)
    expect(clock.contextTimeOf(0)).toBe(10)
    expect(clock.contextTimeOf(4)).toBe(12)
    expect(clock.masterBeatAt(11)).toBe(2)
    expect(clock.masterBeatAt(9.5)).toBe(-1)
    expect(() => createClock(0, 0)).toThrow(/Invalid target tempo/)
    expect(() => createClock(Number.NaN, 0)).toThrow(/Invalid target tempo/)
  })
})

describe('clockFallbackOf', () => {
  it('never simulates outside the smoke test', () => {
    expect(clockFallbackOf(null)).toBe('none')
    expect(clockFallbackOf(undefined)).toBe('none')
    expect(clockFallbackOf({ smoke: false, smokeNoAudio: false })).toBe('none')
    // The flag alone means nothing: it belongs to a smoke run.
    expect(clockFallbackOf({ smoke: false, smokeNoAudio: true })).toBe('none')
  })

  it('probes in a smoke run and is forced by SELECTOR_SMOKE_NO_AUDIO', () => {
    expect(clockFallbackOf({ smoke: true, smokeNoAudio: false })).toBe('simulate')
    expect(clockFallbackOf({ smoke: true, smokeNoAudio: true })).toBe('force')
  })
})

describe('simulatedTime', () => {
  it('starts on the frozen context time and follows the wall clock from there', () => {
    let wall = 5000
    const time = simulatedTime(1.25, () => wall)
    expect(time.simulated).toBe(true)
    expect(time.now()).toBe(1.25)
    wall += 500
    expect(time.now()).toBe(1.75)
    wall += 2000
    expect(time.now()).toBe(3.75)
  })

  it('never runs backwards when the wall clock is set back', () => {
    let wall = 5000
    const time = simulatedTime(2, () => wall)
    wall -= 1000
    expect(time.now()).toBe(2)
  })

  it('drives a master clock like a context would', () => {
    let wall = 0
    const time = simulatedTime(0.5, () => wall)
    const clock = createClock(120, time.now() + 0.1)
    expect(clock.masterBeatAt(time.now())).toBeCloseTo(-0.2, 10)
    wall += 1100
    expect(clock.masterBeatAt(time.now())).toBeCloseTo(2, 10)
  })
})

describe('clockAdvances', () => {
  const instant = { sleep: async () => undefined }

  it('is true as soon as the clock moves', async () => {
    let reads = 0
    const read = (): number => (reads++ < 3 ? 0 : 0.01)
    expect(await clockAdvances(read, { ...instant, timeoutMs: 1000, stepMs: 10 })).toBe(true)
    // It did not wait out the timeout.
    expect(reads).toBeLessThan(10)
  })

  it('is false for a clock that stands still, after the timeout and no longer', async () => {
    let slept = 0
    const sleep = async (ms: number): Promise<void> => {
      slept += ms
    }
    expect(await clockAdvances(() => 3.5, { sleep, timeoutMs: 200, stepMs: 20 })).toBe(false)
    expect(slept).toBe(200)
  })

  it('compares with the first reading, so a clock already far along still has to move', async () => {
    expect(await clockAdvances(() => 1234.5, { ...instant, timeoutMs: 50 })).toBe(false)
    let t = 1234.5
    expect(await clockAdvances(() => (t += 0.001), { ...instant, timeoutMs: 50 })).toBe(true)
  })
})
