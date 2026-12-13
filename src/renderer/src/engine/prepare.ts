/**
 * Pre-rendering of a record for the mix (README 9a): the part of it that can
 * be heard is time-stretched once, offline, to the session tempo. After that
 * one record beat is exactly one master beat and a deck only has to be started
 * on the right sample.
 */
import type { BeatGrid, Play, RecordId, SelectorRecord } from '@shared/types'

/** Audio kept ahead of the first heard beat: room for the deck's fade-in and the stretcher's transient guard. */
export const LEAD_IN_BEATS = 0.25

export interface PreparedDeck {
  /** Cache identity: record, analysis, tempo and span. */
  key: string
  recordId: RecordId
  /** Stretched audio, one or two channels, at `sampleRate`. Exactly at the session tempo. */
  channels: Float32Array[]
  sampleRate: number
  targetBpm: number
  /** Length of one beat in buffer frames. */
  beatFrames: number
  /** Buffer frame (fractional) on which record beat 0 falls; negative when the span starts later. */
  beatZeroFrame: number
  bytes: number
}

export interface StretchSpan {
  /** First source frame of the span. */
  startFrame: number
  /** Output duration / input duration. */
  ratio: number
  beatFrames: number
  beatZeroFrame: number
}

/**
 * Where to cut the source and how the stretched result maps to beats. The span
 * starts a little before `startRecordBeat` and runs to the end of the audio.
 */
export function stretchSpan(grid: BeatGrid, startRecordBeat: number, targetBpm: number, sampleRate: number): StretchSpan {
  if (!(grid.bpm > 0) || !(targetBpm > 0)) throw new Error(`Cannot stretch from ${grid.bpm} BPM to ${targetBpm} BPM.`)
  const ratio = grid.bpm / targetBpm
  const leadSec = grid.firstBeatSec + ((startRecordBeat - LEAD_IN_BEATS) * 60) / grid.bpm
  const startFrame = Math.max(0, Math.floor(leadSec * sampleRate))
  return {
    startFrame,
    ratio,
    beatFrames: (60 / targetBpm) * sampleRate,
    // The stretcher maps source frame i of the span to i * ratio.
    beatZeroFrame: (grid.firstBeatSec * sampleRate - startFrame) * ratio,
  }
}

/** Buffer frame (fractional) of a record beat in a prepared deck. */
export function bufferFrameOfBeat(prepared: Pick<PreparedDeck, 'beatZeroFrame' | 'beatFrames'>, recordBeat: number): number {
  return prepared.beatZeroFrame + recordBeat * prepared.beatFrames
}

export function prepareKey(record: Pick<SelectorRecord, 'id' | 'analysisKey' | 'audio'>, startRecordBeat: number, targetBpm: number): string {
  // importedAt distinguishes a replaced audio file even before it has been analysed again.
  return [record.id, record.analysisKey ?? '', record.audio?.importedAt ?? '', targetBpm.toFixed(4), startRecordBeat].join('|')
}

export interface PrepareInput {
  record: SelectorRecord
  play: Pick<Play, 'startRecordBeat'>
  targetBpm: number
  audio: { channels: readonly Float32Array[]; sampleRate: number }
  /** The stretcher; it may take ownership of (detach) the arrays it is given. */
  stretch: (channels: Float32Array[], sampleRate: number, ratio: number) => Promise<Float32Array[]>
}

export async function prepareDeckBuffer(input: PrepareInput): Promise<PreparedDeck> {
  const { record, play, targetBpm, audio } = input
  const grid = record.prep.grid
  if (!grid) throw new Error(`"${record.title}" has no beat grid, so it cannot be brought to the session tempo.`)
  if (audio.channels.length === 0 || audio.channels[0].length === 0) throw new Error(`"${record.title}" has no audio to play.`)
  const span = stretchSpan(grid, play.startRecordBeat, targetBpm, audio.sampleRate)
  if (span.startFrame >= audio.channels[0].length) {
    throw new Error(`"${record.title}" starts at beat ${play.startRecordBeat}, which is past the end of its audio.`)
  }
  // Copies: the decoded audio may be shared (and may be a view the decoder owns), while the stretcher takes what it is given.
  const cut = audio.channels.slice(0, 2).map((channel) => channel.slice(span.startFrame))
  const channels = await input.stretch(cut, audio.sampleRate, span.ratio)
  return {
    key: prepareKey(record, play.startRecordBeat, targetBpm),
    recordId: record.id,
    channels,
    sampleRate: audio.sampleRate,
    targetBpm,
    beatFrames: span.beatFrames,
    beatZeroFrame: span.beatZeroFrame,
    bytes: channels.reduce((total, channel) => total + channel.byteLength, 0),
  }
}
