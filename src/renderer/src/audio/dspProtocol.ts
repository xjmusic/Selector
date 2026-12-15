/** Messages between dspClient.ts and dsp.worker.ts. */
import type { AnalysisStage, AnalyzeResult } from '@dsp/analyze'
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
  | { op: 'synth'; options: SynthOptions; wav: boolean }
  | { op: 'decode'; bytes: ArrayBuffer; format: 'wav' | 'aiff' }
  /**
   * Streaming decode with WebCodecs of the record between `fromSec` and `toSec` (default: all of it), for a format
   * with a demuxer in src/dsp/demux (issue #16, step 5). A file the demuxer or the decoder refuses comes back as it
   * went in, for the slow path.
   */
  | { op: 'decodeWindow'; bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number }
  /** Which WebCodecs audio codecs this worker can decode (`AudioDecoder.isConfigSupported`); null without AudioDecoder. */
  | { op: 'codecSupport'; codecs: string[] }

/** A synthesized track, optionally with its WAV encoding (16-bit PCM). */
export type SynthResult = SynthTrack & { wav?: ArrayBuffer }

/** PCM decoded from a WAV or AIFF file, at the file's own sample rate. */
export interface DecodeResult {
  channels: Float32Array[]
  sampleRate: number
}

/** What `decodeWindow` gives back: the window, or the file itself when it has to be decoded the slow way. */
export type DecodeWindowResult =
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
  codecSupport: CodecSupport
  analyze: AnalyzeResult
  refresh: RecordAnalysis
  phase: GridSuggestion
  stretch: Float32Array[]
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
