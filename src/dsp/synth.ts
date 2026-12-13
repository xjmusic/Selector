/**
 * Deterministic synthetic house/techno records.
 *
 * Used by the unit tests (ground truth for tempo, key and structure is known
 * exactly), by the app's "Add demo records" button and by the smoke test.
 * Everything is rendered from a seeded PRNG, so the same options always give
 * the same samples.
 */
import type { BeatGrid, MarkerKind } from '@shared/types'
import { highpassCoeffs, lowpassCoeffs, processCascade } from './filters'
import { peak, seededRandom } from './util'

export type SynthSectionKind = 'intro' | 'break' | 'drop' | 'outro'

export interface SynthSection {
  kind: SynthSectionKind
  bars: number
  /** Marks this drop as the Prime Drop. Default: the last drop with a break on both sides. */
  prime?: boolean
}

export interface SynthOptions {
  bpm: number
  /** Total length in 4/4 bars. Ignored when `structure` is given. */
  bars: number
  /** Pitch class of the tonic, 0 = C .. 11 = B. */
  keyTonic: number
  mode: 'major' | 'minor'
  seed: number
  sampleRate?: number
  /** Default: intro, break, drop, break, drop, outro in a 2:2:4:2:4:2 split of `bars`. */
  structure?: SynthSection[]
  /** Silence before beat 0, seconds. Default 0. */
  firstBeatSec?: number
}

export interface SynthMarker {
  /** Record beat index. */
  beat: number
  kind: MarkerKind
}

export interface SynthTrack {
  channels: Float32Array[]
  sampleRate: number
  grid: BeatGrid
  /** Breaks and drops in beat order. The outro is labelled a break (it is the segue out). */
  markers: SynthMarker[]
  /** Beat of the Prime Drop, or -1 if the structure contains no drop. */
  primeDropBeat: number
  sections: { kind: SynthSectionKind; startBeat: number; endBeat: number }[]
}

const BEATS_PER_BAR = 4
const STEPS_PER_BAR = 16
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10]
// Progressions (scale degrees, one chord per bar) that keep returning to the tonic,
// so the key of the track is unambiguous.
const MINOR_PROGRESSIONS = [
  [0, 0, 5, 6],
  [0, 3, 0, 4],
  [0, 5, 0, 6],
]
const MAJOR_PROGRESSIONS = [
  [0, 3, 0, 4],
  [0, 0, 3, 4],
  [0, 4, 3, 0],
]
const STAB_PATTERNS = [
  [0, 3, 6, 10],
  [2, 6, 10, 14],
  [0, 4, 7, 10, 14],
]

const TABLE_SIZE = 4096
let brightTable: Float32Array | null = null

/** One cycle of a soft saw (5 harmonics): bright enough for stabs, no aliasing at these pitches. */
function getBrightTable(): Float32Array {
  if (brightTable) return brightTable
  const t = new Float32Array(TABLE_SIZE + 1)
  for (let i = 0; i <= TABLE_SIZE; i++) {
    const p = (2 * Math.PI * i) / TABLE_SIZE
    let v = 0
    for (let h = 1; h <= 5; h++) v += Math.sin(h * p) / h
    t[i] = v * 0.6
  }
  brightTable = t
  return t
}

const midiToHz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12)

function defaultStructure(bars: number): SynthSection[] {
  if (!Number.isFinite(bars) || bars < 6) throw new Error('synthesizeDemoTrack: need at least 6 bars')
  const total = Math.round(bars)
  const unit = total / 16
  const sizes = [2, 2, 4, 2, 4, 2].map((w) => Math.max(1, Math.round(w * unit)))
  // Absorb rounding in the two drops so the total is exact.
  let diff = total - sizes.reduce((a, b) => a + b, 0)
  for (let i = 0; diff !== 0; i++) {
    const idx = i % 2 === 0 ? 4 : 2
    const stepDir = diff > 0 ? 1 : -1
    if (sizes[idx] + stepDir >= 1) {
      sizes[idx] += stepDir
      diff -= stepDir
    }
  }
  const kinds: SynthSectionKind[] = ['intro', 'break', 'drop', 'break', 'drop', 'outro']
  return kinds.map((kind, i) => ({ kind, bars: sizes[i] }))
}

function choosePrime(structure: SynthSection[], startBeats: number[]): number {
  const flagged = structure.findIndex((s) => s.kind === 'drop' && s.prime)
  if (flagged >= 0) return startBeats[flagged]
  const isBreak = (s: SynthSection | undefined): boolean => !!s && (s.kind === 'break' || s.kind === 'outro')
  let fallback = -1
  for (let i = structure.length - 1; i >= 0; i--) {
    if (structure[i].kind !== 'drop') continue
    if (fallback < 0) fallback = startBeats[i]
    const before = structure.slice(0, i).some((s) => isBreak(s))
    const after = structure.slice(i + 1).some((s) => isBreak(s))
    if (before && after) return startBeats[i]
  }
  return fallback
}

export function synthesizeDemoTrack(options: SynthOptions): SynthTrack {
  const { bpm, keyTonic, mode, seed } = options
  const sampleRate = options.sampleRate ?? 44100
  const firstBeatSec = Math.max(0, options.firstBeatSec ?? 0)
  const structure = options.structure && options.structure.length > 0 ? options.structure : defaultStructure(options.bars)
  if (!(bpm > 0)) throw new Error('synthesizeDemoTrack: bpm must be positive')

  const rand = seededRandom(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length) % items.length]
  const tonic = ((Math.round(keyTonic) % 12) + 12) % 12
  const scale = mode === 'major' ? MAJOR_SCALE : MINOR_SCALE
  const progression = pick(mode === 'major' ? MAJOR_PROGRESSIONS : MINOR_PROGRESSIONS)
  const stabPattern = pick(STAB_PATTERNS)

  const totalBars = structure.reduce((a, s) => a + s.bars, 0)
  const beatSamples = (60 / bpm) * sampleRate
  const stepSamples = beatSamples / 4
  const offset = firstBeatSec * sampleRate
  const total = Math.round(offset + totalBars * BEATS_PER_BAR * beatSamples)
  const left = new Float32Array(total)
  const right = new Float32Array(total)

  const stepPos = (bar: number, step: number): number => Math.round(offset + (bar * STEPS_PER_BAR + step) * stepSamples)
  const mix = (l: Float32Array, r: Float32Array, pos: number, gain: number): void => {
    const n = Math.min(l.length, total - pos)
    for (let i = 0; i < n; i++) {
      left[pos + i] += l[i] * gain
      right[pos + i] += r[i] * gain
    }
  }
  const sec = (s: number): number => Math.round(s * sampleRate)

  // --- drum voices -------------------------------------------------------
  const kick = new Float32Array(sec(0.32))
  for (let i = 0; i < kick.length; i++) {
    const t = i / sampleRate
    const phase = 2 * Math.PI * (50 * t + 130 * 0.03 * (1 - Math.exp(-t / 0.03)))
    const fade = Math.min(1, (kick.length - i) / sec(0.02))
    const click = (rand() * 2 - 1) * 0.25 * Math.exp(-t / 0.0015)
    kick[i] = (Math.sin(phase) * Math.exp(-t / 0.16) + click) * fade * 0.8
  }

  const noiseBurst = (lengthSec: number, decaySec: number): Float32Array => {
    const n = sec(lengthSec)
    const out = new Float32Array(n)
    let p1 = 0
    let p2 = 0
    for (let i = 0; i < n; i++) {
      // Two first differences tilt white noise towards the top octave: a hat.
      const w = rand() * 2 - 1
      const d1 = w - p1
      p1 = w
      const d2 = d1 - p2
      p2 = d1
      out[i] = d2 * 0.35 * Math.exp(-i / sampleRate / decaySec)
    }
    return out
  }
  const closedHats = [0, 1, 2, 3].map(() => noiseBurst(0.06, 0.012))
  const openHats = [0, 1].map(() => noiseBurst(0.25, 0.07))

  const clap = new Float32Array(sec(0.2))
  for (let i = 0; i < clap.length; i++) {
    const t = i / sampleRate
    // Three quick bursts then a tail is what makes noise read as a clap.
    const burst = t < 0.03 ? Math.exp(-((t % 0.01) / 0.004)) : Math.exp(-(t - 0.03) / 0.05)
    clap[i] = (rand() * 2 - 1) * burst
  }
  processCascade(clap, [highpassCoeffs(900, sampleRate), lowpassCoeffs(3500, sampleRate)], clap)

  const riser = (lengthSamples: number): Float32Array => {
    const out = new Float32Array(lengthSamples)
    let prev = 0
    for (let i = 0; i < lengthSamples; i++) {
      const w = rand() * 2 - 1
      const x = i / lengthSamples
      out[i] = (w - prev) * 0.12 * x * x
      prev = w
    }
    return out
  }

  // --- pitched voices (cached per pitch / chord) -------------------------
  const table = getBrightTable()
  const renderTone = (
    out: Float32Array,
    hz: number,
    gain: number,
    brightness: number,
    env: (i: number, n: number) => number,
  ): void => {
    const n = out.length
    const inc = (hz * TABLE_SIZE) / sampleRate
    const sineInc = (2 * Math.PI * hz) / sampleRate
    let phase = 0
    for (let i = 0; i < n; i++) {
      const idx = phase | 0
      const frac = phase - idx
      const bright = table[idx] + (table[idx + 1] - table[idx]) * frac
      out[i] += (Math.sin(sineInc * i) * (1 - brightness) + bright * brightness) * gain * env(i, n)
      phase += inc
      if (phase >= TABLE_SIZE) phase -= TABLE_SIZE
    }
  }

  const bassLength = Math.round(stepSamples * 1.7)
  const bassCache = new Map<number, Float32Array>()
  const bassNote = (midi: number): Float32Array => {
    let b = bassCache.get(midi)
    if (!b) {
      b = new Float32Array(bassLength)
      const attack = sec(0.004)
      const release = sec(0.02)
      renderTone(b, midiToHz(midi), 0.36, 0.45, (i, n) => Math.min(1, i / attack, (n - i) / release))
      bassCache.set(midi, b)
    }
    return b
  }

  const degreeToSemis = (degree: number): number => scale[((degree % 7) + 7) % 7] + 12 * Math.floor(degree / 7)
  const chordBase = 60 + tonic - (tonic > 5 ? 12 : 0)
  const chordMidis = (degree: number): number[] => [0, 2, 4, 7].map((d) => chordBase + degreeToSemis(degree + d))
  const bassRoot = 36 + tonic
  const bassMidi = (degree: number): number => {
    const semis = degreeToSemis(degree)
    return bassRoot + (semis > 7 ? semis - 12 : semis)
  }

  const DETUNE = Math.pow(2, 4 / 1200)
  const chordVoice = (
    cache: Map<number, [Float32Array, Float32Array]>,
    degree: number,
    length: number,
    gain: number,
    brightness: number,
    env: (i: number, n: number) => number,
  ): [Float32Array, Float32Array] => {
    let v = cache.get(degree)
    if (!v) {
      const l = new Float32Array(length)
      const r = new Float32Array(length)
      for (const midi of chordMidis(degree)) {
        // A few cents apart left and right gives width without smearing the pitch.
        renderTone(l, midiToHz(midi) / DETUNE, gain, brightness, env)
        renderTone(r, midiToHz(midi) * DETUNE, gain, brightness, env)
      }
      v = [l, r]
      cache.set(degree, v)
    }
    return v
  }
  const stabCache = new Map<number, [Float32Array, Float32Array]>()
  const stabAttack = sec(0.003)
  const stabDecay = sec(0.06)
  const stab = (degree: number): [Float32Array, Float32Array] =>
    chordVoice(stabCache, degree, sec(0.22), 0.09, 0.8, (i, n) =>
      Math.min(1, i / stabAttack) * Math.exp(-i / stabDecay) * Math.min(1, (n - i) / stabAttack),
    )
  const padCache = new Map<number, [Float32Array, Float32Array]>()
  const padLength = Math.round(STEPS_PER_BAR * stepSamples)
  const padEdge = sec(0.08)
  const pad = (degree: number): [Float32Array, Float32Array] =>
    chordVoice(padCache, degree, padLength, 0.075, 0.5, (i, n) => Math.min(1, i / padEdge, (n - i) / padEdge))

  // --- arrangement -------------------------------------------------------
  const markers: SynthMarker[] = []
  const sections: SynthTrack['sections'] = []
  const startBeats: number[] = []
  let bar = 0
  for (const section of structure) {
    const startBeat = bar * BEATS_PER_BAR
    startBeats.push(startBeat)
    sections.push({ kind: section.kind, startBeat, endBeat: (bar + section.bars) * BEATS_PER_BAR })
    if (section.kind !== 'intro') markers.push({ beat: startBeat, kind: section.kind === 'drop' ? 'drop' : 'break' })

    for (let b = 0; b < section.bars; b++, bar++) {
      const degree = progression[b % progression.length]
      const hasKick = section.kind !== 'break'
      const hasBass = section.kind === 'drop'
      const hasClap = section.kind === 'drop' || section.kind === 'outro' || (section.kind === 'intro' && b >= section.bars / 2)

      for (let step = 0; step < STEPS_PER_BAR; step++) {
        const pos = stepPos(bar, step)
        const inBeat = step % 4
        if (hasKick && inBeat === 0) mix(kick, kick, pos, 1)
        if (hasClap && (step === 4 || step === 12)) mix(clap, clap, pos, 0.3)
        if (section.kind === 'break') {
          // Breaks keep a faint eighth-note pulse so the grid is still audible.
          if (step % 2 === 0) {
            const h = pick(closedHats)
            mix(h, h, pos, 0.25)
          }
        } else {
          const h = pick(closedHats)
          const velocity = inBeat === 0 ? 0.5 : inBeat === 2 ? 0.7 : 0.3
          mix(h, h, pos, velocity * 0.9)
          if (inBeat === 2) {
            const o = pick(openHats)
            // Slightly off-centre, as on most records.
            const n = Math.min(o.length, total - pos)
            for (let i = 0; i < n; i++) {
              left[pos + i] += o[i] * 0.45
              right[pos + i] += o[i] * 0.6
            }
          }
        }
        if (hasBass && inBeat === 2) {
          // Off-beat bass: mostly the chord root, sometimes its fifth for movement.
          const note = rand() < 0.8 ? bassMidi(degree) : bassMidi(degree) + 7
          const bn = bassNote(note)
          mix(bn, bn, pos, 1)
        }
        if (section.kind === 'drop' && stabPattern.includes(step)) {
          const [l, r] = stab(degree)
          mix(l, r, pos, 1)
        }
      }
      if (section.kind === 'break') {
        const [l, r] = pad(degree)
        mix(l, r, stepPos(bar, 0), 1)
        if (b === section.bars - 1) {
          const rise = riser(padLength)
          mix(rise, rise, stepPos(bar, 0), 1)
        }
      }
    }
  }

  // Normalise to -1 dBFS; linear gain keeps the harmonic content exactly as synthesised.
  const pk = Math.max(peak(left), peak(right))
  if (pk > 0) {
    const g = 0.891 / pk
    for (let i = 0; i < total; i++) {
      left[i] *= g
      right[i] *= g
    }
  }

  return {
    channels: [left, right],
    sampleRate,
    grid: { bpm, firstBeatSec },
    markers,
    primeDropBeat: choosePrime(structure, startBeats),
    sections,
  }
}
