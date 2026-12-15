/**
 * The deck worklet's CPU bench (#16 step 6b), run by scripts/bench-worklet.mjs through the memory probe: decks play
 * in a real AudioContext on the real-time audio thread while the script records Chromium's trace of every
 * `AudioWorkletProcessor::Process` call (an AudioWorkletGlobalScope has no clock finer than `Date.now()`, so the
 * worklet cannot time itself).
 *
 * The load is the worst the app can put on a deck: every deck pushed to 2x (twice the frames synthesised, and the
 * 4-point Hermite read at fractional positions: a 44.1 kHz record on a 48 kHz output) with a 1/8-beat loop roll, so
 * the fade tail (a second read head) runs on every loop. Silent: the decks feed a gain of 0.
 */
import { stretchedDeckSource, cloneDeckSource, deckSourceBuffers, type DeckSource } from '@dsp/deckSource'
import { getDspClient } from '../audio/dspClient'
import { loadDeckWorklet } from '../engine/deckChannel'
import { DECK_PROCESSOR_NAME, type DeckCommand } from '../engine/deckProtocol'

export interface WorkletBenchOptions {
  /** Decks playing at once (default 3). */
  decks?: number
  seconds?: number
  /** 'int16' (what the app plays), 'float32' source + plan, or 'stretched': the whole stretched buffer (the old deck). */
  source?: 'int16' | 'float32' | 'stretched'
  /** Default true: pitch 2x and a 1/8-beat loop roll on every deck. */
  effects?: boolean
}

export interface WorkletBenchResult {
  sampleRate: number
  baseLatencySec: number
  decks: number
  source: string
  effects: boolean
  /** `processorerror` events from any deck (must be 0). */
  processorErrors: number
  /** Bytes each deck held. */
  deckBytes: number
}

export async function runWorkletBench(options: WorkletBenchOptions = {}): Promise<WorkletBenchResult> {
  const decks = options.decks ?? 3
  const seconds = options.seconds ?? 20
  const kind = options.source ?? 'int16'
  const effects = options.effects !== false
  const dsp = getDspClient()
  // 44.1 kHz record, 124 -> 126 BPM: a stretch plan with ratio != 1, read at a rate other than the output's.
  const bpm = 124
  const track = await dsp.synth({ bpm, bars: Math.ceil(((seconds + 10) * bpm) / 240), keyTonic: 4, mode: 'minor', seed: 9, sampleRate: 44100 })
  const ratio = bpm / 126
  const source: DeckSource =
    kind === 'stretched'
      ? stretchedDeckSource(await dsp.stretch({ channels: track.channels, sampleRate: track.sampleRate, ratio }))
      : await dsp.deckSource({ channels: track.channels, sampleRate: track.sampleRate, ratio, format: kind })
  const beatFrames = (60 / 126) * track.sampleRate

  const context = new AudioContext({ latencyHint: 'interactive' })
  await context.resume()
  await loadDeckWorklet(context)
  const silent = new GainNode(context, { gain: 0 })
  silent.connect(context.destination)
  let processorErrors = 0
  const nodes: AudioWorkletNode[] = []
  for (let d = 0; d < decks; d++) {
    const node = new AudioWorkletNode(context, DECK_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    node.onprocessorerror = () => processorErrors++
    node.connect(silent)
    const own = cloneDeckSource(source)
    const send = (command: DeckCommand, transfer: Transferable[] = []): void => node.port.postMessage(command, transfer)
    send({ type: 'load', source: own, sampleRate: track.sampleRate, beatFrames }, deckSourceBuffers(own))
    // Staggered starts, so the decks' loops and tails do not all fall on the same quanta.
    send({ type: 'start', contextFrame: Math.round((context.currentTime + 0.2) * context.sampleRate), bufferFrame: (2 + d * 7.3) * beatFrames })
    if (effects) {
      send({ type: 'pitch', rate: 2 })
      send({ type: 'loop', beats: 0.125 })
    }
    nodes.push(node)
  }
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  const result: WorkletBenchResult = {
    sampleRate: context.sampleRate,
    baseLatencySec: context.baseLatency,
    decks,
    source: kind,
    effects,
    processorErrors,
    deckBytes: source.pcm.reduce((total, channel) => total + channel.byteLength, 0) + source.plan.positions.byteLength,
  }
  for (const node of nodes) node.port.postMessage({ type: 'dispose' } satisfies DeckCommand)
  await context.close()
  return result
}
