import { describe, expect, it } from 'vitest'
import { PEAK_CEILING_DB, SILENCE_DB, TARGET_LUFS, estimateLoudness, measureLoudness, slidingLoudness } from './loudness'
import { synthesizeDemoTrack } from './synth'
import { dbToGain } from './util'

function sine(hz: number, peakDb: number, seconds: number, sampleRate = 48000): Float32Array {
  const x = new Float32Array(Math.round(seconds * sampleRate))
  const amp = dbToGain(peakDb)
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / sampleRate)
  return x
}

describe('measureLoudness', () => {
  it.each([48000, 44100, 96000])('reads a stereo 997 Hz sine at -20 dBFS as -20 LUFS (BS.1770 reference), %i Hz', (sr) => {
    const x = sine(997, -20, 10, sr)
    const m = measureLoudness([x, x], sr)
    expect(m.lufs).toBeCloseTo(-20, 0)
    expect(Math.abs(m.lufs + 20)).toBeLessThan(0.15)
    expect(m.peakDb).toBeCloseTo(-20, 1)
    expect(m.rmsDb).toBeCloseTo(-23.01, 1)
    expect(m.gainDb).toBeCloseTo(TARGET_LUFS + 20, 0)
  })

  it('a single channel carrying the sine reads 3 dB lower', () => {
    const x = sine(997, -20, 10)
    const m = measureLoudness([x, new Float32Array(x.length)], 48000)
    expect(Math.abs(m.lufs + 23.01)).toBeLessThan(0.15)
  })

  it('applies K-weighting: bass counts for less, presence for more', () => {
    const low = measureLoudness([sine(40, -20, 10)], 48000).lufs
    const mid = measureLoudness([sine(997, -20, 10)], 48000).lufs
    const high = measureLoudness([sine(4000, -20, 10)], 48000).lufs
    expect(low).toBeLessThan(mid - 3)
    expect(high).toBeGreaterThan(mid + 2)
  })

  it('gates out silence, so a pause does not change the reading', () => {
    const tone = sine(997, -18, 10)
    const withPause = new Float32Array(tone.length * 2)
    withPause.set(tone, 0)
    const a = measureLoudness([tone], 48000)
    const b = measureLoudness([withPause], 48000)
    expect(Math.abs(a.lufs - b.lufs)).toBeLessThan(0.2)
    expect(Math.abs(a.rmsDb - b.rmsDb)).toBeLessThan(0.2)
  })
})

describe('estimateLoudness', () => {
  it('never lets the gained peak exceed -1 dBFS', () => {
    const quietButPeaky = sine(997, -30, 5)
    quietButPeaky[1000] = 0.99
    const hot = sine(997, 0, 5)
    const track = synthesizeDemoTrack({ bpm: 128, bars: 8, keyTonic: 0, mode: 'minor', seed: 2 })
    for (const channels of [[quietButPeaky], [hot, hot], track.channels, [sine(60, -3, 5)]]) {
      const l = estimateLoudness(channels, 48000)
      expect(l.peakDb + l.gainDb).toBeLessThanOrEqual(PEAK_CEILING_DB + 1e-9)
      expect(Number.isFinite(l.rmsDb)).toBe(true)
      expect(Number.isFinite(l.gainDb)).toBe(true)
      expect(l.rmsDb).toBeLessThanOrEqual(l.peakDb + 0.01)
    }
    expect(estimateLoudness([hot, hot], 48000).gainDb).toBeLessThan(-10)
  })

  it('brings records of different level to the same loudness', () => {
    const a = estimateLoudness([sine(997, -12, 5)], 48000)
    const b = estimateLoudness([sine(997, -24, 5)], 48000)
    expect(b.gainDb - a.gainDb).toBeCloseTo(12, 1)
  })

  it('reports the integrated loudness the gain was derived from', () => {
    const channels = [sine(997, -20, 5), sine(997, -20, 5)]
    const l = estimateLoudness(channels, 48000)
    expect(l.lufs).toBe(measureLoudness(channels, 48000).lufs)
    expect(l.lufs).toBeCloseTo(-20, 0)
    // Not peak-limited here, so the gain is exactly the distance to the target.
    expect(l.gainDb).toBeCloseTo(TARGET_LUFS - (l.lufs as number), 1)
  })

  it('leaves silence and empty input alone with finite, JSON-safe values', () => {
    for (const channels of [[new Float32Array(48000)], [new Float32Array(0)], []]) {
      const l = estimateLoudness(channels, 48000)
      expect(l).toEqual({ rmsDb: SILENCE_DB, peakDb: SILENCE_DB, gainDb: 0 })
      expect(JSON.parse(JSON.stringify(l))).toEqual(l)
    }
  })

  it('handles audio shorter than one gating block', () => {
    const l = estimateLoudness([sine(997, -10, 0.1)], 48000)
    expect(l.peakDb).toBeCloseTo(-10, 0)
    expect(l.peakDb + l.gainDb).toBeLessThanOrEqual(PEAK_CEILING_DB)
  })
})

describe('slidingLoudness', () => {
  it('reads a steady stereo sine at its BS.1770 level in every window', () => {
    const x = sine(997, -20, 5)
    const windows = slidingLoudness([x, x], 48000, 0.4, 0.1)
    expect(windows).toHaveLength(Math.floor((5 * 48000 - 19200) / 4800) + 1)
    // The first window still contains the filters settling.
    for (const lufs of windows.slice(1)) expect(Math.abs(lufs + 20)).toBeLessThan(0.15)
  })

  it('shows a one-second dip that a long window hides', () => {
    const x = sine(997, -20, 9)
    const dip = dbToGain(-7)
    for (let i = 4 * 48000; i < 5 * 48000; i++) x[i] *= dip
    const momentary = slidingLoudness([x, x], 48000, 0.4, 0.1)
    const shortTerm = slidingLoudness([x, x], 48000, 3, 0.5)
    const steady = momentary[10]
    expect(Math.min(...momentary.slice(1)) - steady).toBeLessThan(-6.5)
    expect(Math.min(...shortTerm.slice(1)) - steady).toBeGreaterThan(-2)
  })

  it('reports silence as -Infinity and nothing for a signal shorter than one window', () => {
    expect(slidingLoudness([new Float32Array(48000)], 48000, 0.4, 0.1).every((lufs) => lufs === -Infinity)).toBe(true)
    expect(slidingLoudness([new Float32Array(100)], 48000, 0.4, 0.1)).toEqual([])
    expect(slidingLoudness([], 48000, 0.4, 0.1)).toEqual([])
  })
})
