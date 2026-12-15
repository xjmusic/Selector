/** Messages between the main thread and the 'selector-deck' AudioWorkletProcessor. */
import type { DeckSource } from '@dsp/deckSource'
import type { DeckCoreState } from './deckCore'

export const DECK_PROCESSOR_NAME = 'selector-deck'
/** State reports per second while the deck is loaded. */
export const DECK_STATE_HZ = 30

export type DeckCommand =
  /**
   * The source window and its stretch plan (#16 step 6b), every array transferred; `beatFrames` is the length of one
   * beat in buffer frames (frames of the stretched record the source stands for).
   */
  | { type: 'load'; source: DeckSource; sampleRate: number; beatFrames: number }
  /** Buffer frame `bufferFrame` sounds on context frame `contextFrame`. */
  | { type: 'start'; contextFrame: number; bufferFrame: number }
  /** `start` with a cross-fade from where an audible deck is (Prepare's audition seeking while it plays). */
  | { type: 'seek'; contextFrame: number; bufferFrame: number }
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
  /** `frames`: length of the stretched record (the plan's output). */
  | { type: 'loaded'; frames: number }
  | { type: 'state'; state: DeckCoreState }
  | { type: 'ended'; frame: number }
  | { type: 'synced'; id: number }
  /** Answer to `dispose`: the audio comes back (transferred) so the page can free it at once. */
  | { type: 'returned'; arrays: ArrayBufferView[] }
