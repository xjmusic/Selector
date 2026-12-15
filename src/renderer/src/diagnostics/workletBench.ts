/**
 * The deck worklet's CPU bench (#16 step 6b), run by scripts/bench-worklet.mjs through the memory probe: decks play
 * in a real AudioContext on the real-time audio thread while the script records Chromium's trace of every
 * `AudioWorkletProcessor::Process` call (an AudioWorkletGlobalScope has no clock finer than `Date.now()`, so the
 * worklet cannot time itself).
 *
 * The load is the worst the app can put on a deck: every deck pushed to 2x (twice the frames synthesised, and the
 * 4-point Hermite read at fractional positions: a 44.1 kHz record on a 48 kHz output) with a 1/8-beat loop roll, so
 * the fade tail (a second read head) runs on every loop. Silent: the decks feed a gain of 0.
 *
 * `context: 'offline'` (issue #16, step 9) renders the same decks in an OfflineAudioContext instead: for a machine whose
 * audio clock does not run (a CI runner without a sound device), where the real-time thread never calls the worklet.
 * Each call still does exactly the work of a real-time one, so the per-call time is the same cost on the same CPU; what
 * it cannot show is the real-time thread's scheduling (priority, preemption), so a real-time figure is preferred
 * wherever there is one.
 */
import { stretchedDeckSource, cloneDeckSource, deckSourceBuffers, type DeckSource } from '@dsp/deckSource'
import { getDspClient } from '../audio/dspClient'
import { loadDeckWorklet } from '../engine/deckChannel'
import { DECK_PROCESSOR_NAME, type DeckCommand, type DeckReport } from '../engine/deckProtocol'

export interface WorkletBenchOptions {
  /** Decks playing at once (default 3). */
  decks?: number
  seconds?: number
  /** 'int16' (what the app plays), 'float32' source + plan, or 'stretched': the whole stretched buffer (the old deck). */
  source?: 'int16' | 'float32' | 'stretched'
  /** Default true: pitch 2x and a 1/8-beat loop roll on every deck. */
  effects?: boolean
  /** Default 'realtime': an AudioContext on the output. 'offline': an OfflineAudioContext at 48 kHz (see above). */
  context?: 'realtime' | 'offline'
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
  context: 'realtime' | 'offline'
  /** How far the context's clock went (`currentTime`): about `seconds` when it ran, ~0 when the audio clock stood still. */
  renderedSec: number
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

  const mode = options.context ?? 'realtime'
  const context: BaseAudioContext = mode === 'offline' ? new OfflineAudioContext(2, Math.round(seconds * 48000), 48000) : new AudioContext({ latencyHint: 'interactive' })
  // A real-time context on a machine without a working output may never start: give up waiting after 5 s and let
  // the run report a clock that stood still (bench-worklet.mjs then renders offline).
  if (context instanceof AudioContext) await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 5000))])
  await loadDeckWorklet(context)
  const silent = new GainNode(context, { gain: 0 })
  silent.connect(context.destination)
  let processorErrors = 0
  const nodes: AudioWorkletNode[] = []
  const synced: Promise<void>[] = []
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
    // Offline, rendering runs far faster than the messages would otherwise matter: every deck must hold its commands
    // before the first quantum, or the run would time decks that play nothing. In real time the commands land within
    // a quantum or two, and a context whose audio thread never runs would never answer.
    if (mode === 'offline')
      synced.push(
      new Promise<void>((resolve) => {
        node.port.onmessage = (event: MessageEvent<DeckReport>) => {
          if (event.data.type === 'synced') resolve()
        }
        send({ type: 'sync', id: d + 1 })
      }),
    )
    nodes.push(node)
  }
  await Promise.all(synced)
  if (context instanceof OfflineAudioContext) await context.startRendering()
  else await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  const result: WorkletBenchResult = {
    sampleRate: context.sampleRate,
    baseLatencySec: context instanceof AudioContext ? context.baseLatency : 0,
    decks,
    source: kind,
    effects,
    processorErrors,
    deckBytes: source.pcm.reduce((total, channel) => total + channel.byteLength, 0) + source.plan.positions.byteLength,
    context: mode,
    renderedSec: context.currentTime,
  }
  for (const node of nodes) node.port.postMessage({ type: 'dispose' } satisfies DeckCommand)
  if (context instanceof AudioContext) await Promise.race([context.close(), new Promise((resolve) => setTimeout(resolve, 5000))])
  return result
}
