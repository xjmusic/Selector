import { describe, expect, it } from 'vitest'
import { convertedFrames, resampleWindow } from './resample'

const sine = (hz: number, rate: number, frames: number, phase = 0): Float32Array => {
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i++) out[i] = Math.sin((2 * Math.PI * hz * i) / rate + phase)
  return out
}

/** Gain (dB) of `hz` through a 44.1 → 48 kHz conversion, and the error left once that gain is taken out (dB below). */
function response(hz: number, inRate = 44100, outRate = 48000): { gainDb: number; errorDb: number } {
  const frames = inRate
  const out = resampleWindow({ channels: [sine(hz, inRate, frames)], sampleRate: inRate, startFrame: 0, totalFrames: frames }, outRate).channels[0]
  const ideal = sine(hz, outRate, out.length)
  let dot = 0
  let energy = 0
  // Away from the ends, where the record stops.
  for (let i = 100; i < out.length - 100; i++) {
    dot += out[i] * ideal[i]
    energy += ideal[i] * ideal[i]
  }
  const gain = dot / energy
  let error = 0
  for (let i = 100; i < out.length - 100; i++) error += (out[i] - gain * ideal[i]) ** 2
  return { gainDb: 20 * Math.log10(gain), errorDb: 10 * Math.log10((gain * gain * energy) / error) }
}

describe('resampleWindow', () => {
  it('keeps the audible band flat and clean where the deck interpolator lost treble', () => {
    for (const hz of [100, 1000, 5000, 10000, 14000, 16000]) {
      const { gainDb, errorDb } = response(hz)
      expect(Math.abs(gainDb), `${hz} Hz gain`).toBeLessThan(0.1)
      expect(errorDb, `${hz} Hz error`).toBeGreaterThan(60)
    }
    // Near the cutoff (0.9 of 22.05 kHz, as Chromium's) a 32-tap filter ripples, as Chromium's does: within 1 dB.
    expect(Math.abs(response(18000).gainDb)).toBeLessThan(1)
  })

  it('does not move the timeline: a sine comes out in phase', () => {
    const { gainDb } = response(3000)
    // A delay of even a tenth of a sample at 3 kHz would show as a projection loss; the sine is in phase.
    expect(gainDb).toBeGreaterThan(-0.01)
  })

  it('filters what the output rate cannot hold when converting down', () => {
    const { gainDb } = response(30000, 96000, 48000)
    expect(gainDb).toBeLessThan(-40)
    expect(Math.abs(response(10000, 96000, 48000).gainDb)).toBeLessThan(0.05)
  })

  it('gives a window exactly the frames of the whole record it holds', () => {
    const rate = 44100
    const total = rate * 3
    const left = sine(440, rate, total)
    const right = sine(5123, rate, total, 1)
    const whole = resampleWindow({ channels: [left, right], sampleRate: rate, startFrame: 0, totalFrames: total }, 48000)
    expect(whole.totalFrames).toBe(convertedFrames(total, rate, 48000))
    expect(whole.channels[0].length).toBe(whole.totalFrames)
    for (const [from, to] of [
      [0, 20000],
      [12345, 70001],
      [100000, total],
    ]) {
      const part = resampleWindow({ channels: [left.slice(from, to), right.slice(from, to)], sampleRate: rate, startFrame: from, totalFrames: total }, 48000)
      expect(part.channels[0].length).toBeGreaterThan(0)
      // Only frames whose taps the window holds: the window's own seconds less 16 input frames at an inner edge.
      expect(part.startFrame).toBeLessThanOrEqual(Math.ceil(((from + 16) * 48000) / rate) + 1)
      if (to === total) expect(part.startFrame + part.channels[0].length).toBe(whole.totalFrames)
      for (let c = 0; c < 2; c++) expect(part.channels[c]).toEqual(whole.channels[c].subarray(part.startFrame, part.startFrame + part.channels[c].length))
    }
  })

  it('returns audio already at the rate as it is', () => {
    const audio = { channels: [new Float32Array(10)], sampleRate: 48000, startFrame: 0, totalFrames: 10 }
    expect(resampleWindow(audio, 48000)).toBe(audio)
  })
})
