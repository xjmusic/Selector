/**
 * Renders a stretch of a planned mix faster than real time, through the same
 * worklet, node graphs and automation as the live engine (only the context is
 * an OfflineAudioContext). This is the proof harness: what it returns is what
 * the live engine plays, as numbers, with each deck's contribution available
 * separately.
 */
import { playEndMasterBeat, playStartMasterBeat } from '@core/timeline'
import type { Band, Play, PlayId, RecordAnalysis, RecordId, SelectorRecord, Transition } from '@shared/types'
import { stretchedDeckSource, type DeckSourceFormat } from '@dsp/deckSource'
import { loadRecordAudio } from '../audio/decode'
import { getDspClient, type DspClient } from '../audio/dspClient'
import { createClock } from './clock'
import { DeckChannel, loadDeckWorklet } from './deckChannel'
import { buildMasterBus, measureLimiterMakeup } from './graph'
import { prepareDeckBuffer } from './prepare'

export type AnalysisLookup = ((recordId: RecordId) => RecordAnalysis | null | undefined) | Readonly<Record<RecordId, RecordAnalysis | undefined>>

export interface OfflineRenderInput {
  plays: readonly Play[]
  transitions: readonly Transition[]
  records: readonly SelectorRecord[]
  analyses: AnalysisLookup
  targetBpm: number
  fromMasterBeat: number
  toMasterBeat: number
  /** Default 48000. */
  sampleRate?: number
  /** Also return every deck's own signal and its three bands. At most 6 decks may overlap the range then. */
  stems?: boolean
  /**
   * Also return what each deck's worklet outputs, left and right, untouched by any node (a channel splitter only
   * routes): the null test of #16 step 6b compares these bit for bit. Chromium's own nodes (gains, filters, the
   * limiter) are not bit-reproducible from one render to the next (measured: up to 2.4e-7 apart, from the first
   * frames on, in a different number of samples each time), so the master cannot be. Not with `stems`.
   */
  deckOutputs?: boolean
  /** Default 0.9, the app's default master gain. */
  masterGain?: number
  /** Where decoded audio comes from; defaults to the library. */
  loadAudio?: (record: SelectorRecord) => Promise<{ channels: readonly Float32Array[]; sampleRate: number }>
  dsp?: DspClient
  /**
   * What the decks hold (#16 step 6b): 'int16' (default, what the app plays) or 'float32' source plus the stretch
   * plan, or 'stretched' — the whole stretched Float32 buffer `timeStretch` makes, as every deck held before step 6b
   * (read through an identity plan). 'float32' and 'stretched' must render the very same samples (the null test).
   */
  deckSource?: DeckSourceFormat | 'stretched'
  /** 0..1 over preparation (the render itself is quick). */
  onProgress?: (fraction: number) => void
}

/** Mono signals of one deck (left and right averaged). */
export interface DeckStems {
  /** After the trim, before the isolator: the stretched record itself. */
  raw: Float32Array
  /** What the deck sends to the master: after band gains, filter, echo and fader. */
  deck: Float32Array
  /** Each band after its automatic and user gains. */
  bands: Record<Band, Float32Array>
}

export interface OfflineRenderResult {
  sampleRate: number
  fromMasterBeat: number
  targetBpm: number
  /** Left and right of the master output, after the limiter. */
  master: [Float32Array, Float32Array]
  stems?: Record<PlayId, DeckStems>
  /** Each deck's worklet output, when asked for (`deckOutputs`). */
  deckOutputs?: Record<PlayId, [Float32Array, Float32Array]>
  /** Index into the rendered arrays of a master beat (may lie outside them). */
  frameOf(masterBeat: number): number
}

const STEM_CHANNELS = 5
const MAX_OFFLINE_CHANNELS = 32

export async function renderMixOffline(input: OfflineRenderInput): Promise<OfflineRenderResult> {
  const { targetBpm, fromMasterBeat, toMasterBeat } = input
  if (!(toMasterBeat > fromMasterBeat)) throw new Error('renderMixOffline: the range is empty.')
  const sampleRate = input.sampleRate ?? 48000
  const secPerBeat = 60 / targetBpm
  const frames = Math.ceil((toMasterBeat - fromMasterBeat) * secPerBeat * sampleRate)
  const lookup = (recordId: RecordId): RecordAnalysis | null | undefined =>
    typeof input.analyses === 'function' ? input.analyses(recordId) : input.analyses[recordId]
  const loadAudio = input.loadAudio ?? ((record: SelectorRecord) => loadRecordAudio(record.id, record.audio?.importedAt, record.title))
  const dsp = input.dsp ?? getDspClient()

  const heard = input.plays.filter((play) => playStartMasterBeat(play) < toMasterBeat && playEndMasterBeat(play) > fromMasterBeat)
  if (input.stems && input.deckOutputs) throw new Error('renderMixOffline: ask for stems or deck outputs, not both.')
  const perDeck = input.stems ? STEM_CHANNELS : input.deckOutputs ? 2 : 0
  const channelCount = 2 + heard.length * perDeck
  if (channelCount > MAX_OFFLINE_CHANNELS) {
    throw new Error(`renderMixOffline: ${heard.length} decks overlap the range; stems are limited to ${Math.floor((MAX_OFFLINE_CHANNELS - 2) / perDeck)}.`)
  }

  const context = new OfflineAudioContext(channelCount, frames, sampleRate)
  const [makeup] = await Promise.all([measureLimiterMakeup(sampleRate), loadDeckWorklet(context)])
  // Offline time 0 is `fromMasterBeat`; decks that started earlier join in phase, exactly as a late deck does live.
  const clock = createClock(targetBpm, -fromMasterBeat * secPerBeat)
  const master = buildMasterBus(context, { gain: input.masterGain ?? 0.9, limiterMakeup: makeup, connect: false })

  const merger = context.createChannelMerger(channelCount)
  const split = context.createChannelSplitter(2)
  master.output.connect(split)
  split.connect(merger, 0, 0)
  split.connect(merger, 1, 1)
  context.destination.channelCount = channelCount
  context.destination.channelCountMode = 'explicit'
  context.destination.channelInterpretation = 'discrete'
  merger.connect(context.destination)

  const channels: DeckChannel[] = []
  for (let i = 0; i < heard.length; i++) {
    const play = heard[i]
    const record = input.records.find((r) => r.id === play.recordId)
    if (!record) throw new Error(`renderMixOffline: record ${play.recordId} of play ${play.id} is not in the given records.`)
    const audio = await loadAudio(record)
    const onProgress = (fraction: number): void => input.onProgress?.((i + fraction) / heard.length)
    const mode = input.deckSource ?? 'int16'
    const prepared = await prepareDeckBuffer({
      record,
      play,
      targetBpm,
      audio,
      ...(mode === 'stretched' ? {} : { format: mode }),
      build: async (cut, rate, ratio, format) =>
        mode === 'stretched'
          ? stretchedDeckSource(await dsp.stretch({ channels: cut, sampleRate: rate, ratio }, { onProgress }))
          : dsp.deckSource({ channels: cut, sampleRate: rate, ratio, format }, { onProgress }),
    })
    const channel = new DeckChannel(context, { play, prepared, analysis: lookup(play.recordId) ?? null, clock })
    channel.graph.output.connect(master.input)
    channel.incoming = input.transitions.find((t) => t.toPlayId === play.id)
    channel.outgoing = input.transitions.find((t) => t.fromPlayId === play.id)
    channel.applyAutomation(0)
    // The worklet must hold the audio before rendering begins; offline there is no "later".
    await channel.load(prepared.source)
    channel.schedule()
    channel.setEnd(play)
    if (input.stems) {
      const base = 2 + i * STEM_CHANNELS
      // A merger input is mono, so each stereo tap arrives as the average of left and right.
      channel.graph.input.connect(merger, 0, base)
      channel.graph.output.connect(merger, 0, base + 1)
      channel.graph.user.low.connect(merger, 0, base + 2)
      channel.graph.user.mid.connect(merger, 0, base + 3)
      channel.graph.user.high.connect(merger, 0, base + 4)
    }
    if (input.deckOutputs) {
      const split = context.createChannelSplitter(2)
      channel.node.connect(split)
      split.connect(merger, 0, 2 + i * 2)
      split.connect(merger, 1, 3 + i * 2)
    }
    channels.push(channel)
    input.onProgress?.((i + 1) / heard.length)
  }

  // Start and stop travel to the worklet's thread as messages; rendering must not begin before they have landed.
  await Promise.all(channels.map((channel) => channel.flush()))
  const rendered = await context.startRendering()
  for (const channel of channels) channel.dispose()
  master.dispose()

  const result: OfflineRenderResult = {
    sampleRate,
    fromMasterBeat,
    targetBpm,
    master: [rendered.getChannelData(0), rendered.getChannelData(1)],
    frameOf: (masterBeat) => Math.round((masterBeat - fromMasterBeat) * secPerBeat * sampleRate),
  }
  if (input.stems) {
    const stems: Record<PlayId, DeckStems> = {}
    heard.forEach((play, i) => {
      const base = 2 + i * STEM_CHANNELS
      stems[play.id] = {
        raw: rendered.getChannelData(base),
        deck: rendered.getChannelData(base + 1),
        bands: { low: rendered.getChannelData(base + 2), mid: rendered.getChannelData(base + 3), high: rendered.getChannelData(base + 4) },
      }
    })
    result.stems = stems
  }
  if (input.deckOutputs) {
    const outputs: Record<PlayId, [Float32Array, Float32Array]> = {}
    heard.forEach((play, i) => {
      outputs[play.id] = [rendered.getChannelData(2 + i * 2), rendered.getChannelData(3 + i * 2)]
    })
    result.deckOutputs = outputs
  }
  return result
}
