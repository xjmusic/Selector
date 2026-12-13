/**
 * The Web Audio node graphs: one per deck and the master bus. Built against
 * BaseAudioContext so the live engine and the offline renderer share them.
 *
 *   worklet → trim → 3-band isolator → per band [auto gain → user gain] → sum
 *           → filter FX (LP, HP) ─┬→ dry gate → fader ──────────────┬→ deck output → master
 *                                 └→ echo input → delay loop → echo return ┘
 *
 * The isolator mirrors src/dsp/filters.ts `bandStages` biquad for biquad, so
 * the bands the analysis measured are the bands the mix moves (README 9g):
 *
 *   low  = LP(lowMid) → LP(lowMid) → AP(midHigh)
 *   mid  = HP(lowMid) → HP(lowMid) → LP(midHigh) → LP(midHigh)
 *   high = HP(lowMid) → HP(lowMid) → HP(midHigh) → HP(midHigh)
 */
import { BUTTERWORTH_Q, DEFAULT_CROSSOVER, type Crossover } from '@dsp/filters'
import { BANDS } from '@shared/types'
import type { Band } from '@shared/types'

/**
 * BiquadFilterNode takes Q in decibels for low-pass and high-pass (and
 * linearly for all-pass); this is the Butterworth Q of the dsp biquads in dB.
 */
const BUTTERWORTH_Q_DB = 20 * Math.log10(BUTTERWORTH_Q)

export const EQ_MAX = 1.5
/** Time constant of knob moves: quick, but slow enough to hide zipper noise. */
export const KNOB_SMOOTH_SEC = 0.006
/** Knob travel around the centre in which the filter FX is a true bypass. */
export const FILTER_DEAD_ZONE = 0.03
export const FILTER_RESONANCE_DB = 4
const FILTER_LOWPASS_FLOOR_HZ = 90
const FILTER_HIGHPASS_CEILING_HZ = 9000
const FILTER_SWEEP_TOP_HZ = 20000
const FILTER_SWEEP_BOTTOM_HZ = 20

/** Echo repeats every this many beats (a dotted eighth, the classic dub delay). */
export const ECHO_BEATS = 0.75
export const ECHO_FEEDBACK = 0.55
/** Seconds after which an echo tail has decayed below audibility. */
export const echoTailSec = (beatSec: number): number => ECHO_BEATS * beatSec * 14

export interface DeckGraphOptions {
  /** The record's own isolator calibration (analysis.bands). */
  crossover?: Crossover
  /** analysis.loudness.gainDb */
  trimDb: number
  /** Seconds per beat at the session tempo, for the tempo-synced echo. */
  beatSec: number
  /** Per-band AnalyserNodes for level meters; pointless (and wasteful) offline. */
  meters?: boolean
}

export interface DeckGraph {
  /** Connect the deck worklet here. Its gain is the record's loudness trim. */
  input: GainNode
  /** Driven by the transition plan. */
  auto: Record<Band, GainNode>
  /** Driven by the human: EQ knob and kill switch. */
  user: Record<Band, GainNode>
  filterLowpass: BiquadFilterNode
  filterHighpass: BiquadFilterNode
  /** Mutes the direct signal while an "echo out" lets the repeats ring. */
  dry: GainNode
  fader: GainNode
  /** Feeds the delay line; normally open so the line always holds the last beats. */
  echoInput: GainNode
  /** How much of the repeats is heard: the echo knob. */
  echoReturn: GainNode
  echoDelay: DelayNode
  /** Post-fader sum of the direct signal and the echo return. */
  output: GainNode
  meters?: Record<Band, AnalyserNode>
  /** Disconnects every node of the deck. */
  dispose(): void
}

function biquad(context: BaseAudioContext, type: 'lowpass' | 'highpass' | 'allpass', hz: number): BiquadFilterNode {
  const node = context.createBiquadFilter()
  node.type = type
  // Same clamp as the dsp coefficients, so both stay strictly inside (0, Nyquist).
  node.frequency.value = Math.min(Math.max(hz, 1), context.sampleRate * 0.49)
  node.Q.value = type === 'allpass' ? BUTTERWORTH_Q : BUTTERWORTH_Q_DB
  return node
}

function chain(nodes: AudioNode[]): void {
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i])
}

export function buildDeckGraph(context: BaseAudioContext, options: DeckGraphOptions): DeckGraph {
  const { lowMidHz, midHighHz } = options.crossover ?? DEFAULT_CROSSOVER
  const all: AudioNode[] = []
  const make = <T extends AudioNode>(node: T): T => {
    all.push(node)
    return node
  }
  const gain = (value: number): GainNode => {
    const node = make(context.createGain())
    node.gain.value = value
    return node
  }
  const stereo = <T extends AudioNode>(node: T): T => {
    // Fixed stereo all the way through, so a mono record and a stereo one take the same path.
    node.channelCount = 2
    node.channelCountMode = 'explicit'
    node.channelInterpretation = 'speakers'
    return node
  }

  const input = stereo(gain(Math.pow(10, options.trimDb / 20)))
  const sum = gain(1)

  // Mid and high share their first two high-passes: the same filters on the same signal.
  const upper1 = make(biquad(context, 'highpass', lowMidHz))
  const upper2 = make(biquad(context, 'highpass', lowMidHz))
  chain([input, upper1, upper2])

  const stages: Record<Band, BiquadFilterNode[]> = {
    low: [biquad(context, 'lowpass', lowMidHz), biquad(context, 'lowpass', lowMidHz), biquad(context, 'allpass', midHighHz)],
    mid: [biquad(context, 'lowpass', midHighHz), biquad(context, 'lowpass', midHighHz)],
    high: [biquad(context, 'highpass', midHighHz), biquad(context, 'highpass', midHighHz)],
  }
  const auto = {} as Record<Band, GainNode>
  const user = {} as Record<Band, GainNode>
  const meters = options.meters ? ({} as Record<Band, AnalyserNode>) : undefined
  for (const band of BANDS) {
    const filters = stages[band].map(make)
    auto[band] = gain(1)
    user[band] = gain(1)
    chain([band === 'low' ? input : upper2, ...filters, auto[band], user[band], sum])
    if (meters) {
      const analyser = make(context.createAnalyser())
      analyser.fftSize = 1024
      user[band].connect(analyser)
      meters[band] = analyser
    }
  }

  const nyquist = context.sampleRate / 2
  const filterLowpass = make(context.createBiquadFilter())
  filterLowpass.type = 'lowpass'
  // At exactly Nyquist (low-pass) and 0 Hz (high-pass) a BiquadFilterNode is the identity: a true bypass.
  filterLowpass.frequency.value = nyquist
  filterLowpass.Q.value = FILTER_RESONANCE_DB
  const filterHighpass = make(context.createBiquadFilter())
  filterHighpass.type = 'highpass'
  filterHighpass.frequency.value = 0
  filterHighpass.Q.value = FILTER_RESONANCE_DB

  const dry = gain(1)
  const fader = gain(1)
  const output = gain(1)
  chain([sum, filterLowpass, filterHighpass, dry, fader, output])

  // The delay line is fed all the time and returned after the fader, so an "echo out" has the
  // last beats to repeat the instant it is hit, and the repeats ring on when the direct signal is cut.
  const echoInput = gain(1)
  const echoReturn = gain(0)
  const echoDelay = make(context.createDelay(4))
  echoDelay.delayTime.value = Math.min(4, Math.max(0.01, ECHO_BEATS * options.beatSec))
  const echoFeedback = gain(ECHO_FEEDBACK)
  // Each repeat loses its bass and its top: the tail thins out instead of building up mud.
  const echoHighpass = make(biquad(context, 'highpass', 300))
  const echoLowpass = make(biquad(context, 'lowpass', 5000))
  chain([filterHighpass, echoInput, echoDelay, echoHighpass, echoLowpass, echoReturn, output])
  chain([echoLowpass, echoFeedback, echoDelay])

  return {
    input,
    auto,
    user,
    filterLowpass,
    filterHighpass,
    dry,
    fader,
    echoInput,
    echoReturn,
    echoDelay,
    output,
    ...(meters ? { meters } : {}),
    dispose() {
      for (const node of all) {
        try {
          node.disconnect()
        } catch {
          /* already disconnected */
        }
      }
    },
  }
}

/** Gain of an EQ knob: 0..EQ_MAX with 1 as unity; a kill is a hard zero whatever the knob says. */
export function userGainFor(value: number, killed: boolean): number {
  if (killed || !Number.isFinite(value)) return killed ? 0 : 1
  return Math.min(EQ_MAX, Math.max(0, value))
}

/**
 * The single filter knob, -1..1: left of centre sweeps a low-pass down, right
 * of centre sweeps a high-pass up, the centre is a true bypass.
 */
export function filterFrequencies(value: number, sampleRate: number): { lowpassHz: number; highpassHz: number } {
  const nyquist = sampleRate / 2
  const v = Number.isFinite(value) ? Math.min(1, Math.max(-1, value)) : 0
  const amount = (Math.abs(v) - FILTER_DEAD_ZONE) / (1 - FILTER_DEAD_ZONE)
  if (amount <= 0) return { lowpassHz: nyquist, highpassHz: 0 }
  const top = Math.min(FILTER_SWEEP_TOP_HZ, nyquist)
  if (v < 0) return { lowpassHz: top * Math.pow(FILTER_LOWPASS_FLOOR_HZ / top, amount), highpassHz: 0 }
  return { lowpassHz: nyquist, highpassHz: FILTER_SWEEP_BOTTOM_HZ * Math.pow(FILTER_HIGHPASS_CEILING_HZ / FILTER_SWEEP_BOTTOM_HZ, amount) }
}

/** Moves a parameter to `value` with a short exponential glide starting at `time`. */
export function glide(param: AudioParam, value: number, time: number, timeConstant: number = KNOB_SMOOTH_SEC): void {
  param.cancelScheduledValues(time)
  param.setTargetAtTime(value, time, timeConstant)
}

// --- master bus -------------------------------------------------------------

export const LIMITER_THRESHOLD_DB = -1.5
/** Below this level the output stage is exactly linear. */
const CLIP_KNEE = 0.85

export interface MasterBus {
  /** Decks connect here. */
  input: GainNode
  /** Master volume. */
  gain: GainNode
  limiter: DynamicsCompressorNode
  /** Last node of the bus; already connected to the context destination unless `connect` was false. */
  output: AudioNode
  meter?: AnalyserNode
  dispose(): void
}

function configureLimiter(node: DynamicsCompressorNode): void {
  node.threshold.value = LIMITER_THRESHOLD_DB
  node.knee.value = 0
  node.ratio.value = 20
  node.attack.value = 0.001
  node.release.value = 0.12
}

const makeupBySampleRate = new Map<number, Promise<number>>()

/**
 * DynamicsCompressorNode adds make-up gain derived from its settings, which
 * would make a "safety" limiter louder than no limiter. The amount is an
 * implementation detail, so it is measured once (a quiet constant through an
 * identically configured node) and divided back out.
 */
export function measureLimiterMakeup(sampleRate: number): Promise<number> {
  let pending = makeupBySampleRate.get(sampleRate)
  if (!pending) {
    pending = (async () => {
      const frames = Math.ceil(sampleRate * 0.25)
      const context = new OfflineAudioContext(1, frames, sampleRate)
      const source = context.createConstantSource()
      const level = 0.05
      source.offset.value = level
      const limiter = context.createDynamicsCompressor()
      configureLimiter(limiter)
      source.connect(limiter).connect(context.destination)
      source.start()
      const rendered = (await context.startRendering()).getChannelData(0)
      const measured = rendered[frames - 1] / level
      return Number.isFinite(measured) && measured > 0.25 && measured < 4 ? measured : 1
    })()
    makeupBySampleRate.set(sampleRate, pending)
  }
  return pending
}

/** Identity up to the knee, then a smooth approach to full scale: the output can never exceed ±1. */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const size = 8193
  const curve = new Float32Array(new ArrayBuffer(size * 4))
  const room = 1 - CLIP_KNEE
  for (let i = 0; i < size; i++) {
    const x = (2 * i) / (size - 1) - 1
    const magnitude = Math.abs(x)
    const y = magnitude <= CLIP_KNEE ? magnitude : CLIP_KNEE + room * Math.tanh((magnitude - CLIP_KNEE) / room)
    curve[i] = x < 0 ? -y : y
  }
  return curve
}

export interface MasterBusOptions {
  gain: number
  /** From `measureLimiterMakeup` for this context's sample rate. */
  limiterMakeup: number
  meter?: boolean
  /** Connect the output to `context.destination` (default true). */
  connect?: boolean
}

export function buildMasterBus(context: BaseAudioContext, options: MasterBusOptions): MasterBus {
  const input = context.createGain()
  const gain = context.createGain()
  gain.gain.value = options.gain
  const limiter = context.createDynamicsCompressor()
  configureLimiter(limiter)
  const compensation = context.createGain()
  compensation.gain.value = 1 / options.limiterMakeup
  const clip = context.createWaveShaper()
  clip.curve = softClipCurve()
  chain([input, gain, limiter, compensation, clip])
  const nodes: AudioNode[] = [input, gain, limiter, compensation, clip]
  let meter: AnalyserNode | undefined
  if (options.meter) {
    meter = context.createAnalyser()
    meter.fftSize = 2048
    clip.connect(meter)
    nodes.push(meter)
  }
  if (options.connect !== false) clip.connect(context.destination)
  return {
    input,
    gain,
    limiter,
    output: clip,
    ...(meter ? { meter } : {}),
    dispose() {
      for (const node of nodes) {
        try {
          node.disconnect()
        } catch {
          /* already disconnected */
        }
      }
    },
  }
}

const meterScratch = new Map<number, Float32Array<ArrayBuffer>>()

/** RMS (linear) of what an analyser currently holds; cheap enough for every animation frame. */
export function readMeter(analyser: AnalyserNode): number {
  let data = meterScratch.get(analyser.fftSize)
  if (!data) {
    data = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
    meterScratch.set(analyser.fftSize, data)
  }
  analyser.getFloatTimeDomainData(data)
  let sum = 0
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
  return Math.sqrt(sum / data.length)
}
