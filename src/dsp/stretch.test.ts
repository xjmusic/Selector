import { describe, expect, it } from 'vitest'
import { fftInPlace, hannWindow } from './fft'
import { detectTransients, timeStretch } from './stretch'
import { synthesizeDemoTrack } from './synth'
import { detectGrid } from './tempo'
import { gainToDb, rms, seededRandom, toMono } from './util'

const SR = 44100
const RATIOS = [0.8, 0.94, 1.0, 1.06, 1.25]

function sine(hz: number, seconds: number, amp = 0.5, phase = 0): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR + phase)
  return x
}

/** Frequency (Hz) of the strongest spectral peak, with parabolic interpolation, plus spectral purity. */
function spectralPeak(x: Float32Array, size = 65536): { hz: number; purityDb: number } {
  const start = Math.floor((x.length - size) / 2)
  const window = hannWindow(size)
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  for (let i = 0; i < size; i++) re[i] = x[start + i] * window[i]
  fftInPlace(re, im)
  const mag = new Float64Array(size / 2)
  let best = 1
  for (let k = 1; k < size / 2; k++) {
    mag[k] = Math.hypot(re[k], im[k])
    if (mag[k] > mag[best]) best = k
  }
  const a = Math.log(mag[best - 1])
  const b = Math.log(mag[best])
  const c = Math.log(mag[best + 1])
  const delta = (0.5 * (a - c)) / (a - 2 * b + c)
  // Purity: energy within +-3 % of the peak versus everything else.
  let inside = 0
  let outside = 0
  for (let k = 1; k < size / 2; k++) {
    if (Math.abs(k - best) <= Math.max(4, best * 0.03)) inside += mag[k] * mag[k]
    else outside += mag[k] * mag[k]
  }
  return { hz: ((best + delta) * SR) / size, purityDb: 10 * Math.log10(inside / (outside + 1e-30)) }
}

/** A 60 s click train over a quiet bass tone; returns the click positions too. */
function clickTrain(seconds: number): { signal: Float32Array; clicks: number[] } {
  const signal = sine(110, seconds, 0.03)
  const clicks: number[] = []
  // A spacing that is not a multiple of any frame size, so clicks hit every frame phase.
  for (let at = 5000; at < signal.length - 5000; at += 22050 + 37) {
    clicks.push(at)
    for (let i = 0; i < 40; i++) signal[at + i] += 0.9 * Math.exp(-i / 8) * (i % 2 ? -1 : 1)
  }
  return { signal, clicks }
}

function peakIndex(x: Float32Array, from: number, to: number): { index: number; value: number } {
  let index = from
  let value = 0
  for (let i = Math.max(0, from); i < Math.min(x.length, to); i++) {
    const a = Math.abs(x[i])
    if (a > value) {
      value = a
      index = i
    }
  }
  return { index, value }
}

describe('timeStretch', () => {
  it('produces exactly round(length * ratio) samples', () => {
    const rand = seededRandom(1)
    for (const length of [1, 100, 4097, 44100, 50001]) {
      const x = new Float32Array(length)
      for (let i = 0; i < length; i++) x[i] = rand() - 0.5
      for (const ratio of [0.5, 0.8, 0.94, 126 / 128, 1, 128 / 126, 1.06, 1.25, 2]) {
        const out = timeStretch([x, x], SR, ratio)
        expect(out).toHaveLength(2)
        expect(out[0].length).toBe(Math.round(length * ratio))
        expect(out[1].length).toBe(Math.round(length * ratio))
      }
    }
  })

  it('returns an untouched copy at ratio 1 and handles empty input', () => {
    const x = sine(300, 0.5)
    const out = timeStretch([x], SR, 1)
    expect(out[0]).not.toBe(x)
    expect(Array.from(out[0])).toEqual(Array.from(x))
    expect(timeStretch([new Float32Array(0)], SR, 1.1)[0]).toHaveLength(0)
    expect(timeStretch([], SR, 1.1)).toEqual([])
    expect(() => timeStretch([x], SR, 0)).toThrow()
    expect(() => timeStretch([x], SR, NaN)).toThrow()
  })

  it.each(RATIOS)('preserves the pitch and level of sines at ratio %f', (ratio) => {
    for (const hz of [55, 220, 1000, 3520]) {
      const x = sine(hz, 6)
      const [y] = timeStretch([x], SR, ratio)
      const peak = spectralPeak(y)
      expect(Math.abs(peak.hz / hz - 1)).toBeLessThan(0.005)
      // Splices must be phase-aligned: nearly all energy stays at the original frequency.
      expect(peak.purityDb).toBeGreaterThan(30)
      const quarter = Math.floor(y.length / 4)
      const levelChange = gainToDb(rms(y, quarter, 3 * quarter)) - gainToDb(rms(x))
      expect(Math.abs(levelChange)).toBeLessThan(1)
    }
  })

  it.each(RATIOS)('keeps every click of a 60 s click train within 2 ms at ratio %f, with no drift', (ratio) => {
    const { signal, clicks } = clickTrain(60)
    const [out] = timeStretch([signal], SR, ratio)
    const tolerance = Math.round(0.002 * SR)
    let worst = 0
    let firstError = 0
    let lastError = 0
    clicks.forEach((at, n) => {
      const expected = at * ratio
      const found = peakIndex(out, Math.round(expected) - 2000, Math.round(expected) + 2000)
      const error = found.index - expected
      worst = Math.max(worst, Math.abs(error))
      if (n === 0) firstError = error
      lastError = error
      // The click is still a click: not smeared or cancelled by a splice.
      expect(found.value).toBeGreaterThan(0.75)
      // ...and it happens once: nothing click-like half-way to the next one.
      if (n + 1 < clicks.length) {
        const between = (at + (clicks[n + 1] - at) / 2) * ratio
        const span = Math.round(((clicks[n + 1] - at) / 2) * ratio) - 400
        expect(peakIndex(out, Math.round(between) - span, Math.round(between) + span).value).toBeLessThan(0.2)
      }
    })
    expect(worst).toBeLessThanOrEqual(tolerance)
    // No cumulative drift: the last click is as accurate as the first.
    expect(Math.abs(lastError - firstError)).toBeLessThanOrEqual(tolerance)
  })

  it('applies identical splices to every channel, keeping the stereo image', () => {
    const track = synthesizeDemoTrack({ bpm: 128, bars: 8, keyTonic: 4, mode: 'minor', seed: 3 })
    const [l, r] = track.channels
    const half = l.map((v) => v * 0.5)
    const inverted = l.map((v) => -v)
    const [a, b, c] = timeStretch([l, half, inverted], SR, 128 / 120)
    let maxScaleError = 0
    let maxPolarityError = 0
    for (let i = 0; i < a.length; i++) {
      maxScaleError = Math.max(maxScaleError, Math.abs(b[i] - 0.5 * a[i]))
      maxPolarityError = Math.max(maxPolarityError, Math.abs(c[i] + a[i]))
    }
    expect(maxScaleError).toBeLessThan(1e-6)
    expect(maxPolarityError).toBeLessThan(1e-6)

    // A true stereo pair: mid and side both survive, i.e. no channel is delayed against the other.
    const [sl, sr] = timeStretch([l, r], SR, 128 / 120)
    const corr = (x: Float32Array, y: Float32Array): number => {
      let xy = 0
      let xx = 0
      let yy = 0
      for (let i = 0; i < x.length; i++) {
        xy += x[i] * y[i]
        xx += x[i] * x[i]
        yy += y[i] * y[i]
      }
      return xy / Math.sqrt(xx * yy)
    }
    expect(Math.abs(corr(sl, sr) - corr(l, r))).toBeLessThan(0.02)
  })

  it.each([
    [128, 126],
    [122, 128],
    [140, 126],
    [110, 126],
  ])('retimes a %i BPM record to %i BPM with the grid and level intact', (sourceBpm, targetBpm) => {
    const firstBeatSec = 0.1
    const track = synthesizeDemoTrack({ bpm: sourceBpm, bars: 24, keyTonic: 9, mode: 'minor', seed: sourceBpm, firstBeatSec })
    const ratio = sourceBpm / targetBpm
    const out = timeStretch(track.channels, SR, ratio)
    expect(out[0].length).toBe(Math.round(track.channels[0].length * ratio))
    const mono = toMono(out)
    const grid = detectGrid(mono, SR)
    expect(Math.abs(grid.bpm - targetBpm)).toBeLessThan(0.05)
    const period = 60 / targetBpm
    let phase = (grid.firstBeatSec - firstBeatSec * ratio) % period
    if (phase > period / 2) phase -= period
    if (phase < -period / 2) phase += period
    expect(Math.abs(phase)).toBeLessThan(0.002)
    const change = gainToDb(rms(mono)) - gainToDb(rms(toMono(track.channels)))
    expect(Math.abs(change)).toBeLessThan(1)

    // Every kick in the first drop lands where the stretched grid says, within 2 ms.
    const drop = track.sections.find((s) => s.kind === 'drop')!
    const source = toMono(track.channels)
    for (let beat = drop.startBeat; beat < drop.endBeat; beat += 3) {
      const at = Math.round((firstBeatSec + (beat * 60) / sourceBpm) * SR)
      // Compare the first 5 ms of the kick, sample for sample, around its expected place.
      const expected = Math.round(at * ratio)
      let bestLag = 0
      let bestScore = -Infinity
      for (let lag = -220; lag <= 220; lag++) {
        let score = 0
        for (let i = 0; i < 220; i++) score += source[at + i] * mono[expected + lag + i]
        if (score > bestScore) {
          bestScore = score
          bestLag = lag
        }
      }
      expect(Math.abs(bestLag)).toBeLessThanOrEqual(88)
    }
  })

  it('reports monotonic progress ending at 1', () => {
    const track = synthesizeDemoTrack({ bpm: 128, bars: 8, keyTonic: 0, mode: 'major', seed: 6 })
    const seen: number[] = []
    timeStretch(track.channels, SR, 1.05, { onProgress: (f) => seen.push(f) })
    expect(seen.length).toBeGreaterThan(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    expect(seen[seen.length - 1]).toBe(1)
    const atOne: number[] = []
    timeStretch(track.channels, SR, 1, { onProgress: (f) => atOne.push(f) })
    expect(atOne).toEqual([1])
  })

  it('works at other sample rates', () => {
    for (const sr of [22050, 48000, 96000]) {
      const x = new Float32Array(sr * 2)
      for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr)
      const [y] = timeStretch([x], sr, 1.1)
      expect(y.length).toBe(Math.round(x.length * 1.1))
      const middle = Math.floor(y.length / 4)
      expect(Math.abs(gainToDb(rms(y, middle, 3 * middle)) - gainToDb(rms(x)))).toBeLessThan(1)
    }
  })
})

describe('detectTransients', () => {
  it('finds each click once, at its onset, and nothing in a steady tone', () => {
    const { signal, clicks } = clickTrain(10)
    // The bass tone switching on at sample 0 is itself an onset; ignore it here.
    const found = Array.from(detectTransients(signal, SR, 2000)).filter((at) => at > 1000)
    expect(found).toHaveLength(clicks.length)
    found.forEach((at, i) => expect(Math.abs(at - clicks[i])).toBeLessThan(45))
    expect(detectTransients(sine(110, 3), SR, 2000).length).toBeLessThanOrEqual(1)
    expect(detectTransients(new Float32Array(SR), SR, 2000)).toHaveLength(0)
  })

  it('keeps the stronger of two hits that are closer than the minimum spacing', () => {
    const x = new Float32Array(SR)
    for (let i = 0; i < 40; i++) {
      x[10000 + i] = 0.3 * Math.exp(-i / 8) * (i % 2 ? -1 : 1)
      x[11000 + i] = 0.9 * Math.exp(-i / 8) * (i % 2 ? -1 : 1)
    }
    const found = Array.from(detectTransients(x, SR, 3000))
    expect(found).toHaveLength(1)
    expect(Math.abs(found[0] - 11000)).toBeLessThan(45)
    expect(detectTransients(x, SR, 500)).toHaveLength(2)
  })

  it('finds the kicks of a dance record', () => {
    const track = synthesizeDemoTrack({ bpm: 120, bars: 8, keyTonic: 0, mode: 'minor', seed: 1, structure: [{ kind: 'drop', bars: 8 }] })
    const found = Array.from(detectTransients(toMono(track.channels), SR, 3000))
    const beat = 0.5 * SR
    for (let b = 1; b < 32; b++) {
      const nearest = found.reduce((best, at) => (Math.abs(at - b * beat) < Math.abs(best - b * beat) ? at : best), -1e9)
      expect(Math.abs(nearest - b * beat)).toBeLessThan(0.003 * SR)
    }
  })
})
