/**
 * AudioWorkletProcessor 'selector-deck': a thin shell around DeckCore. All
 * timing comes from the worklet's own `currentFrame`, so scheduling is exact
 * to the sample whatever the main thread is doing.
 */
import { deckSourceArrays, deckSourceBuffers, deckSourceFrames, type DeckSource } from '@dsp/deckSource'
import { DeckCore } from './deckCore'
import { DECK_PROCESSOR_NAME, DECK_STATE_HZ, type DeckCommand, type DeckReport } from './deckProtocol'

// AudioWorkletGlobalScope is not part of the DOM typings the renderer is compiled against.
declare const currentFrame: number
declare const sampleRate: number
declare function registerProcessor(name: string, processor: new () => WorkletProcessorBase): void
interface WorkletProcessorBase {
  readonly port: MessagePort
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}
declare const AudioWorkletProcessor: { new (): { readonly port: MessagePort } }

class DeckProcessor extends AudioWorkletProcessor implements WorkletProcessorBase {
  private readonly core = new DeckCore(sampleRate)
  private readonly reportEvery = Math.max(1, Math.round(sampleRate / DECK_STATE_HZ / 128))
  private blocks = 0
  private alive = true
  private loaded = false
  private endedSent = false
  private scratch = new Float32Array(128)
  /** The audio (source and plan) as it was handed over, kept to be handed back on `dispose`. */
  private source: DeckSource | null = null

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<DeckCommand>) => this.handle(event.data)
  }

  private send(report: DeckReport): void {
    this.port.postMessage(report)
  }

  private handle(command: DeckCommand): void {
    switch (command.type) {
      case 'load':
        this.core.load(command.source, command.sampleRate, command.beatFrames)
        this.source = command.source
        this.loaded = true
        this.endedSent = false
        this.send({ type: 'loaded', frames: deckSourceFrames(command.source) })
        break
      case 'start':
        this.core.start(command.contextFrame, command.bufferFrame)
        this.endedSent = false
        break
      case 'seek':
        this.core.seek(command.contextFrame, command.bufferFrame)
        this.endedSent = false
        break
      case 'stop':
        if (command.contextFrame === null) this.core.stopNow()
        else this.core.stop(command.contextFrame)
        break
      case 'cancelStop':
        this.core.stop(null)
        this.endedSent = false
        break
      case 'pitch':
        this.core.setPitch(command.rate)
        break
      case 'brake':
        this.core.setBrake(command.on, command.seconds)
        break
      case 'scratchStart':
        this.core.scratchStart()
        break
      case 'scratchMove':
        this.core.scratchMove(command.frames)
        break
      case 'scratchEnd':
        this.core.scratchEnd()
        break
      case 'loop':
        this.core.setLoopRoll(command.beats)
        break
      case 'sync':
        this.send({ type: 'synced', id: command.id })
        break
      case 'dispose':
        this.alive = false
        this.core.load(null, sampleRate, 0)
        this.port.onmessage = null
        // The audio goes back to the page, which can free it at once. Left here it would wait for this scope's
        // garbage collector, which has little reason to run: a rerolled seven-minute deck is 80 MB even as Int16.
        {
          const source = this.source
          this.source = null
          const buffers = source ? deckSourceBuffers(source) : []
          if (source && buffers.length > 0) this.port.postMessage({ type: 'returned', arrays: deckSourceArrays(source) } satisfies DeckReport, buffers)
        }
        break
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (!this.alive) return false
    const output = outputs[0]
    const left = output?.[0]
    if (!left) return true
    let right = output[1]
    if (!right) {
      if (this.scratch.length !== left.length) this.scratch = new Float32Array(left.length)
      right = this.scratch
    }
    this.core.process(left, right, currentFrame)
    if (this.loaded && ++this.blocks >= this.reportEvery) {
      this.blocks = 0
      const state = this.core.getState()
      this.send({ type: 'state', state })
      if (state.ended && !this.endedSent) {
        this.endedSent = true
        this.send({ type: 'ended', frame: state.frame })
      }
    }
    return true
  }
}

registerProcessor(DECK_PROCESSOR_NAME, DeckProcessor)
