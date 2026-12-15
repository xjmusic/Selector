/** Messages between dspClient.ts and dsp.worker.ts. */
import type { AnalysisStage, AnalyzeResult } from '@dsp/analyze'
import type { DeckSource, DeckSourceFormat } from '@dsp/deckSource'
import type { SynthOptions, SynthTrack } from '@dsp/synth'
import type { AudioFormat, BeatGrid, GridSuggestion, RecordAnalysis, RecordId } from '@shared/types'

export type DspJob =
  | { op: 'analyze'; recordId: RecordId; channels: Float32Array[]; sampleRate: number; grid?: BeatGrid; hintBpm?: number }
  /** The phase of a known tempo: where the beats fall when the BPM is what the human says. */
  | { op: 'phase'; channels: Float32Array[]; sampleRate: number; bpm: number }
  | { op: 'refresh'; analysis: RecordAnalysis; channels: Float32Array[]; sampleRate: number; grid: BeatGrid }
  /**
   * `skipFrames`: leading frames of `channels` that are not part of what is stretched (the record before the play
   * starts); `frames`: how many frames from there on are (the rest, after the window end, is never heard).
   */
  | { op: 'stretch'; channels: Float32Array[]; sampleRate: number; ratio: number; skipFrames?: number; frames?: number }
  /**
   * A deck source (#16 step 6b): the stretch plan of the span and the span itself (Int16 unless `format` says
   * 'float32'), cut out of `channels` exactly as `stretch` cuts it.
   */
  | { op: 'deckSource'; channels: Float32Array[]; sampleRate: number; ratio: number; skipFrames?: number; frames?: number; format: DeckSourceFormat }
  | { op: 'synth'; options: SynthOptions; wav: boolean }
  | { op: 'decode'; bytes: ArrayBuffer; format: 'wav' | 'aiff' }
  /**
   * Only a window of a WAV or AIFF file, read by range from `url` (a media-protocol URL) by the worker itself
   * (issue #16, step 4). `fromSec`/`toSec` are turned into frames with the file's own rate by `frameSpan` (@dsp/span),
   * the same arithmetic `stretchSpan` uses, so the window is exactly the span a preparation stretches. `toSec` may be
   * Infinity: to the end of the audio.
   */
  | { op: 'decodeWindow'; url: string; fromSec: number; toSec: number }
  /**
   * Streaming decode with WebCodecs of the record between `fromSec` and `toSec` (default: all of it), for a format
   * with a demuxer in src/dsp/demux (issue #16, step 5). A file the demuxer or the decoder refuses comes back as it
   * went in, for the slow path.
   */
  | { op: 'decodeStream'; bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number }
  /** Which WebCodecs audio codecs this worker can decode (`AudioDecoder.isConfigSupported`); null without AudioDecoder. */
  | { op: 'codecSupport'; codecs: string[] }

/** A synthesized track, optionally with its WAV encoding (16-bit PCM). */
export type SynthResult = SynthTrack & { wav?: ArrayBuffer }

/** PCM decoded from a WAV or AIFF file, at the file's own sample rate. */
export interface DecodeResult {
  channels: Float32Array[]
  sampleRate: number
}

/** A window of a WAV or AIFF file (see the `decodeWindow` job), at the file's own rate, at most two channels. */
export interface DecodeWindowResult extends DecodeResult {
  /** The file's frame that `channels[c][0]` is. */
  startFrame: number
  /** Frames in the whole file. */
  totalFrames: number
  /** Bytes read from the file, header included. */
  bytesRead: number
}

/** What `decodeStream` gives back: the window, or the file itself when it has to be decoded the slow way. */
export type DecodeStreamResult =
  | {
      kind: 'decoded'
      /** One or two channels: record frames `[startFrame, startFrame + length)` at the file's own rate. */
      channels: Float32Array[]
      sampleRate: number
      startFrame: number
      /** Frames in the whole record. */
      totalFrames: number
      /** How the demuxer placed the file on Chromium's timeline (for the log). */
      notes: string[]
    }
  | { kind: 'refused'; reason: string; bytes: ArrayBuffer }

export type CodecSupport = Record<string, boolean> | null

export interface DspResults {
  decode: DecodeResult
  decodeWindow: DecodeWindowResult
  decodeStream: DecodeStreamResult
  codecSupport: CodecSupport
  analyze: AnalyzeResult
  refresh: RecordAnalysis
  phase: GridSuggestion
  stretch: Float32Array[]
  deckSource: DeckSource
  synth: SynthResult
}

export type DspRequest = { id: number; job: DspJob }

export type DspResponse =
  | { id: number; type: 'progress'; fraction: number; stage?: AnalysisStage }
  | { id: number; type: 'result'; result: DspResults[keyof DspResults] }
  | { id: number; type: 'error'; message: string }
  /**
   * Buffers the worker is finished with before its job is (the decoded record outside a stretch's span), handed to
   * the page so that its buffer bin frees them now: detached in the worker they stay held until the worker ends.
   */
  | { id: number; type: 'discard'; buffers: ArrayBuffer[] }
