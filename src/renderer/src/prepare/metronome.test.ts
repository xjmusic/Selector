import { describe, expect, it } from 'vitest'
import type { BeatGrid, Meter } from '@shared/types'
import { clicksBetween } from './metronome'

const grid: BeatGrid = { bpm: 120, firstBeatSec: 0.25 }
const meter: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 1 }

describe('clicksBetween', () => {
  it('clicks every beat in the window, accenting bar starts', () => {
    const clicks = clicksBetween(grid, meter, 0, 3)
    expect(clicks.map((c) => c.beat)).toEqual([0, 1, 2, 3, 4, 5])
    expect(clicks.map((c) => c.sec)).toEqual([0.25, 0.75, 1.25, 1.75, 2.25, 2.75])
    expect(clicks.filter((c) => c.accent).map((c) => c.beat)).toEqual([1, 5])
  })
  it('consecutive windows neither repeat nor skip a beat', () => {
    const seen: number[] = []
    let from = 0
    for (let i = 1; i <= 400; i++) {
      const to = i * 0.0251
      for (const click of clicksBetween(grid, meter, from, to)) seen.push(click.beat)
      from = to
    }
    expect(seen).toEqual(Array.from({ length: seen.length }, (_, i) => i))
    expect(seen.length).toBe(20)
  })
  it('a beat exactly on the window edge belongs to the later window', () => {
    expect(clicksBetween(grid, meter, 0, 0.75).map((c) => c.beat)).toEqual([0])
    expect(clicksBetween(grid, meter, 0.75, 1).map((c) => c.beat)).toEqual([1])
  })
  it('is silent before beat 0 and after the last whole beat', () => {
    expect(clicksBetween(grid, meter, -5, 0.2)).toEqual([])
    expect(clicksBetween(grid, meter, 0, 100, 3).map((c) => c.beat)).toEqual([0, 1, 2])
    expect(clicksBetween({ bpm: 0, firstBeatSec: 0 }, meter, 0, 10)).toEqual([])
    expect(clicksBetween(grid, meter, 2, 2)).toEqual([])
  })
})
