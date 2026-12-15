import { describe, expect, it } from 'vitest'
import { stretchedDeckSource } from '@dsp/deckSource'
import { DECK_FADE_SEC, DeckCore } from './deckCore'

const RATE = 48000
const BLOCK = 128
const FADE = Math.round(DECK_FADE_SEC * RATE)

function sine(length: number, hz: number, rate: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return out
}

/** Renders `frames` frames in worklet-sized blocks; `at` runs before the block that starts on the given frame. */
function render(deck: DeckCore, frames: number, at: Record<number, () => void> = {}, startFrame = 0): Float32Array {
  const out = new Float32Array(frames)
  const right = new Float32Array(BLOCK)
  for (let f = 0; f < frames; f += BLOCK) {
    at[startFrame + f]?.()
    deck.process(out.subarray(f, f + BLOCK), right.subarray(0, Math.min(BLOCK, frames - f)), startFrame + f)
  }
  return out
}

function maxStep(signal: Float32Array, from = 1, to = signal.length): number {
  let top = 0
  for (let i = Math.max(1, from); i < to; i++) top = Math.max(top, Math.abs(signal[i] - signal[i - 1]))
  return top
}

function deckWith(buffer: Float32Array, bufferRate = RATE, beatFrames = 23000): DeckCore {
  const deck = new DeckCore(RATE)
  deck.load(stretchedDeckSource([buffer, buffer]), bufferRate, beatFrames)
  return deck
}

describe('DeckCore scheduling', () => {
  it('sounds the pinned buffer frame on exactly the scheduled context frame', () => {
    const buffer = new Float32Array(4000)
    buffer[1000] = 1
    const deck = deckWith(buffer)
    // Mid-block on purpose: the start must not be quantised to render quanta.
    deck.start(5003, 1000)
    const out = render(deck, 128 * 60)
    expect(out[5003]).toBe(1)
    for (let i = 0; i < out.length; i++) if (i !== 5003) expect(out[i]).toBe(0)
  })

  it('is bit-exact at equal sample rates once the fade-in is over', () => {
    const buffer = sine(20000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(2000, 500)
    const out = render(deck, 128 * 100)
    for (let f = 2000; f < out.length; f++) expect(out[f]).toBe(buffer[500 + f - 2000])
  })

  it('fades in over the pre-roll before the start frame and is silent before that', () => {
    const buffer = new Float32Array(20000).fill(0.5)
    const deck = deckWith(buffer)
    deck.start(2000, 1000)
    const out = render(deck, 128 * 30)
    expect(out[2000 - FADE - 1]).toBe(0)
    expect(out[2000 - Math.floor(FADE / 2)]).toBeGreaterThan(0.1)
    expect(out[2000 - Math.floor(FADE / 2)]).toBeLessThan(0.4)
    expect(out[2000]).toBe(0.5)
    expect(maxStep(out)).toBeLessThan(0.5 / FADE + 1e-6)
  })

  it('joins in phase when the start is already in the past', () => {
    const buffer = sine(60000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(-10000, 300)
    const out = render(deck, 128 * 40, {}, 1280)
    expect(out[0]).toBeLessThan(0.01)
    for (let i = FADE + 1; i < out.length; i++) expect(out[i]).toBe(buffer[300 + (1280 + i) + 10000])
    expect(maxStep(out)).toBeLessThan(0.03)
  })

  it('is silent from the stop frame on, without a click', () => {
    const buffer = sine(60000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(0, 0)
    deck.stop(6000)
    const out = render(deck, 128 * 80)
    expect(out[6000 - FADE - 1]).toBe(buffer[6000 - FADE - 1])
    for (let f = 6000; f < out.length; f++) expect(out[f]).toBe(0)
    expect(maxStep(out)).toBeLessThan(0.03)
    expect(deck.getState().ended).toBe(true)
  })

  it('resamples a 44.1 kHz buffer accurately with the rate folded into the read speed', () => {
    const buffer = sine(44100, 1000, 44100)
    const deck = deckWith(buffer, 44100)
    deck.start(0, 0)
    const out = render(deck, 128 * 300)
    let worst = 0
    for (let f = FADE + 1; f < out.length; f++) worst = Math.max(worst, Math.abs(out[f] - 0.5 * Math.sin((2 * Math.PI * 1000 * f) / RATE)))
    expect(worst).toBeLessThan(1e-3)
  })

  it('keeps a fractional pin: the impulse lands between the two nearest frames', () => {
    const buffer = new Float32Array(4000)
    buffer[1000] = 1
    const deck = deckWith(buffer)
    deck.start(3000.5, 1000)
    const out = render(deck, 128 * 40)
    expect(out[3000]).toBeCloseTo(out[3001], 6)
    expect(out[3000]).toBeGreaterThan(0.5)
  })
})

describe('DeckCore effects slip back to the nominal position', () => {
  const buffer = sine(RATE * 4, 220, RATE)
  const total = 128 * 500
  const engageAt = 128 * 100
  const releaseAt = 128 * 300
  const reference = (() => {
    const deck = deckWith(buffer)
    deck.start(0, 0)
    return render(deck, total)
  })()

  const cases: { name: string; engage: (deck: DeckCore) => void; release: (deck: DeckCore) => void; limit: number }[] = [
    { name: 'pitch dip', engage: (d) => d.setPitch(0.9), release: (d) => d.setPitch(null), limit: 0.04 },
    { name: 'pitch push', engage: (d) => d.setPitch(1.5), release: (d) => d.setPitch(null), limit: 0.05 },
    { name: 'brake', engage: (d) => d.setBrake(true, 0.2), release: (d) => d.setBrake(false), limit: 0.04 },
    { name: 'loop roll 1/8', engage: (d) => d.setLoopRoll(0.125), release: (d) => d.setLoopRoll(null), limit: 0.04 },
    { name: 'loop roll 1', engage: (d) => d.setLoopRoll(1), release: (d) => d.setLoopRoll(null), limit: 0.04 },
    { name: 'scratch hold', engage: (d) => d.scratchStart(), release: (d) => d.scratchEnd(), limit: 0.04 },
  ]

  for (const c of cases) {
    it(`${c.name}: exact return, no click on engage or release`, () => {
      const deck = deckWith(buffer)
      deck.start(0, 0)
      const out = render(deck, total, { [engageAt]: () => c.engage(deck), [releaseAt]: () => c.release(deck) })
      for (let f = 0; f < engageAt; f++) expect(out[f]).toBe(reference[f])
      let differs = false
      for (let f = engageAt; f < releaseAt; f++) differs ||= Math.abs(out[f] - reference[f]) > 0.01
      expect(differs).toBe(true)
      for (let f = releaseAt + FADE + 1; f < total; f++) expect(out[f]).toBe(reference[f])
      expect(deck.getState().effect).toBe('none')
      // An unsmoothed jump in a 0.5-amplitude sine would be up to 1.0.
      expect(maxStep(out)).toBeLessThan(c.limit)
    })
  }

  it('brake slows to silence and reports a zero rate', () => {
    const deck = deckWith(buffer)
    deck.start(0, 0)
    const out = render(deck, total, { [engageAt]: () => deck.setBrake(true, 0.2) })
    expect(deck.getState().rate).toBe(0)
    for (let f = engageAt + Math.round(0.25 * RATE); f < total; f++) expect(out[f]).toBe(0)
  })

  it('loop roll repeats the beats that follow the moment it was engaged', () => {
    const ramp = new Float32Array(RATE * 4)
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
    const deck = deckWith(ramp, RATE, 24000)
    deck.start(0, 0)
    const loop = 24000 / 4
    const out = render(deck, total, { [engageAt]: () => deck.setLoopRoll(0.25) })
    for (let k = 0; k < 5; k++) {
      // Away from the cross-fade at each wrap the content is exactly the first pass again.
      for (let i = FADE + 1; i < loop; i += 97) expect(out[engageAt + k * loop + i]).toBe(ramp[engageAt + i])
    }
    expect(deck.getState().loopBeats).toBe(0.25)
  })

  it('changing the loop length while engaged keeps the loop start', () => {
    const ramp = new Float32Array(RATE * 4)
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
    const deck = deckWith(ramp, RATE, 24000)
    deck.start(0, 0)
    const out = render(deck, total, { [engageAt]: () => deck.setLoopRoll(1), [engageAt + 128 * 50]: () => deck.setLoopRoll(0.125) })
    const loop = 3000
    const from = engageAt + 128 * 50
    const firstWrap = engageAt + Math.ceil((from - engageAt) / loop) * loop
    for (let i = FADE + 1; i < loop; i += 61) expect(out[firstWrap + i]).toBe(ramp[engageAt + i])
  })

  it('scratches backwards: the read head reverses and the audio plays in reverse', () => {
    const ramp = new Float32Array(RATE * 4)
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
    const deck = deckWith(ramp)
    deck.start(0, 60000)
    const at: Record<number, () => void> = { [engageAt]: () => deck.scratchStart(), [releaseAt]: () => deck.scratchEnd() }
    // The hand drags the record backwards at normal speed.
    for (let f = engageAt + BLOCK; f < releaseAt; f += BLOCK) at[f] = () => deck.scratchMove(-BLOCK)
    const states: number[] = []
    at[releaseAt - BLOCK] = () => {
      deck.scratchMove(-BLOCK)
      states.push(deck.getState().rate, deck.getState().positionFrame)
    }
    const out = render(deck, total, at)
    expect(states[0]).toBeLessThan(-0.9)
    expect(states[0]).toBeGreaterThan(-1.1)
    expect(states[1]).toBeLessThan(engageAt + 60000)
    // Steady reverse motion over a rising ramp is a falling signal.
    for (let f = releaseAt - 4000; f < releaseAt - 1; f++) expect(out[f + 1]).toBeLessThan(out[f])
    const untouched = (() => {
      const d = deckWith(ramp)
      d.start(0, 60000)
      return render(d, total)
    })()
    for (let f = releaseAt + FADE + 1; f < total; f++) expect(out[f]).toBe(untouched[f])
  })

  it('scratching forwards and back stays click-free', () => {
    const deck = deckWith(buffer)
    deck.start(0, 0)
    const at: Record<number, () => void> = { [engageAt]: () => deck.scratchStart(), [releaseAt]: () => deck.scratchEnd() }
    let k = 0
    for (let f = engageAt + BLOCK; f < releaseAt; f += BLOCK, k++) {
      const direction = Math.floor(k / 20) % 2 === 0 ? 1 : -1
      at[f] = () => deck.scratchMove(direction * BLOCK * 1.5)
    }
    const out = render(deck, total, at)
    expect(maxStep(out)).toBeLessThan(0.06)
    for (let f = releaseAt + FADE + 1; f < total; f++) expect(out[f]).toBe(reference[f])
  })

  it('an effect engaged before the start does not disturb the schedule', () => {
    const deck = deckWith(buffer)
    deck.setPitch(0.8)
    deck.setPitch(null)
    deck.start(1000, 0)
    const out = render(deck, 128 * 40)
    for (let f = 1000; f < out.length; f++) expect(out[f]).toBe(buffer[f - 1000])
  })
})

describe('DeckCore.seek (Prepare audition moving while it plays)', () => {
  it('plays the old place until one fade before the new start, cross-fades, and lands on the new frame exactly', () => {
    const buffer = sine(200000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(0, 1000)
    const seekAt = BLOCK * 40
    // As the audition does: the new place starts a little ahead, so the message reaches the worklet in time.
    const to = seekAt + BLOCK * 10
    const out = render(deck, BLOCK * 100, { [seekAt]: () => deck.seek(to, 90000) })
    // The old place goes on untouched until the cross-fade (no silence while the new start is ahead).
    for (let f = FADE; f < to - FADE; f++) expect(out[f]).toBe(buffer[1000 + f])
    // A hard jump from one phase of the sine to another would step by up to 1; the cross-fade keeps it to the sine's own.
    expect(maxStep(out, to - FADE - 1, to + 1)).toBeLessThan(0.03)
    for (let f = to; f < out.length; f++) expect(out[f]).toBeCloseTo(buffer[90000 + f - to], 6)
    expect(deck.getState().nominalFrame).toBe(90000 + out.length - to)
  })

  it('never leaves a steady tone more than a few ms below -60 dBFS, whatever the phase or the lead', () => {
    // 1 kHz at -6 dBFS: a 1 ms window holds one whole period, so its RMS is the level, not where the sine crosses zero.
    const hz = 1000
    const buffer = sine(400000, hz, RATE)
    const window = RATE / hz
    const floor = 10 ** (-60 / 20)
    const offsets = [0, 7, 12, 24, 37]
    const leads = [0, 1, 37, BLOCK * 3 + 5, Math.round(0.03 * RATE)]
    for (const phase of offsets) {
      for (const lead of leads) {
        const deck = deckWith(buffer)
        deck.start(0, 500)
        const seekAt = BLOCK * 30
        const to = seekAt + lead
        const frames = BLOCK * 80
        // Mid-period targets on purpose: half a period away is the worst case for a cross-fade (the two cancel).
        const out = render(deck, frames, { [seekAt]: () => deck.seek(to, 200000 + phase) })
        let quiet = 0
        for (let f = FADE + window; f <= frames; f++) {
          let sum = 0
          for (let k = f - window; k < f; k++) sum += out[k] * out[k]
          if (Math.sqrt(sum / window) < floor) quiet++
        }
        // Before #16 step 6c a seek 30 ms ahead left ~20 ms of silence; a linear cross-fade of two opposite phases
        // dips through zero for well under a millisecond.
        expect(quiet / RATE, `phase ${phase}, lead ${lead}`).toBeLessThan(0.002)
      }
    }
  })

  it('lets a later seek replace one still waiting, fading from the place that is still playing', () => {
    const buffer = sine(200000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(0, 1000)
    const out = render(deck, BLOCK * 100, {
      [BLOCK * 40]: () => deck.seek(BLOCK * 50, 90000),
      [BLOCK * 42]: () => deck.seek(BLOCK * 52, 120000),
    })
    for (let f = FADE; f < BLOCK * 52 - FADE; f++) expect(out[f]).toBe(buffer[1000 + f])
    for (let f = BLOCK * 52; f < out.length; f++) expect(out[f]).toBeCloseTo(buffer[120000 + f - BLOCK * 52], 6)
  })

  it('does not bring back a deck that was stopped while its seek waited', () => {
    const buffer = sine(200000, 220, RATE)
    const deck = deckWith(buffer)
    deck.start(0, 1000)
    const out = render(deck, BLOCK * 100, {
      [BLOCK * 40]: () => deck.seek(BLOCK * 50, 90000),
      [BLOCK * 42]: () => deck.stopNow(),
    })
    for (let f = BLOCK * 42 + FADE; f < out.length; f++) expect(out[f]).toBe(0)
  })

  it('forgets a waiting seek when another record is loaded (the seek belonged to the old one)', () => {
    const buffer = sine(200000, 220, RATE)
    const other = sine(200000, 330, RATE)
    const deck = deckWith(buffer)
    deck.start(0, 1000)
    const out = render(deck, BLOCK * 100, {
      [BLOCK * 40]: () => deck.seek(BLOCK * 50, 90000),
      [BLOCK * 42]: () => deck.load(stretchedDeckSource([other, other]), RATE, 23000),
    })
    // The new record plays from the pin that was in force; nothing jumps to the old record's seek target.
    for (let f = BLOCK * 42; f < out.length; f++) expect(out[f]).toBe(other[1000 + f])
  })

  it('is `start` on a deck that is not sounding', () => {
    const buffer = sine(60000, 220, RATE)
    const seeking = deckWith(buffer)
    const starting = deckWith(buffer)
    seeking.seek(3000, 500)
    starting.start(3000, 500)
    const a = render(seeking, BLOCK * 60)
    const b = render(starting, BLOCK * 60)
    expect(Array.from(a)).toEqual(Array.from(b))
  })
})
