/**
 * A layered arrangement synth for tests: each section says which instruments
 * play, so structures the demo synth cannot make can be rendered with exact
 * ground truth — breaks that keep their bass line, long drum-only intros,
 * half-time passages, fills, kick rolls, a drop with no break after it, and
 * meters other than 4/4.
 *
 * It exists to stress the structure suggestions (`@core/suggest`) against the
 * shapes real records have. Not used by production code.
 */
import type { BeatGrid, MarkerKind } from '@shared/types'
import { peak, seededRandom } from '../util'

export interface ArrangedSection {
  bars: number
  /**
   * What a DJ would label the first beat of this section. `none` is a change
   * in the audio that is not a section start worth a label (the intro, or a
   * drop that merely gains a layer): a marker there is not counted as wrong,
   * and a missing one is not counted as missed.
   */
  label: MarkerKind | 'none'
  /** `four`: every beat. `half`: beat 1 of the bar only, snare on beat 3. `broken`: beats 1 and 2½. */
  kick?: 'four' | 'half' | 'broken' | 'none'
  /** `offbeat`: a note between kicks. `rolling`: sixteenths. `sub`: one sustained note per bar. */
  bass?: 'offbeat' | 'rolling' | 'sub' | 'none'
  hats?: 'full' | 'thin' | 'none'
  clap?: boolean
  mid?: 'stabs' | 'pad' | 'both' | 'none'
  /** A bright lead line on top (the "second drop adds a layer" case). */
  lead?: boolean
  /** The last bar: `snare` = a sixteenth-note snare roll with the kick taken out; `kickroll` = the kick doubles each beat over the last 4 bars. */
  fill?: 'snare' | 'kickroll' | 'none'
  /** Noise sweep over the last 2 bars. */
  riser?: boolean
  /** Overall level of the section, default 1. */
  level?: number
}

export interface ArrangementOptions {
  bpm: number
  beatsPerBar?: number
  seed: number
  sampleRate?: number
  /** Silence before beat 0, seconds. */
  firstBeatSec?: number
  sections: ArrangedSection[]
}

export interface Arrangement {
  channels: Float32Array[]
  sampleRate: number
  grid: BeatGrid
  beatsPerBar: number
  /** The labels a DJ would set, in beat order. */
  truth: { beat: number; kind: MarkerKind }[]
  /** Beats where the audio changes without it being a label (see `ArrangedSection.label`). */
  optional: number[]
  sections: { startBeat: number; endBeat: number; label: MarkerKind | 'none' }[]
}

const STEPS = 4

export function arrange(options: ArrangementOptions): Arrangement {
  const sampleRate = options.sampleRate ?? 44100
  const beatsPerBar = options.beatsPerBar ?? 4
  const firstBeatSec = Math.max(0, options.firstBeatSec ?? 0)
  const rand = seededRandom(options.seed)
  const beatSamples = (60 / options.bpm) * sampleRate
  const stepSamples = beatSamples / STEPS
  const totalBars = options.sections.reduce((sum, s) => sum + s.bars, 0)
  const offset = firstBeatSec * sampleRate
  const total = Math.round(offset + totalBars * beatsPerBar * beatSamples)
  const out = new Float32Array(total)
  const sec = (s: number): number => Math.round(s * sampleRate)
  const at = (beat: number, step = 0): number => Math.round(offset + (beat * STEPS + step) * stepSamples)
  const mix = (voice: Float32Array, pos: number, gain: number): void => {
    const n = Math.min(voice.length, total - pos)
    for (let i = 0; i < n; i++) out[pos + i] += voice[i] * gain
  }

  // --- voices ---------------------------------------------------------------
  const kick = new Float32Array(sec(0.3))
  for (let i = 0; i < kick.length; i++) {
    const t = i / sampleRate
    const phase = 2 * Math.PI * (48 * t + 120 * 0.03 * (1 - Math.exp(-t / 0.03)))
    kick[i] = (Math.sin(phase) * Math.exp(-t / 0.14) + (rand() * 2 - 1) * 0.2 * Math.exp(-t / 0.002)) * Math.min(1, (kick.length - i) / sec(0.02)) * 0.8
  }
  const noise = (lengthSec: number, decaySec: number, order: 1 | 2): Float32Array => {
    const n = sec(lengthSec)
    const voice = new Float32Array(n)
    let p1 = 0
    let p2 = 0
    for (let i = 0; i < n; i++) {
      const w = rand() * 2 - 1
      const d1 = w - p1
      p1 = w
      const d2 = d1 - p2
      p2 = d1
      voice[i] = (order === 2 ? d2 * 0.35 : d1 * 0.5) * Math.exp(-i / sampleRate / decaySec)
    }
    return voice
  }
  const hat = noise(0.05, 0.012, 2)
  const openHat = noise(0.22, 0.07, 2)
  // A snare: a 190 Hz body under a noise burst, so it reaches into the low-mid like a real one.
  const snare = noise(0.18, 0.05, 1)
  for (let i = 0; i < snare.length; i++) snare[i] = snare[i] * 0.6 + Math.sin((2 * Math.PI * 190 * i) / sampleRate) * 0.5 * Math.exp(-i / sampleRate / 0.04)
  const tone = (hz: number, lengthSamples: number, harmonics: number, attackSec: number, decaySec: number | null): Float32Array => {
    const voice = new Float32Array(lengthSamples)
    const attack = Math.max(1, sec(attackSec))
    const release = sec(0.02)
    for (let i = 0; i < lengthSamples; i++) {
      const p = (2 * Math.PI * hz * i) / sampleRate
      let v = 0
      for (let h = 1; h <= harmonics; h++) v += Math.sin(h * p) / h
      const env = Math.min(1, i / attack, (lengthSamples - i) / release) * (decaySec === null ? 1 : Math.exp(-i / sampleRate / decaySec))
      voice[i] = v * env
    }
    return voice
  }
  const cache = new Map<string, Float32Array>()
  const cached = (key: string, make: () => Float32Array): Float32Array => {
    let voice = cache.get(key)
    if (!voice) cache.set(key, (voice = make()))
    return voice
  }
  // A minor: roots a DJ record would sit on, one chord per bar.
  const roots = [55, 55, 43.65, 49]
  const chord = (root: number): number[] => [root * 4, root * 4 * 1.189, root * 4 * 1.498]
  const barSamples = Math.round(beatsPerBar * beatSamples)

  // --- arrangement ----------------------------------------------------------
  const truth: Arrangement['truth'] = []
  const optional: number[] = []
  const sections: Arrangement['sections'] = []
  let bar = 0
  options.sections.forEach((section, index) => {
    const startBeat = bar * beatsPerBar
    sections.push({ startBeat, endBeat: startBeat + section.bars * beatsPerBar, label: section.label })
    if (section.label !== 'none') truth.push({ beat: startBeat, kind: section.label })
    else if (index > 0) optional.push(startBeat)
    const level = section.level ?? 1
    const kickKind = section.kick ?? 'none'
    const bassKind = section.bass ?? 'none'
    const hats = section.hats ?? 'none'
    const mid = section.mid ?? 'none'
    for (let b = 0; b < section.bars; b++, bar++) {
      const root = roots[b % roots.length]
      const barBeat = bar * beatsPerBar
      const barsLeft = section.bars - b
      const snareFill = section.fill === 'snare' && barsLeft === 1
      const kickRoll = section.fill === 'kickroll' && barsLeft <= 4
      for (let beat = 0; beat < beatsPerBar; beat++) {
        const here = barBeat + beat
        // Kick
        if (kickRoll) {
          // 1, 2, 4, then 8 hits a beat towards the drop: the classic build.
          const perBeat = barsLeft > 2 ? 1 : barsLeft === 2 ? 2 : 4
          for (let k = 0; k < perBeat; k++) mix(kick, at(here, (k * STEPS) / perBeat), 0.7 * level)
        } else if (!snareFill) {
          if (kickKind === 'four') mix(kick, at(here), level)
          else if (kickKind === 'half' && beat === 0) mix(kick, at(here), level)
          else if (kickKind === 'broken' && (beat === 0 || beat === 1)) mix(kick, at(here, beat === 1 ? 2 : 0), level)
        }
        if (kickKind === 'half' && beat === Math.floor(beatsPerBar / 2)) mix(snare, at(here), 0.7 * level)
        if (snareFill) for (let step = 0; step < STEPS; step++) mix(snare, at(here, step), (0.3 + (0.4 * (beat * STEPS + step)) / (beatsPerBar * STEPS)) * level)
        // Hats
        if (hats === 'full') {
          for (let step = 0; step < STEPS; step++) mix(hat, at(here, step), (step === 2 ? 0.7 : 0.3) * level)
          mix(openHat, at(here, 2), 0.45 * level)
        } else if (hats === 'thin') {
          mix(hat, at(here, 2), 0.25 * level)
        }
        if (section.clap && beat % 2 === 1 && !snareFill) mix(snare, at(here), 0.35 * level)
        // Bass
        if (bassKind === 'offbeat') {
          mix(cached(`bass${root}`, () => tone(root, Math.round(stepSamples * 1.7), 4, 0.004, null)), at(here, 2), 0.34 * level)
        } else if (bassKind === 'rolling') {
          for (let step = 1; step < STEPS; step++) mix(cached(`roll${root}`, () => tone(root, Math.round(stepSamples * 0.9), 4, 0.004, null)), at(here, step), 0.3 * level)
        }
        // Mid
        if ((mid === 'stabs' || mid === 'both') && (beat + b) % 2 === 0) {
          for (const hz of chord(root)) mix(cached(`stab${hz}`, () => tone(hz, sec(0.2), 5, 0.003, 0.06)), at(here, 2), 0.07 * level)
        }
        if (section.lead && beat % 2 === 0) {
          mix(cached(`lead${root}${beat}`, () => tone(root * 8 * (beat === 0 ? 1 : 1.189), Math.round(beatSamples * 1.5), 6, 0.01, 0.25)), at(here, 1), 0.09 * level)
        }
      }
      if (bassKind === 'sub') mix(cached(`sub${root}`, () => tone(root, barSamples, 1, 0.02, null)), at(barBeat), 0.3 * level)
      if (mid === 'pad' || mid === 'both') {
        for (const hz of chord(root)) mix(cached(`pad${hz}`, () => tone(hz, barSamples, 3, 0.08, null)), at(barBeat), 0.05 * level)
      }
      if (section.riser && barsLeft <= 2) {
        const length = barSamples
        const from = (2 - barsLeft) / 2
        let previous = 0
        const pos = at(barBeat)
        for (let i = 0; i < length && pos + i < total; i++) {
          const w = rand() * 2 - 1
          const x = from + i / length / 2
          out[pos + i] += (w - previous) * 0.14 * x * x * level
          previous = w
        }
      }
    }
  })

  const pk = peak(out)
  if (pk > 0) {
    const gain = 0.891 / pk
    for (let i = 0; i < total; i++) out[i] *= gain
  }
  return { channels: [out], sampleRate, grid: { bpm: options.bpm, firstBeatSec }, beatsPerBar, truth, optional, sections }
}

const DROP: Omit<ArrangedSection, 'bars' | 'label'> = { kick: 'four', bass: 'offbeat', hats: 'full', clap: true, mid: 'stabs' }
const BREAK: Omit<ArrangedSection, 'bars' | 'label'> = { kick: 'none', bass: 'none', hats: 'thin', mid: 'pad' }
const DRUMS: Omit<ArrangedSection, 'bars' | 'label'> = { kick: 'four', hats: 'full' }

export interface RealisticCase {
  name: string
  /** What about real records this structure imitates. */
  mimics: string
  options: ArrangementOptions
  /** Start beat of the drop a DJ would most plausibly call the Prime Drop. */
  primeBeat: number
}

function caseOf(name: string, mimics: string, options: ArrangementOptions, primeSection: number): RealisticCase {
  const beatsPerBar = options.beatsPerBar ?? 4
  let bars = 0
  for (let i = 0; i < primeSection; i++) bars += options.sections[i].bars
  return { name, mimics, options, primeBeat: bars * beatsPerBar }
}

/**
 * Structures the demo synth cannot make. Every one keeps the Break → Drop →
 * Break shape somewhere (a record without it cannot be played by XJ Selector
 * at all), but hides it the way real records do.
 */
export const REALISTIC_CASES: RealisticCase[] = [
  caseOf(
    'bass-in-breaks',
    'breaks that keep the bass line and a thin hat; only the kick and the stabs leave',
    {
      bpm: 124,
      seed: 21,
      sections: [
        { bars: 16, label: 'none', ...DRUMS },
        { bars: 8, label: 'break', kick: 'none', bass: 'offbeat', hats: 'thin', mid: 'pad' },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 16, label: 'break', kick: 'none', bass: 'offbeat', hats: 'thin', mid: 'pad', riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 8, label: 'break', kick: 'none', bass: 'sub', hats: 'none', mid: 'pad' },
        { bars: 16, label: 'none', ...DRUMS },
      ],
    },
    4,
  ),
  caseOf(
    'long-intro-outro',
    'a 32-bar DJ intro that builds in layers, and a 32-bar drum outro that strips back',
    {
      bpm: 126,
      seed: 22,
      sections: [
        { bars: 16, label: 'none', kick: 'four' },
        { bars: 16, label: 'none', kick: 'four', hats: 'full', clap: true },
        { bars: 16, label: 'break', ...BREAK, riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', ...BREAK, riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', kick: 'four', hats: 'full', clap: true },
        { bars: 16, label: 'none', kick: 'four' },
      ],
    },
    3,
  ),
  caseOf(
    'half-time-passage',
    'a half-time passage (kick on the one, snare on the three) between two full drops',
    {
      bpm: 128,
      seed: 23,
      sections: [
        { bars: 8, label: 'none', ...DRUMS },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 8, label: 'break', kick: 'half', bass: 'sub', hats: 'thin', mid: 'pad' },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 8, label: 'none', ...DRUMS },
      ],
    },
    2,
  ),
  caseOf(
    'fills-and-rolls',
    'a snare-roll fill in the last bar of every drop and a kick roll building out of every break',
    {
      bpm: 125,
      seed: 24,
      sections: [
        { bars: 8, label: 'none', ...DRUMS, fill: 'snare' },
        { bars: 8, label: 'break', ...BREAK, fill: 'kickroll', riser: true },
        { bars: 16, label: 'drop', ...DROP, fill: 'snare' },
        { bars: 16, label: 'break', ...BREAK, fill: 'kickroll', riser: true },
        { bars: 16, label: 'drop', ...DROP, fill: 'snare' },
        { bars: 16, label: 'drop', ...DROP, lead: true, fill: 'snare' },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 8, label: 'none', ...DRUMS },
      ],
    },
    4,
  ),
  caseOf(
    'no-break-after-drop',
    'the last drop runs straight into a drum outro: nothing that sounds like a break follows it',
    {
      bpm: 122,
      seed: 25,
      sections: [
        { bars: 16, label: 'none', ...DRUMS },
        { bars: 16, label: 'break', ...BREAK, riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'none', kick: 'four', hats: 'full', clap: true, bass: 'offbeat' },
      ],
    },
    2,
  ),
  caseOf(
    'three-four',
    'a record in 3/4',
    {
      bpm: 132,
      beatsPerBar: 3,
      seed: 26,
      sections: [
        { bars: 8, label: 'none', ...DRUMS },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 8, label: 'break', ...BREAK, riser: true },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 8, label: 'break', ...BREAK },
      ],
    },
    4,
  ),
  caseOf(
    'six-eight',
    'a record in 6/8: six beats to the bar, kick on the one and the four',
    {
      bpm: 168,
      beatsPerBar: 6,
      seed: 27,
      sections: [
        { bars: 8, label: 'none', kick: 'half', hats: 'full' },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 16, label: 'drop', kick: 'half', bass: 'offbeat', hats: 'full', mid: 'stabs' },
        { bars: 8, label: 'break', ...BREAK, riser: true },
        { bars: 16, label: 'drop', kick: 'half', bass: 'offbeat', hats: 'full', mid: 'stabs' },
        { bars: 8, label: 'break', ...BREAK },
      ],
    },
    4,
  ),
  caseOf(
    'drop-gains-a-layer',
    'three drops in a row that differ only by a lead line and a rolling bass, then one break',
    {
      bpm: 127,
      seed: 28,
      sections: [
        { bars: 16, label: 'none', ...DRUMS },
        { bars: 8, label: 'break', ...BREAK, riser: true },
        { bars: 16, label: 'drop', ...DROP },
        { bars: 16, label: 'none', ...DROP, lead: true },
        { bars: 16, label: 'none', ...DROP, bass: 'rolling', lead: true },
        { bars: 16, label: 'break', ...BREAK },
        { bars: 16, label: 'none', ...DRUMS },
      ],
    },
    2,
  ),
  caseOf(
    'quiet-master',
    'a dynamic master: the breaks are loud and full of pads, the drops are only a little fuller',
    {
      bpm: 120,
      seed: 29,
      sections: [
        { bars: 8, label: 'none', kick: 'four', hats: 'thin' },
        { bars: 16, label: 'break', kick: 'none', bass: 'sub', hats: 'thin', mid: 'both', level: 1.3 },
        { bars: 16, label: 'drop', ...DROP, mid: 'both' },
        { bars: 16, label: 'break', kick: 'none', bass: 'sub', hats: 'thin', mid: 'both', level: 1.3, riser: true },
        { bars: 16, label: 'drop', ...DROP, mid: 'both', lead: true },
        { bars: 8, label: 'break', kick: 'none', bass: 'none', hats: 'none', mid: 'pad' },
      ],
    },
    4,
  ),
  caseOf(
    'broken-beat',
    'a broken-beat groove (kick on the one and the "and" of two) with a pickup of silence before the first beat',
    {
      bpm: 130,
      seed: 30,
      firstBeatSec: 0.25,
      sections: [
        { bars: 8, label: 'none', kick: 'broken', hats: 'full' },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 16, label: 'drop', kick: 'broken', bass: 'offbeat', hats: 'full', clap: true, mid: 'stabs' },
        { bars: 8, label: 'break', ...BREAK, riser: true },
        { bars: 16, label: 'drop', kick: 'broken', bass: 'offbeat', hats: 'full', clap: true, mid: 'stabs' },
        { bars: 8, label: 'break', ...BREAK },
        { bars: 8, label: 'none', kick: 'broken', hats: 'full' },
      ],
    },
    4,
  ),
  caseOf(
    'kick-through-breaks',
    'breaks where the kick never stops: only the bass and the stabs leave and a pad comes in',
    {
      bpm: 123,
      seed: 31,
      sections: [
        { bars: 16, label: 'none', ...DRUMS },
        { bars: 16, label: 'break', kick: 'four', hats: 'thin', mid: 'pad' },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', kick: 'four', hats: 'thin', mid: 'pad', riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', ...DRUMS },
      ],
    },
    4,
  ),
  caseOf(
    'beatless-intro',
    'an ambient intro with no drums, a short drum build, and a pad outro',
    {
      bpm: 121,
      seed: 32,
      sections: [
        { bars: 16, label: 'none', kick: 'none', mid: 'pad' },
        { bars: 8, label: 'break', kick: 'four', hats: 'thin', mid: 'pad', riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', ...BREAK, riser: true },
        { bars: 32, label: 'drop', ...DROP },
        { bars: 16, label: 'break', kick: 'none', mid: 'pad' },
      ],
    },
    4,
  ),
]

/** A record with no sections at all: one groove from start to end, the hats thinning now and then. Nothing should be suggested with any confidence. */
export const NO_STRUCTURE: ArrangementOptions = {
  bpm: 126,
  seed: 33,
  sections: [
    { bars: 32, label: 'none', ...DROP },
    { bars: 16, label: 'none', ...DROP, hats: 'thin' },
    { bars: 32, label: 'none', ...DROP },
    { bars: 16, label: 'none', ...DROP, clap: false },
  ],
}
