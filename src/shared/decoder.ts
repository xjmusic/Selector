/**
 * The decode helper (issue #16, step 4b): every `decodeAudioData` of the app runs in a short-lived hidden window of
 * its own (src/main/deckBuilder.ts, src/renderer/decoder/), never in the app window's renderer. Chromium's decoder
 * adds 0.5–1.1 GB for a ten-minute record for a second or two (benchmarks/memory/), and that spike, landing in the
 * renderer that plays the set, was every peak step 1–3 measured. In a process of its own it is handed back to the OS
 * when the process ends, and a file that crashes or hangs the decoder takes only that process down.
 *
 * What crosses where:
 *
 *   app renderer ──`decoder.run(jobId, job)`──> main: queues the job, starts a helper, gates it on free memory
 *   main ──MessageChannelMain──> one port to the helper (with the job), one to the app renderer (DECODER_PORT_CHANNEL)
 *   helper ──port──> app renderer: progress, then the result, its buffers transferred; the renderer acknowledges
 *   helper ──`done`──> main, which destroys the helper and answers the `run` call
 *
 * Types only, shared by the three: no Electron, no DOM.
 */
import type { DeckSource, DeckSourceFormat } from '../dsp/deckSource'
import type { Play, SelectorRecord } from './types'

/** Who asks; the deck goes first (as at the renderer's heavy-audio slot, engine/memoryBudget.ts). */
export type DecoderPriority = 'deck' | 'audition' | 'analysis'

/** Facts the main process gates a helper's launch on (its predicted spike). All optional: unknown is assumed large. */
export interface DecoderJobFacts {
  /** 'mp3', 'm4a', 'wav', … as the library knows it (`RecordAudio.format`). */
  format?: string
  sizeBytes?: number
  durationSec?: number
}

interface DecoderJobBase {
  recordId: string
  /** Distinguishes a replaced audio file (`RecordAudio.importedAt`), as `audioUrl` does. */
  cacheBust?: string
  /** What the record is called in an error message. */
  title?: string
  /**
   * The rate the platform decoder decodes at: the app's audio context rate, carried by every job rather than read
   * by the helper, so a device-rate change while a job runs can never produce audio at the wrong rate. WAV and AIFF
   * decode at the file's own rate, exactly as in the renderer (src/renderer/src/audio/decode.ts).
   */
  contextRate: number
  priority: DecoderPriority
  facts?: DecoderJobFacts
}

/** Decode the whole record: Prepare's audition and the analysis. */
export interface DecodeJob extends DecoderJobBase {
  kind: 'decode'
  /**
   * 'int16': answer with an Int16 copy (`decodedInt16`) instead of the Float32 record, at half the size: what
   * Prepare's audition plays and draws (#16 step 6b). The analysis needs Float32 and leaves it out.
   */
  as?: 'float32' | 'int16'
  /**
   * Only this part of the record is needed (Float32 only): honoured by the streaming decoder, which then decodes
   * only it and says where it starts (`startFrame`, `totalFrames`). Every other decoder answers with the whole record.
   */
  window?: { fromSec: number; toSec?: number }
}

/**
 * Decode, cut the play's span (`cutForStretch`) and plan its stretch to the session tempo: a deck source (the window,
 * Int16 by default, and the plan), ready to schedule (#16 step 6b).
 */
export interface PrepareJob extends DecoderJobBase {
  kind: 'prepare'
  record: SelectorRecord
  play: Pick<Play, 'startRecordBeat' | 'prime'>
  targetBpm: number
  /** The source's samples: 'int16' (default) or 'float32' (the reference the null test compares against). */
  format?: DeckSourceFormat
}

export type DecoderJob = DecodeJob | PrepareJob

/** Where a job is: the helper says so as it goes (the engine's memory snapshot shows it). */
export type DecoderStage = 'decoding' | 'stretching'

/** Decoded audio as Int16 (`quantizeToInt16`): one scale per block of INT16_BLOCK frames, shared by the channels. */
export interface DecodedInt16 {
  pcm: Int16Array[]
  scales: Float32Array
}

/** The span of a prepared deck, as `stretchSpan` gives it: all the renderer needs to finish the deck. */
export interface PreparedSpan {
  startFrame: number
  endFrame: number
  ratio: number
  beatFrames: number
  beatZeroFrame: number
}

/**
 * Which decoder read the file (issue #16, step 5), and, when the streaming decoder refused a file of a format it
 * takes, why it went to Chromium's whole-file decoder instead: the app window remembers that record as a platform
 * decode for its audio-memory budget, and the session log says so.
 */
export interface DecoderOrigin {
  decoder?: 'stream' | 'pcm' | 'platform'
  fallback?: string
}

/** Helper → app renderer, over the job's port. */
export type DecoderMessage =
  | { type: 'progress'; stage: DecoderStage; fraction: number }
  | ({ type: 'decoded'; channels: Float32Array[]; sampleRate: number; durationSec: number; startFrame?: number; totalFrames?: number } & DecoderOrigin)
  | ({ type: 'decodedInt16'; audio: DecodedInt16; sampleRate: number; durationSec: number; peak: number } & DecoderOrigin)
  | ({ type: 'prepared'; source: DeckSource; sampleRate: number; span: PreparedSpan; decodedFrames: number } & DecoderOrigin)
  | { type: 'error'; message: string }

/** App renderer → helper, over the job's port: the result arrived, the helper may go. */
export type DecoderReply = { type: 'ack' }

/** How a `decoder.run` call ended, answered by the main process once the helper is gone. */
export type DecoderRunResult =
  | { ok: true; pid: number | null }
  /**
   * `unavailable`: no helper could be started at all (its page or preload failed to load): the caller may decode in
   * its own renderer instead, which is logged. Anything else (the helper crashed, hung, or the job was cancelled)
   * is an error for the caller: a file that crashes the decoder must not get a second chance in the app's renderer.
   */
  | { ok: false; error: string; unavailable?: boolean; cancelled?: boolean; pid?: number | null }

/** Main → app renderer: the port of a job (`event.ports[0]`), with the job's id as the message. */
export const DECODER_PORT_CHANNEL = 'selector:decoder-port'
/** Main → helper: a job (`event.ports[0]` is its port to the app renderer). */
export const DECODER_JOB_CHANNEL = 'selector:decoder-job'
/** Helper → main: the job is over (the app renderer acknowledged the result, or the helper reported an error). */
export const DECODER_DONE_CHANNEL = 'selector:decoder-done'
/** Helper → main: the page is loaded and listening for its job. */
export const DECODER_READY_CHANNEL = 'selector:decoder-ready'

/** What the preload forwards to the page's own world with a job's port: `{ [DECODER_PORT_KEY]: jobId }`. */
export const DECODER_PORT_KEY = 'selectorDecoderPort'
/** What the helper's preload forwards to its page with the job's port: `{ [DECODER_JOB_KEY]: job }`. */
export const DECODER_JOB_KEY = 'selectorDecoderJob'

/** Job ids are made by the renderer; the main process only accepts ones of this shape. */
export const DECODER_JOB_ID = /^[A-Za-z0-9:_-]{1,64}$/
