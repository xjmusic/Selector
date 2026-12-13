import { describe, expect, it } from 'vitest'
import { clamp, dbToGain, decimate, gainToDb, nextPow2, peak, resampleLinear, rms, seededRandom, toMono } from './util'

describe('util', () => {
  it('converts between dB and gain', () => {
    expect(dbToGain(0)).toBe(1)
    expect(dbToGain(-6.0206)).toBeCloseTo(0.5, 4)
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 3)
    expect(gainToDb(0)).toBe(-Infinity)
    expect(gainToDb(dbToGain(-17.3))).toBeCloseTo(-17.3, 9)
  })

  it('mixes to mono without touching the input', () => {
    const l = Float32Array.from([1, 0, -1, 0.5])
    const r = Float32Array.from([0, 1, -1, -0.5])
    expect(Array.from(toMono([l, r]))).toEqual([0.5, 0.5, -1, 0])
    const single = toMono([l])
    expect(single).not.toBe(l)
    expect(Array.from(single)).toEqual(Array.from(l))
    expect(Array.from(toMono([l, r, r]))[0]).toBeCloseTo(1 / 3, 6)
    expect(toMono([]).length).toBe(0)
  })

  it('measures peak and rms', () => {
    const x = new Float32Array(44100)
    for (let i = 0; i < x.length; i++) x[i] = 0.8 * Math.sin((2 * Math.PI * 441 * i) / 44100)
    expect(peak(x)).toBeCloseTo(0.8, 3)
    expect(rms(x)).toBeCloseTo(0.8 / Math.SQRT2, 4)
    expect(rms(x, 10, 10)).toBe(0)
    expect(peak(Float32Array.from([0.1, -0.9, 0.3]))).toBeCloseTo(0.9, 6)
  })

  it('decimates by averaging', () => {
    expect(Array.from(decimate(Float32Array.from([1, 3, 5, 7, 9]), 2))).toEqual([2, 6])
    const x = Float32Array.from([1, 2, 3])
    const same = decimate(x, 1)
    expect(same).not.toBe(x)
    expect(Array.from(same)).toEqual([1, 2, 3])
  })

  it('resamples linearly with the expected length and values', () => {
    const ramp = new Float32Array(100)
    for (let i = 0; i < 100; i++) ramp[i] = i
    const up = resampleLinear(ramp, 100, 200)
    expect(up.length).toBe(200)
    expect(up[1]).toBeCloseTo(0.5, 6)
    expect(up[100]).toBeCloseTo(50, 6)
    const down = resampleLinear(ramp, 100, 50)
    expect(down.length).toBe(50)
    expect(down[10]).toBeCloseTo(20, 6)
  })

  it('has small integer helpers', () => {
    expect(nextPow2(1)).toBe(1)
    expect(nextPow2(1000)).toBe(1024)
    expect(nextPow2(1024)).toBe(1024)
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-1, 0, 3)).toBe(0)
  })

  it('has a deterministic, well-spread PRNG', () => {
    const a = seededRandom(42)
    const b = seededRandom(42)
    const c = seededRandom(43)
    let sum = 0
    let differs = false
    for (let i = 0; i < 10000; i++) {
      const v = a()
      expect(v).toBe(b())
      if (v !== c()) differs = true
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      sum += v
    }
    expect(differs).toBe(true)
    expect(sum / 10000).toBeGreaterThan(0.48)
    expect(sum / 10000).toBeLessThan(0.52)
  })
})
