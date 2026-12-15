/** Messages between dspClient.ts and dsp.worker.ts. */
import type { AnalysisStage, AnalyzeResult } from '@dsp/analyze'
import type { SynthOptions, SynthTrack } from '@dsp/synth'
import type { BeatGrid, GridSuggestion, RecordAnalysis, RecordId } from '@shared/types'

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

/** A synthesized track, optionally with its WAV encoding (16-bit PCM). */
export type SynthResult = SynthTrack & { wav?: ArrayBuffer }

/** PCM decoded from a WAV or AIFF file, at the file's own sample rate. */
export interface DecodeResult {
  channels: Float32Array[]
  sampleRate: number
}

export interface DspResults {
  decode: DecodeResult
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
