/**
 * The stretcher split (#16, step 6a): `synthesizeStretch(planStretch(x))` must be the stretcher as it was, sample for
 * sample. The oracle is a verbatim copy of the pre-split `timeStretch` (testing/stretchReference.ts) — comparing the
 * new `timeStretch` with its own parts would prove nothing. "Equal" here means bit-identical Float32 words
 * (compared as Uint32), so even a -0 against a +0 counts as a mismatch.
 */
import { describe, expect, it } from 'vitest'
import { INT16_BLOCK, INT16_BLOCK_SHIFT, int16PcmBytes, int16Sources, quantizeToInt16 } from './pcm16'
import { planStretch, stretchedSample, synthesizeStretch, timeStretch, type StretchPlan, type StretchSource } from './stretch'
import { synthesizeDemoTrack } from './synth'
import { timeStretchReference } from './testing/stretchReference'
import { seededRandom } from './util'

const RATIOS = [0.9, 0.94, 124 / 126, 126 / 128, 128 / 126, 1.06, 1.1]

/** Count of Float32 samples whose bit patterns differ (lengths must match). */
function mismatches(a: Float32Array, b: Float32Array): number {
  expect(a.length).toBe(b.length)
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length)
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let count = 0
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) count++
  return count
}

function render(plan: StretchPlan, source: StretchSource): Float32Array {
  const out = new Float32Array(plan.outLength)
  synthesizeStretch(plan, source, 0, plan.outLength, out)
  return out
}

function noise(seconds: number, sampleRate: number, seed: number): Float32Array {
  const rand = seededRandom(seed)
  const x = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < x.length; i++) x[i] = rand() - 0.5
  return x
}

/** Clicks at a spacing that is no multiple of a hop, over a quiet tone: every frame phase gets pinned somewhere. */
function clicks(seconds: number, sampleRate: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < x.length; i++) x[i] = 0.03 * Math.sin((2 * Math.PI * 110 * i) / sampleRate)
  for (let at = 5000; at < x.length - 5000; at += 22050 + 37) {
    for (let i = 0; i < 40; i++) x[at + i] += 0.9 * Math.exp(-i / 8) * (i % 2 ? -1 : 1)
  }
  return x
}

/** A dance record in the shape of the reference crate (intro, breaks, drops, outro), `minutes` long. */
function record(minutes: number, bpm: number, sampleRate: number, seed: number): Float32Array[] {
  const bars = Math.round((minutes * bpm) / 4)
  return synthesizeDemoTrack({ bpm, bars, keyTonic: seed % 12, mode: seed % 2 ? 'minor' : 'major', seed, sampleRate, firstBeatSec: 0.05 }).channels
}

function expectSplitMatchesReference(channels: Float32Array[], sampleRate: number, ratio: number): StretchPlan {
  const reference = timeStretchReference(channels, sampleRate, ratio)
  const plan = planStretch(channels, sampleRate, ratio)
  expect(plan.outLength).toBe(Math.round(channels[0].length * ratio))
  const viaTimeStretch = timeStretch(channels, sampleRate, ratio)
  channels.forEach((channel, c) => {
    expect(mismatches(render(plan, channel), reference[c])).toBe(0)
    expect(mismatches(viaTimeStretch[c], reference[c])).toBe(0)
  })
  return plan
}

describe('planStretch + synthesizeStretch', () => {
  it.each(RATIOS)('reproduces the pre-split stretcher bit for bit on short synthetic material at ratio %f', (ratio) => {
    const sr = 44100
    const demo = synthesizeDemoTrack({ bpm: 126, bars: 16, keyTonic: 9, mode: 'minor', seed: 7 }).channels
    expectSplitMatchesReference(demo, sr, ratio) // stereo
    expectSplitMatchesReference([demo[0]], sr, ratio) // mono
    expectSplitMatchesReference([clicks(20, sr)], sr, ratio)
    expectSplitMatchesReference([noise(3, 48000, 11), noise(3, 48000, 12)], 48000, ratio)
  })

  it('reproduces it on edge lengths and other sample rates', () => {
    for (const sr of [22050, 44100, 48000, 96000]) {
      for (const length of [1, 2, 100, 1023, 1024, 4097, 50001]) {
        const x = noise(length / sr, sr, length)
        for (const ratio of [0.5, 0.9, 1.1, 2]) expectSplitMatchesReference([x, x], sr, ratio)
      }
    }
  })

  it('reproduces it on 10-minute records, stereo at 44.1 and 48 kHz and mono', () => {
    const a = record(10, 124, 44100, 1)
    const plan = expectSplitMatchesReference(a, 44100, 124 / 126)
    // Ten minutes of plan: 4 bytes per 1,024-sample hop.
    expect(plan.positions.byteLength).toBeLessThan(120_000)
    const b = record(10, 128, 48000, 2)
    expectSplitMatchesReference(b, 48000, 128 / 126)
    expectSplitMatchesReference([b[1]], 48000, 0.9)
  }, 180_000)

  it('covers plans whose read positions step backwards (pinned frames behind the free one before them)', () => {
    const demo = synthesizeDemoTrack({ bpm: 124, bars: 32, keyTonic: 2, mode: 'minor', seed: 4 }).channels
    let backwards = 0
    for (const ratio of RATIOS) {
      const plan = planStretch(demo, 44100, ratio)
      for (let k = 1; k < plan.positions.length; k++) if (plan.positions[k] < plan.positions[k - 1]) backwards++
    }
    // Not an assertion about the stretcher's taste, only that the bit-exact tests above saw this case.
    expect(backwards).toBeGreaterThan(0)
  })

  it('renders any range in any order: 128-frame quanta from arbitrary starts equal the whole render', () => {
    const rand = seededRandom(99)
    const demo = synthesizeDemoTrack({ bpm: 128, bars: 24, keyTonic: 5, mode: 'major', seed: 9 }).channels
    for (const ratio of [0.9, 126 / 128, 1.1]) {
      const plan = planStretch(demo, 44100, ratio)
      const whole = render(plan, demo[0])
      // Quanta of 128 from a start that is no multiple of anything, then from a fresh random start, in random order.
      const pieced = new Float32Array(plan.outLength)
      const block = new Float32Array(128)
      for (let start = -333; start < plan.outLength; start += 128) {
        synthesizeStretch(plan, demo[0], start, 128, block)
        for (let i = 0; i < 128; i++) if (start + i >= 0 && start + i < plan.outLength) pieced[start + i] = block[i]
        // Outside the output there is only silence.
        for (let i = 0; i < 128; i++) if (start + i < 0 || start + i >= plan.outLength) expect(block[i]).toBe(0)
      }
      expect(mismatches(pieced, whole)).toBe(0)
      // Random jumps (a loop roll, a scratch, a seek), written at an offset into a bigger buffer.
      const big = new Float32Array(512)
      for (let trial = 0; trial < 2000; trial++) {
        const start = Math.floor(rand() * (plan.outLength + 1000)) - 500
        const count = 1 + Math.floor(rand() * 300)
        const offset = Math.floor(rand() * (big.length - count))
        big.fill(NaN)
        synthesizeStretch(plan, demo[0], start, count, big, offset)
        for (let i = 0; i < count; i++) {
          const j = start + i
          const expected = j >= 0 && j < plan.outLength ? whole[j] : 0
          if (!Object.is(big[offset + i], expected)) throw new Error(`range [${start}, +${count}) differs at ${j}`)
        }
        // Nothing outside the requested range was touched.
        if (offset > 0) expect(big[offset - 1]).toBeNaN()
        if (offset + count < big.length) expect(big[offset + count]).toBeNaN()
      }
    }
  })

  it('gives the same sample one tap at a time (stretchedSample)', () => {
    const demo = synthesizeDemoTrack({ bpm: 122, bars: 8, keyTonic: 1, mode: 'minor', seed: 2 }).channels
    for (const ratio of [0.9, 1, 1.1]) {
      const plan = planStretch(demo, 44100, ratio)
      const whole = render(plan, demo[1])
      for (let j = -5; j < plan.outLength + 5; j++) {
        const expected = j >= 0 && j < plan.outLength ? whole[j] : 0
        if (!Object.is(stretchedSample(plan, demo[1], j), expected)) throw new Error(`ratio ${ratio}: sample ${j} differs`)
      }
    }
  })

  it('is plain data: a structured clone of the plan renders the same samples', () => {
    const demo = synthesizeDemoTrack({ bpm: 126, bars: 8, keyTonic: 0, mode: 'major', seed: 3 }).channels
    const plan = planStretch(demo, 44100, 1.05)
    const clone = structuredClone(plan)
    expect(mismatches(render(clone, demo[0]), render(plan, demo[0]))).toBe(0)
  })

  it('handles ratio 1, empty input and bad arguments', () => {
    const x = noise(1, 44100, 5)
    const identity = planStretch([x], 44100, 1)
    expect(identity.positions).toHaveLength(0)
    expect(mismatches(render(identity, x), x)).toBe(0)
    expect(stretchedSample(identity, x, 10)).toBe(x[10])
    const empty = planStretch([new Float32Array(0)], 44100, 1.1)
    expect(empty.outLength).toBe(0)
    expect(render(empty, new Float32Array(0))).toHaveLength(0)
    expect(planStretch([], 44100, 1.1).outLength).toBe(0)
    expect(() => planStretch([x], 44100, 0)).toThrow()
    expect(() => planStretch([x], 44100, Infinity)).toThrow()
    // A source that is not the window the plan was made for must not be read silently at the wrong places.
    const plan = planStretch([x], 44100, 1.1)
    expect(() => synthesizeStretch(plan, x.subarray(1), 0, 10, new Float32Array(10))).toThrow(/frames/)
    // count 0 still checks the source (and warms the window cache) without writing anything.
    const untouched = new Float32Array(4).fill(7)
    synthesizeStretch(plan, x, 0, 0, untouched)
    expect(Array.from(untouched)).toEqual([7, 7, 7, 7])
    // A range that does not fit the output, or fractional arguments, throw instead of writing silent garbage.
    expect(() => synthesizeStretch(plan, x, 0, 5, untouched)).toThrow(RangeError)
    expect(() => synthesizeStretch(plan, x, 0, 4, untouched, 1)).toThrow(RangeError)
    expect(() => synthesizeStretch(plan, x, 0, 2, untouched, -1)).toThrow(RangeError)
    expect(() => synthesizeStretch(plan, x, 0.5, 2, untouched)).toThrow(RangeError)
    expect(() => synthesizeStretch(plan, x, 0, 2.5, untouched)).toThrow(RangeError)
    expect(Array.from(untouched)).toEqual([7, 7, 7, 7])
    synthesizeStretch(plan, x, 100, 4, untouched)
    expect(untouched.every((v) => v !== 7)).toBe(true)
  })

  it('reports plan progress from 0 to exactly 1', () => {
    const demo = synthesizeDemoTrack({ bpm: 128, bars: 64, keyTonic: 0, mode: 'major', seed: 6 }).channels
    const seen: number[] = []
    planStretch(demo, 44100, 1.05, { onProgress: (f) => seen.push(f) })
    expect(seen.length).toBeGreaterThan(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
    expect(seen[seen.length - 1]).toBe(1)
  })
})

describe('Int16 source', () => {
  /** SNR (dB) of the Int16-source render against the Float32 one, overall and for the worst 1 s window. */
  function int16Snr(channels: Float32Array[], sampleRate: number, ratio: number): { overall: number; worstSecond: number } {
    const plan = planStretch(channels, sampleRate, ratio)
    const sources = int16Sources(quantizeToInt16(channels))
    let signal = 0
    let error = 0
    let worstSecond = Infinity
    channels.forEach((channel, c) => {
      const reference = render(plan, channel)
      const quantized = render(plan, sources[c])
      for (let from = 0; from < reference.length; from += sampleRate) {
        let s = 0
        let e = 0
        for (let j = from; j < Math.min(reference.length, from + sampleRate); j++) {
          s += reference[j] * reference[j]
          e += (quantized[j] - reference[j]) ** 2
        }
        signal += s
        error += e
        // Near-silent seconds (fade-in, tail) say nothing about resolution; judge seconds with music in them.
        if (s / sampleRate > 1e-4) worstSecond = Math.min(worstSecond, 10 * Math.log10(s / e))
      }
    })
    return { overall: 10 * Math.log10(signal / error), worstSecond }
  }

  it('reads back within half a step of its block, with the blocks sharing scales across channels', () => {
    const sr = 44100
    // A loud first second (a decoder overshoot past 1.0 is kept, not clipped), then a whisper: the whisper keeps its
    // own resolution instead of sitting on the loud part's noise floor.
    const l = noise(2, sr, 1).map((v, i) => (i < sr ? v * 3.4 : v * 0.002))
    const r = l.map((v) => -0.5 * v)
    const { pcm, scales } = quantizeToInt16([l, r])
    expect(scales).toHaveLength(Math.ceil(l.length / INT16_BLOCK))
    for (let i = 0; i < l.length; i++) {
      const scale = scales[i >> INT16_BLOCK_SHIFT]
      const worst = Math.max(Math.abs(pcm[0][i] * scale - l[i]), Math.abs(pcm[1][i] * scale - r[i]))
      if (worst > scale / 2 + 1e-12) throw new Error(`sample ${i} is ${worst} off, step ${scale}`)
    }
    expect(Math.max(...Array.from(pcm[0].subarray(0, INT16_BLOCK), Math.abs))).toBe(32767)
    expect(scales[scales.length - 2]).toBeLessThan(scales[0] / 1000)
    const source = int16Sources({ pcm, scales })[1]
    expect(source.pcm).toBe(pcm[1])
    expect(source.scales).toBe(scales)
    expect(int16PcmBytes(l.length, 2)).toBe(pcm[0].byteLength * 2 + scales.byteLength)
  })

  it('copes with silence, odd lengths, NaN and bad input', () => {
    const silent = quantizeToInt16([new Float32Array(10)])
    expect(Array.from(silent.pcm[0])).toEqual(new Array(10).fill(0))
    expect(silent.scales[0]).toBeGreaterThan(0)
    expect(quantizeToInt16([]).pcm).toEqual([])
    expect(quantizeToInt16([new Float32Array(0)]).scales).toHaveLength(0)
    const x = noise(1, 44100, 2)
    x[100] = NaN
    const q = quantizeToInt16([x])
    expect(q.pcm[0][100]).toBe(0)
    expect(q.scales.every((v) => Number.isFinite(v) && v > 0)).toBe(true)
    // A block whose peak is a Float32 subnormal must not get a scale of 0 (it reads back as the zeros it nearly is).
    const tiny = new Float32Array(INT16_BLOCK + 5).fill(1e-44)
    tiny[INT16_BLOCK + 2] = 0.5
    const t = quantizeToInt16([tiny])
    expect(t.scales.every((v) => v > 0)).toBe(true)
    expect(t.pcm[0][0]).toBe(0)
    expect(t.pcm[0][INT16_BLOCK + 2] * t.scales[1]).toBeCloseTo(0.5, 4)
    x[100] = Infinity
    expect(() => quantizeToInt16([x])).toThrow(/infinite/)
    expect(() => quantizeToInt16([new Float32Array(5), new Float32Array(6)])).toThrow(/length/)
  })

  it('stretches through the same plan at least 88 dB above the Float32 render', () => {
    const results: string[] = []
    const cases: [string, Float32Array[], number, number][] = [
      ['demo 44.1k', synthesizeDemoTrack({ bpm: 124, bars: 64, keyTonic: 9, mode: 'minor', seed: 7 }).channels, 44100, 124 / 126],
      ['demo 48k', synthesizeDemoTrack({ bpm: 128, bars: 64, keyTonic: 4, mode: 'major', seed: 8, sampleRate: 48000 }).channels, 48000, 128 / 126],
      ['10-minute record 48k', record(10, 125, 48000, 5), 48000, 125 / 126],
      ['noise', [noise(10, 48000, 3), noise(10, 48000, 4)], 48000, 0.9],
    ]
    for (const [name, channels, sr, ratio] of cases) {
      const snr = int16Snr(channels, sr, ratio)
      results.push(`${name} @ ${ratio.toFixed(4)}: ${snr.overall.toFixed(1)} dB overall, worst second ${snr.worstSecond.toFixed(1)} dB`)
      expect(snr.overall).toBeGreaterThanOrEqual(88)
    }
    console.info(`Int16 source vs Float32 source through the same plan:\n  ${results.join('\n  ')}`)
  }, 120_000)

  it('reads single taps from Int16 the same as the range render', () => {
    const demo = synthesizeDemoTrack({ bpm: 126, bars: 8, keyTonic: 3, mode: 'minor', seed: 1 }).channels
    const plan = planStretch(demo, 44100, 0.95)
    const [source] = int16Sources(quantizeToInt16(demo))
    const whole = render(plan, source)
    for (let j = 0; j < plan.outLength; j += 7) {
      if (!Object.is(stretchedSample(plan, source, j), whole[j])) throw new Error(`sample ${j} differs`)
    }
  })
})
