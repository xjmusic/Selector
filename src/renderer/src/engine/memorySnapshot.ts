import type { DeckSourceFormat } from '@dsp/deckSource'

/**
 * What the engine's memory snapshot reports (`MixEngine.memorySnapshot`), apart from the engine so the arithmetic can
 * be tested without an AudioContext. Debug only: scripts/verify-memory.mjs reads it through the memory probe.
 */

/** A preparation in flight as `memorySnapshot` reports it. */
export interface PreparationMemory {
  recordId: string
  title: string
  format: string
  /**
   * Waiting for the one preparation at a time; reading and decoding the file; planning the stretch and quantising the
   * window (#16 step 6b: 'stretching' is kept as the name of that stage, which no longer makes stretched audio).
   */
  stage: 'queued' | 'decoding' | 'stretching'
  /** Size of the audio file, all of which is read into the renderer before decoding. */
  fileBytes: number
  /** The decoded record, once decoded: what the stretcher is given (it is in the deck worker while stretching). */
  decodedBytes: number
  /**
   * Decoded and stretched in a decode helper (issue #16, step 4b): the file and the decoded record are in that
   * process, not this one, so `fileBytes` and `decodedBytes` stay 0.
   */
  inHelper?: boolean
}

/**
 * The audio the engine holds, by owner: a debug-only breakdown for the memory measurements
 * (scripts/verify-memory.mjs). Bytes are of the arrays only (since #16 step 6b a deck's source window, its scales and
 * its stretch plan; the block cache a deck synthesises into is 12 KB and not counted); Chromium's own working memory
 * (the platform decoder's in particular) and the planner's scratch arrays are not visible from here.
 */
export interface EngineMemorySnapshot {
  /** Deck sources on the main thread not yet on a deck: `waiting` = a play waits for it, else a spare kept for a reroll back. */
  prepared: { recordId: string; bytes: number; waiting: boolean; format?: DeckSourceFormat }[]
  /** Audio on the AudioWorklet: decks that play or are scheduled, and released decks whose audio has not come back yet. */
  decks: { recordId: string; bytes: number; state: 'scheduled' | 'audible' | 'ended' | 'releasing'; format?: DeckSourceFormat }[]
  preparing: PreparationMemory[]
  /** Two or more decks audible at once: a transition is being played. */
  blend: boolean
  totals: { preparedBytes: number; deckBytes: number; preparingBytes: number }
}

/** The totals of a snapshot's parts; what `preparing` counts is its file bytes plus its decoded record. */
export function engineMemoryTotals(parts: Pick<EngineMemorySnapshot, 'prepared' | 'decks' | 'preparing'>): EngineMemorySnapshot['totals'] {
  const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
  return {
    preparedBytes: sum(parts.prepared.map((entry) => entry.bytes)),
    deckBytes: sum(parts.decks.map((deck) => deck.bytes)),
    preparingBytes: sum(parts.preparing.map((job) => job.fileBytes + job.decodedBytes)),
  }
}
