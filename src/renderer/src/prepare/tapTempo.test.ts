import { describe, expect, it } from 'vitest'
import { EMPTY_TAPS, TAP_MIN_COUNT, tap, tapBpm, type TapState } from './tapTempo'

const tapAll = (times: number[]): TapState => times.reduce(tap, EMPTY_TAPS)

describe('tap tempo', () => {
  it('needs a few taps before it says anything', () => {
    let state = EMPTY_TAPS
    for (let i = 0; i < TAP_MIN_COUNT - 1; i++) {
      state = tap(state, i * 500)
      expect(tapBpm(state)).toBeNull()
    }
    expect(tapBpm(tap(state, (TAP_MIN_COUNT - 1) * 500))).toBe(120)
  })
  it('fits a line through jittery taps', () => {
    const jitter = [0, 9, -7, 5, -11, 8, -4, 6, -9, 3, 7, -5]
    const state = tapAll(jitter.map((j, i) => 1000 + i * (60000 / 126) + j))
    expect(Math.abs((tapBpm(state) ?? 0) - 126)).toBeLessThan(0.6)
  })
  it('starts over after a pause', () => {
    let state = tapAll([0, 500, 1000, 1500])
    state = tap(state, 1500 + 2500)
    expect(state.times).toEqual([4000])
    expect(tapBpm(state)).toBeNull()
  })
  it('ignores tempos no record has', () => {
    expect(tapBpm(tapAll([0, 100, 200, 300, 400]))).toBeNull()
    expect(tapBpm(tapAll([0, 1900, 3800, 5700]))).toBeNull()
  })
  it('keeps only recent taps', () => {
    const state = tapAll(Array.from({ length: 100 }, (_, i) => i * 480))
    expect(state.times.length).toBeLessThanOrEqual(32)
    expect(tapBpm(state)).toBe(125)
  })
})
