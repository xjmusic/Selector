/**
 * The gates of #16 step 6b, at the level of one deck: DeckCore reading a source through its stretch plan against the
 * deck of v0.1.1 (DeckCoreReference) playing the stretched buffer `timeStretch` makes, through every slip effect.
 *
 * - Float32 source: exactly 0 differing samples (the null test).
 * - Int16 source: SNR >= 88 dB overall per record, the worst 1-second window reported; the lag 0 samples; no
 *   discontinuity the reference does not have.
 *
 * The offline mix through the real worklet is gated the same way by the 'deck-source' smoke check.
 */
import { describe, expect, it } from 'vitest'
import { bestLag, compareSnr, countDiscontinuities, countMismatches } from '@dsp/audioCompare'
import { buildDeckSource, cloneDeckSource, deckSourceBuffers, deckSourceBytes, isDeckSourceDetached, renderDeckSource, StretchedReader, stretchedDeckSource, type DeckSource } from '@dsp/deckSource'
import { timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import { DeckCore } from './deckCore'
import { DeckCoreReference } from './testing/deckCoreReference'

const OUT_RATE = 48000
const QUANTUM = 128

interface Deck {
  load(source: never, rate: number, beatFrames: number): void
  start(contextFrame: number, bufferFrame: number): void
  stop(contextFrame: number | null): void
  stopNow(): void
  setPitch(rate: number | null): void
  setBrake(on: boolean, sec?: number): void
  scratchStart(): void
  scratchMove(delta: number): void
  scratchEnd(): void
  setLoopRoll(beats: number | null): void
  process(left: Float32Array, right: Float32Array, frame: number): void
}

type Action = (deck: Deck) => void

/**
 * A performance on one deck: starts mid-quantum at a fractional buffer frame, then pitch push to 2x and back, a dip,
 * loop rolls of several sizes (changed while engaged), a brake, a scratch back and forth, then a stop with its fade.
 * Every release is a jump, so the fade tail (two read heads at once) runs many times.
 */
function performance(beatFrames: number): Map<number, Action[]> {
  const at = new Map<number, Action[]>()
  const q = (sec: number): number => Math.round((sec * OUT_RATE) / QUANTUM) * QUANTUM
  const add = (sec: number, action: Action): void => {
    const frame = q(sec)
    at.set(frame, [...(at.get(frame) ?? []), action])
  }
  add(0, (d) => d.start(1003, 2.5 * beatFrames + 0.375))
  add(1.0, (d) => d.setPitch(2))
  add(1.6, (d) => d.setPitch(null))
  add(2.0, (d) => d.setPitch(0.5))
  add(2.4, (d) => d.setPitch(null))
  add(2.8, (d) => d.setLoopRoll(0.25))
  add(3.4, (d) => d.setLoopRoll(1))
  add(4.2, (d) => d.setLoopRoll(0.125))
  add(4.6, (d) => d.setLoopRoll(null))
  add(5.0, (d) => d.setBrake(true, 0.5))
  add(5.8, (d) => d.setBrake(false))
  add(6.2, (d) => d.scratchStart())
  for (let k = 0; k < 20; k++) add(6.25 + k * 0.03, (d) => d.scratchMove((k % 4 < 2 ? -1 : 1) * 3000))
  add(7.0, (d) => d.scratchEnd())
  add(7.4, (d) => d.setLoopRoll(4))
  add(8.4, (d) => d.setPitch(2))
  add(8.6, (d) => d.setLoopRoll(null))
  add(9.0, (d) => d.setPitch(null))
  add(9.5, (d) => d.stop(q(10.2) + 37))
  return at
}

function play(deck: Deck, seconds: number, beatFrames: number): Float32Array[] {
  const frames = Math.round(seconds * OUT_RATE)
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  const actions = performance(beatFrames)
  for (let f = 0; f < frames; f += QUANTUM) {
    for (const action of actions.get(f) ?? []) action(deck)
    const n = Math.min(QUANTUM, frames - f)
    deck.process(left.subarray(f, f + n), right.subarray(f, f + n), f)
  }
  return [left, right]
}

function track(bufferRate: number, seconds: number, seed: number): Float32Array[] {
  const bpm = 124
  const bars = Math.max(8, Math.ceil((seconds * bpm) / 240))
  const synth = synthesizeDemoTrack({ bpm, bars, keyTonic: 9, mode: 'minor', seed, sampleRate: bufferRate })
  return synth.channels.map((c) => c.slice(0, Math.round(seconds * bufferRate)))
}

function viaReference(stretched: Float32Array[], bufferRate: number, beatFrames: number, seconds: number): Float32Array[] {
  const deck = new DeckCoreReference(OUT_RATE)
  deck.load(stretched, bufferRate, beatFrames)
  return play(deck as unknown as Deck, seconds, beatFrames)
}

function viaSource(source: DeckSource, bufferRate: number, beatFrames: number, seconds: number): Float32Array[] {
  const deck = new DeckCore(OUT_RATE)
  deck.load(source, bufferRate, beatFrames)
  return play(deck as unknown as Deck, seconds, beatFrames)
}

const CASES = [
  { name: '44.1 kHz record slowed 124 -> 120 (ratio 1.033), played at 48 kHz', bufferRate: 44100, ratio: 124 / 120, seed: 3 },
  { name: '48 kHz record pushed 124 -> 128 (ratio 0.969)', bufferRate: 48000, ratio: 124 / 128, seed: 11 },
  { name: '48 kHz record at its own tempo (ratio 1)', bufferRate: 48000, ratio: 1, seed: 5 },
]

describe('DeckCore over a deck source (#16 step 6b)', () => {
  const SECONDS = 11
  for (const c of CASES) {
    describe(c.name, () => {
      const input = track(c.bufferRate, 14, c.seed)
      const stretched = timeStretch(input, c.bufferRate, c.ratio)
      const beatFrames = (60 / (124 / c.ratio)) * c.bufferRate
      const reference = viaReference(stretched, c.bufferRate, beatFrames, SECONDS)

      it('the reference performance is not silence (the test means something)', () => {
        let energy = 0
        for (const v of reference[0]) energy += v * v
        expect(energy / reference[0].length).toBeGreaterThan(1e-3)
      })

      it('Float32 source + plan: exactly the samples of the whole stretched buffer, through every effect', () => {
        const source = buildDeckSource(input, c.bufferRate, c.ratio, 'float32')
        expect(source.plan.outLength).toBe(stretched[0].length)
        const test = viaSource(source, c.bufferRate, beatFrames, SECONDS)
        expect(countMismatches(reference, test)).toBe(0)
      })

      it('the old buffer read through an identity plan: exactly the same samples', () => {
        const test = viaSource(stretchedDeckSource(stretched), c.bufferRate, beatFrames, SECONDS)
        expect(countMismatches(reference, test)).toBe(0)
      })

      it('Int16 source + plan: >= 88 dB SNR, lag 0, no new discontinuity', () => {
        const source = buildDeckSource(input, c.bufferRate, c.ratio, 'int16')
        const test = viaSource(source, c.bufferRate, beatFrames, SECONDS)
        const snr = compareSnr(reference, test, OUT_RATE)
        console.log(`[step 6b] ${c.name}: Int16 deck ${snr.overall.toFixed(1)} dB overall, worst second ${snr.worstSecond.toFixed(1)} dB at ${snr.worstSecondAt.toFixed(0)} s`)
        expect(snr.overall).toBeGreaterThanOrEqual(88)
        expect(bestLag(reference[0], test[0], 48, OUT_RATE, 9 * OUT_RATE)).toBe(0)
        expect(countDiscontinuities(reference, test).count).toBe(0)
        // Half the memory of the stretched Float32 buffer, give or take the ratio and the plan.
        expect(deckSourceBytes(source)).toBeLessThan(0.53 * stretched.reduce((t, ch) => t + ch.byteLength, 0) * (1 / Math.min(1, c.ratio)))
      })
    })
  }

  it('the gates catch what they are for: a source off by one frame fails all three', () => {
    const input = track(48000, 8, 7)
    const stretched = timeStretch(input, 48000, 0.97)
    const beatFrames = (60 / (124 / 0.97)) * 48000
    const reference = viaReference(stretched, 48000, beatFrames, 7)
    const shifted = stretched.map((ch) => {
      const out = new Float32Array(ch.length)
      out.set(ch.subarray(0, ch.length - 1), 1)
      return out
    })
    const late = viaSource(stretchedDeckSource(shifted), 48000, beatFrames, 7)
    expect(compareSnr(reference, late, OUT_RATE).overall).toBeLessThan(40)
    expect(bestLag(reference[0], late[0], 48, OUT_RATE, 6 * OUT_RATE)).toBe(1)
    // A block of the stretched record read from the wrong place: steps the reference does not have.
    const spliced = stretched.map((ch) => {
      const out = ch.slice()
      out.copyWithin(70000, 120000, 120256)
      return out
    })
    const glitch = viaSource(stretchedDeckSource(spliced), 48000, beatFrames, 7)
    expect(countDiscontinuities(reference, glitch).count).toBeGreaterThan(0)
  })
})

describe('StretchedReader', () => {
  it('returns every frame exactly as the whole-buffer synthesis, read forwards, backwards and at random', () => {
    const input = track(44100, 6, 2)
    const source = buildDeckSource(input, 44100, 1.05, 'float32')
    const whole = renderDeckSource(source)
    const reader = new StretchedReader()
    reader.load(source)
    const n = whole[0].length
    let mismatches = 0
    for (let j = 0; j < n; j += 7) if (!Object.is(reader.sample(j), whole[0][j])) mismatches++
    for (let j = n - 1; j >= 0; j -= 13) if (!Object.is(reader.sample(j), whole[0][j])) mismatches++
    let seed = 1
    for (let k = 0; k < 20000; k++) {
      seed = (seed * 1103515245 + 12345) >>> 0
      const j = seed % n
      if (!Object.is(reader.sample(j), whole[0][j])) mismatches++
    }
    expect(mismatches).toBe(0)
    expect(reader.sample(-1)).toBe(0)
    expect(reader.sample(n)).toBe(0)
  })

  it('Int16 at ratio 1 reads back what the synthesis writes', () => {
    const input = track(48000, 3, 4)
    const source = buildDeckSource(input, 48000, 1, 'int16')
    const whole = renderDeckSource(source)
    const reader = new StretchedReader()
    reader.load(source)
    let mismatches = 0
    for (let j = 0; j < whole[0].length; j++) if (!Object.is(reader.sample(j), whole[0][j])) mismatches++
    expect(mismatches).toBe(0)
  })

  it('refuses a source of another length than its plan', () => {
    const input = track(48000, 2, 4)
    const source = buildDeckSource(input, 48000, 0.98, 'int16')
    const broken = cloneDeckSource(source)
    if (broken.format !== 'int16') throw new Error('unreachable')
    broken.pcm = broken.pcm.map((c) => c.subarray(0, c.length - 1))
    expect(() => new StretchedReader().load(broken)).toThrow(/frames/)
  })

  it('plays a mono source on both channels', () => {
    const input = track(48000, 3, 9)
    const mono = buildDeckSource([input[0]], 48000, 1.02, 'int16')
    const deck = new DeckCore(OUT_RATE)
    deck.load(mono, 48000, 22000)
    deck.start(0, 1000)
    const l = new Float32Array(QUANTUM * 200)
    const r = new Float32Array(QUANTUM * 200)
    for (let f = 0; f < l.length; f += QUANTUM) deck.process(l.subarray(f, f + QUANTUM), r.subarray(f, f + QUANTUM), f)
    expect(countMismatches([l], [r])).toBe(0)
    let energy = 0
    for (const v of l) energy += v * v
    expect(energy).toBeGreaterThan(0)
  })
})

describe('isDeckSourceDetached (DeckChannel.load refuses a source already handed to another deck)', () => {
  it('tells a source whose arrays were transferred, Int16 and Float32, and not a clone of it', () => {
    for (const format of ['int16', 'float32'] as const) {
      const source = buildDeckSource(track(48000, 2, 5), 48000, 1.03, format)
      expect(isDeckSourceDetached(source)).toBe(false)
      const copy = cloneDeckSource(source)
      // What postMessage does with the transfer list: every array of the source is left empty here.
      structuredClone(source, { transfer: deckSourceBuffers(source) })
      expect(isDeckSourceDetached(source)).toBe(true)
      expect(isDeckSourceDetached(copy)).toBe(false)
    }
  })

  it('lists each buffer once: a transfer list naming a buffer twice is refused', () => {
    const shared = new Float32Array(2000)
    const source = stretchedDeckSource([shared, shared])
    expect(deckSourceBuffers(source)).toEqual([shared.buffer])
  })
})
