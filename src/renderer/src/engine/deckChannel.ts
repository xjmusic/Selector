/**
 * One deck as the engine sees it: the worklet that plays the record at the
 * session tempo (from its source window and stretch plan), its node graph and the automation of its band gains. Shared by the
 * live engine and the offline renderer so both run the same code.
 */
import { deckSourceBuffers, deckSourceBytes, isDeckSourceDetached, type DeckSource, type DeckSourceFormat } from '@dsp/deckSource'
import { discardBuffers } from '../audio/discard'
import { masterBeatOf } from '@core/timeline'
import { fadeLawOf } from '@core/transition'
import { BANDS } from '@shared/types'
import type { Band, Play, RecordAnalysis, Transition } from '@shared/types'
import { GainAutomation, deckAutomationPoints, type BandAutomation } from './automation'
import type { MixClock } from './clock'
import type { DeckCoreState } from './deckCore'
import { DECK_PROCESSOR_NAME, type DeckCommand, type DeckReport } from './deckProtocol'
import { buildDeckGraph, type DeckGraph } from './graph'
import { bufferFrameOfBeat, type PreparedDeck } from './prepare'
// `?worker&url` makes Vite bundle the worklet (and DeckCore with it) into a real file and hand back its URL,
// in the dev server and in the production build alike; a plain `new URL()` would ship the TypeScript source.
import deckWorkletUrl from './deck.worklet.ts?worker&url'

/** A plan that is level at 0 on every band, whenever it is applied (see `DeckChannel.silentUntilIncoming`). */
const SILENT_POINTS: BandAutomation = {
  low: [{ masterBeat: 0, value: 0 }],
  mid: [{ masterBeat: 0, value: 0 }],
  high: [{ masterBeat: 0, value: 0 }],
}

const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>()

/** Loads the deck processor into a context's AudioWorklet, once per context. */
export function loadDeckWorklet(context: BaseAudioContext): Promise<void> {
  let pending = loadedContexts.get(context)
  if (!pending) {
    pending = context.audioWorklet.addModule(deckWorkletUrl).catch((error: unknown) => {
      loadedContexts.delete(context)
      throw new Error(`Could not load the deck audio worklet: ${error instanceof Error ? error.message : String(error)}`)
    })
    loadedContexts.set(context, pending)
  }
  return pending
}

export interface DeckChannelOptions {
  play: Play
  prepared: PreparedDeck
  /** For the isolator calibration and the loudness trim; defaults apply when absent. */
  analysis?: RecordAnalysis | null
  clock: MixClock
  meters?: boolean
  /** Every message from the worklet (state about 30 times a second, loaded, ended). */
  onReport?: (report: DeckReport) => void
}

export class DeckChannel {
  readonly graph: DeckGraph
  readonly node: AudioWorkletNode
  readonly prepared: Pick<PreparedDeck, 'beatFrames' | 'beatZeroFrame' | 'sampleRate' | 'recordId'>
  play: Play
  /** Latest state reported by the worklet (about 30 times a second). */
  state: DeckCoreState | null = null
  /** Bytes of audio handed to the worklet by `load`; it holds them until `dispose` has them handed back. */
  audioBytes = 0
  /** Int16 or Float32 source, once loaded (#16 step 6b). */
  sourceFormat: DeckSourceFormat | null = null
  /** The transition that brings this deck in, and the one that takes it out. */
  incoming: Transition | undefined
  outgoing: Transition | undefined
  /**
   * Set for a deck that comes on while the transition bringing it in is being
   * withheld (it was not ready in time): until a transition is applied to it,
   * all three bands stay shut instead of open. Without this the deck would be
   * heard at full level, bass included, on top of the record that is playing,
   * for the moment it takes the re-timed fade-in to arrive.
   */
  silentUntilIncoming = false

  private readonly context: BaseAudioContext
  private readonly clock: MixClock
  private readonly automation: Record<Band, GainAutomation>
  private readonly onReport: ((report: DeckReport) => void) | undefined
  private loadedResolve: (() => void) | null = null
  private readonly syncWaiters = new Map<number, () => void>()
  private nextSyncId = 1
  private disposed = false

  constructor(context: BaseAudioContext, options: DeckChannelOptions) {
    this.context = context
    this.clock = options.clock
    this.play = options.play
    this.onReport = options.onReport
    const { prepared } = options
    this.prepared = { beatFrames: prepared.beatFrames, beatZeroFrame: prepared.beatZeroFrame, sampleRate: prepared.sampleRate, recordId: prepared.recordId }
    this.node = new AudioWorkletNode(context, DECK_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    this.node.port.onmessage = (event: MessageEvent<DeckReport>) => this.receive(event.data)
    this.graph = buildDeckGraph(context, {
      ...(options.analysis ? { crossover: { lowMidHz: options.analysis.bands.lowMidHz, midHighHz: options.analysis.bands.midHighHz } } : {}),
      trimDb: options.analysis?.loudness.gainDb ?? 0,
      beatSec: 60 / options.clock.targetBpm,
      ...(options.meters ? { meters: true } : {}),
    })
    this.node.connect(this.graph.input)
    this.automation = {
      low: new GainAutomation(this.graph.auto.low.gain, 1, fadeLawOf('low')),
      mid: new GainAutomation(this.graph.auto.mid.gain, 1, fadeLawOf('mid')),
      high: new GainAutomation(this.graph.auto.high.gain, 1, fadeLawOf('high')),
    }
  }

  private receive(report: DeckReport): void {
    if (report.type === 'state') this.state = report.state
    else if (report.type === 'loaded') {
      this.loadedResolve?.()
      this.loadedResolve = null
    }
    else if (report.type === 'synced') {
      this.syncWaiters.get(report.id)?.()
      this.syncWaiters.delete(report.id)
    }
    this.onReport?.(report)
  }

  /** Resolves once the worklet has handled every command sent so far. */
  flush(): Promise<void> {
    return new Promise<void>((resolve) => {
      const id = this.nextSyncId++
      this.syncWaiters.set(id, resolve)
      this.send({ type: 'sync', id })
    })
  }

  send(command: DeckCommand, transfer: Transferable[] = []): void {
    if (this.disposed) return
    this.node.port.postMessage(command, transfer)
  }

  /**
   * Hands the audio (source window and stretch plan) to the worklet (the arrays
   * are transferred and unusable afterwards). Resolves once the worklet holds it.
   *
   * Throws, before anything is sent, when the audio cannot be handed over:
   * arrays that were already transferred to another deck are detached (zero
   * frames) and cannot be posted again. The caller must hear about that at
   * once; a deck started without audio plays nothing while looking scheduled.
   */
  load(source: DeckSource): Promise<void> {
    if (isDeckSourceDetached(source) || source.plan.outLength === 0) {
      throw new Error('The prepared audio of this deck is empty (it was already handed to another deck).')
    }
    this.audioBytes = deckSourceBytes(source)
    this.sourceFormat = source.format
    this.send({ type: 'load', source, sampleRate: this.prepared.sampleRate, beatFrames: this.prepared.beatFrames }, deckSourceBuffers(source))
    return new Promise<void>((resolve) => {
      this.loadedResolve = resolve
    })
  }

  /** Context frame (fractional) on which a record beat of this play sounds. */
  contextFrameOfBeat(recordBeat: number): number {
    return this.clock.contextTimeOf(masterBeatOf(this.play, recordBeat)) * this.context.sampleRate
  }

  /**
   * Pins the record to the master clock. The worklet derives every later
   * position from this one pair of numbers, so a start that is already in the
   * past simply joins in phase.
   */
  schedule(): void {
    const beat = this.play.startRecordBeat
    let contextFrame = this.contextFrameOfBeat(beat)
    let bufferFrame = bufferFrameOfBeat(this.prepared, beat)
    if (this.prepared.sampleRate === this.context.sampleRate) {
      // Equal rates: put buffer frames on whole context frames so playback is a bit-exact copy
      // of the stretched audio. Costs at most half a sample (about 10 microseconds) of timing.
      const offset = Math.round(contextFrame - bufferFrame)
      bufferFrame = Math.ceil(bufferFrame)
      contextFrame = offset + bufferFrame
    }
    this.send({ type: 'start', contextFrame, bufferFrame })
  }

  /** The deck is silent from the play's `endRecordBeat` on. */
  setEnd(play: Play): void {
    this.play = play
    this.send({ type: 'stop', contextFrame: Math.round(this.contextFrameOfBeat(play.endRecordBeat)) })
  }

  /** Fades out now. */
  stopNow(): void {
    this.send({ type: 'stop', contextFrame: null })
  }

  /** (Re)schedules the band gains from context time `from` on, without a jump at `from`. */
  applyAutomation(from: number): void {
    if (this.incoming) this.silentUntilIncoming = false
    const points = this.silentUntilIncoming ? SILENT_POINTS : deckAutomationPoints(this.incoming, this.outgoing)
    for (const band of BANDS) this.automation[band].apply(points[band], this.clock.contextTimeOf, from)
  }

  /** The planned gain of a band at a context time: what the automation is doing, for the UI. */
  autoGainAt(band: Band, contextTime: number): number {
    return this.automation[band].valueAt(contextTime)
  }

  /** Record beat of a buffer frame reported by the worklet. */
  recordBeatOfFrame(bufferFrame: number): number {
    return (bufferFrame - this.prepared.beatZeroFrame) / this.prepared.beatFrames
  }

  /** `onReturned` is told once the worklet has handed the audio back and it has been freed. */
  dispose(onReturned?: () => void): void {
    if (this.disposed) return
    this.send({ type: 'dispose' })
    this.disposed = true
    // The worklet's last message hands the audio back; it is freed here and now (see discard.ts).
    const port = this.node.port
    port.onmessage = (event: MessageEvent<DeckReport>) => {
      if (event.data.type !== 'returned') return
      port.onmessage = null
      discardBuffers(event.data.arrays)
      onReturned?.()
    }
    try {
      this.node.disconnect()
    } catch {
      /* already disconnected */
    }
    this.graph.dispose()
  }
}
