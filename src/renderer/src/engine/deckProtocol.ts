/** Messages between the main thread and the 'selector-deck' AudioWorkletProcessor. */
import type { DeckCoreState } from './deckCore'

export const DECK_PROCESSOR_NAME = 'selector-deck'
/** State reports per second while the deck is loaded. */
export const DECK_STATE_HZ = 30

export type DeckCommand =
  /** `channels` are transferred; `beatFrames` is the length of one beat in buffer frames. */
  | { type: 'load'; channels: Float32Array[]; sampleRate: number; beatFrames: number }
  /** Buffer frame `bufferFrame` sounds on context frame `contextFrame`. */
  | { type: 'start'; contextFrame: number; bufferFrame: number }
  /** Silent from `contextFrame` on; null fades out now. */
  | { type: 'stop'; contextFrame: number | null }
  | { type: 'cancelStop' }
  | { type: 'pitch'; rate: number | null }
  | { type: 'brake'; on: boolean; seconds?: number }
  | { type: 'scratchStart' }
  | { type: 'scratchMove'; frames: number }
  | { type: 'scratchEnd' }
  | { type: 'loop'; beats: number | null }
  /** Answered with `synced` once every earlier command has been handled. */
  | { type: 'sync'; id: number }
  /** Gives the audio back (`returned`) and lets the processor be collected. */
  | { type: 'dispose' }

export type DeckReport =
  | { type: 'loaded'; frames: number }
  | { type: 'state'; state: DeckCoreState }
  | { type: 'ended'; frame: number }
  | { type: 'synced'; id: number }
  /** Answer to `dispose`: the audio comes back (transferred) so the page can free it at once. */
  | { type: 'returned'; channels: Float32Array[] }
