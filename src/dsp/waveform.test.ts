import { describe, expect, it } from 'vitest'
import { splitBands } from './filters'
import { buildWaveform, peakColumns } from './waveform'

const SR = 44100

function sine(hz: number, seconds: number, amp: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return x
}

describe('peakColumns', () => {
  it('takes the peak of each column', () => {
    const x = new Float32Array(1000)
    x[5] = -0.5
    x[150] = 0.25
    x[999] = 1
    const p = peakColumns(x, 1000, 10)
    expect(p).toHaveLength(10)
    expect(p[0]).toBe(0.5)
    expect(p[1]).toBe(0.25)
    expect(p[2]).toBe(0)
    expect(p[9]).toBe(1)
  })
})

describe('buildWaveform', () => {
  it('has one column per 10 ms by default and equal-length bands', () => {
    const w = buildWaveform(sine(1000, 2.345, 0.5), SR)
    expect(w.pointsPerSecond).toBe(100)
    expect(w.durationSec).toBeCloseTo(2.345, 3)
    expect(w.low).toBeInstanceOf(Uint8Array)
    expect(w.low).toHaveLength(235)
    expect(w.mid).toHaveLength(235)
    expect(w.high).toHaveLength(235)
    expect(buildWaveform(sine(1000, 2, 0.5), SR, 50).mid).toHaveLength(100)
  })

  it('puts each frequency in its band, scaled to 0..255', () => {
    // Bass for the first second, mids for the second, highs for the third.
    const x = new Float32Array(SR * 3)
    x.set(sine(60, 1, 0.8), 0)
    x.set(sine(1000, 1, 0.4), SR)
    x.set(sine(10000, 1, 0.2), 2 * SR)
    const w = buildWaveform(x, SR)
    const at = (arr: Uint8Array, sec: number): number => arr[Math.round(sec * 100)]
    expect(at(w.low, 0.5)).toBeGreaterThan(245)
    expect(at(w.mid, 0.5)).toBeLessThan(8)
    expect(at(w.high, 0.5)).toBeLessThan(8)
    // Half the amplitude of the bass: about half of full scale.
    expect(at(w.mid, 1.5)).toBeGreaterThan(115)
    expect(at(w.mid, 1.5)).toBeLessThan(140)
    expect(at(w.low, 1.5)).toBeLessThan(8)
    expect(at(w.high, 2.5)).toBeGreaterThan(55)
    expect(at(w.high, 2.5)).toBeLessThan(72)
    expect(at(w.mid, 2.5)).toBeLessThan(8)
    expect(Math.max(...w.low, ...w.mid, ...w.high)).toBe(255)
  })

  it('accepts pre-split bands and custom crossovers', () => {
    const x = sine(300, 1, 0.5)
    const lowIfHighCrossover = buildWaveform(x, SR, 100, { lowMidHz: 350, midHighHz: 4000 })
    const midIfLowCrossover = buildWaveform(x, SR, 100, { lowMidHz: 120, midHighHz: 4000 })
    expect(lowIfHighCrossover.low[50]).toBeGreaterThan(lowIfHighCrossover.mid[50])
    expect(midIfLowCrossover.mid[50]).toBeGreaterThan(midIfLowCrossover.low[50])
    const fromBands = buildWaveform(splitBands(x, SR, 120, 4000), SR)
    expect(fromBands.mid).toHaveLength(100)
    expect(Math.abs(fromBands.mid[50] - midIfLowCrossover.mid[50])).toBeLessThanOrEqual(3)
  })

  it('returns all zeros for silence and nothing for empty input', () => {
    const w = buildWaveform(new Float32Array(SR), SR)
    expect(Math.max(...w.low, ...w.mid, ...w.high)).toBe(0)
    const empty = buildWaveform(new Float32Array(0), SR)
    expect(empty.low).toHaveLength(0)
    expect(empty.durationSec).toBe(0)
  })
})
