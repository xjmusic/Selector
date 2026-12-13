import { describe, expect, it } from 'vitest'
import { createClock } from './clock'
import { EQ_MAX, FILTER_DEAD_ZONE, echoTailSec, filterFrequencies, userGainFor } from './graph'

describe('filterFrequencies', () => {
  it('is a true bypass at and around the centre', () => {
    for (const value of [0, FILTER_DEAD_ZONE / 2, -FILTER_DEAD_ZONE, Number.NaN]) {
      expect(filterFrequencies(value, 48000)).toEqual({ lowpassHz: 24000, highpassHz: 0 })
    }
  })

  it('sweeps a low-pass down to the left and leaves the high-pass open', () => {
    let previous = 24000
    for (let value = -0.1; value >= -1; value -= 0.1) {
      const { lowpassHz, highpassHz } = filterFrequencies(value, 48000)
      expect(highpassHz).toBe(0)
      expect(lowpassHz).toBeLessThan(previous)
      previous = lowpassHz
    }
    expect(previous).toBeCloseTo(90, 6)
    expect(filterFrequencies(-5, 48000).lowpassHz).toBeCloseTo(90, 6)
  })

  it('sweeps a high-pass up to the right and leaves the low-pass open', () => {
    let previous = 0
    for (let value = 0.1; value <= 1.0001; value += 0.1) {
      const { lowpassHz, highpassHz } = filterFrequencies(value, 44100)
      expect(lowpassHz).toBe(22050)
      expect(highpassHz).toBeGreaterThan(previous)
      previous = highpassHz
    }
    expect(previous).toBeCloseTo(9000, 3)
  })
})

describe('userGainFor', () => {
  it('clamps the knob and lets a kill win', () => {
    expect(userGainFor(1, false)).toBe(1)
    expect(userGainFor(9, false)).toBe(EQ_MAX)
    expect(userGainFor(-1, false)).toBe(0)
    expect(userGainFor(1.2, true)).toBe(0)
    expect(userGainFor(Number.NaN, false)).toBe(1)
  })
})

describe('clock', () => {
  it('maps master beats to context time and back', () => {
    const clock = createClock(120, 2)
    expect(clock.contextTimeOf(0)).toBe(2)
    expect(clock.contextTimeOf(4)).toBe(4)
    expect(clock.masterBeatAt(3)).toBe(2)
    expect(clock.masterBeatAt(clock.contextTimeOf(17.25))).toBeCloseTo(17.25, 12)
    expect(() => createClock(0, 0)).toThrow()
  })

  it('gives an echo tail long enough for the repeats to die away', () => {
    expect(echoTailSec(60 / 126)).toBeGreaterThan(3)
  })
})
