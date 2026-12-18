/**
 * Pre-rendering of a record for the mix (README 9a): for the part of it that
 * can be heard, the stretcher decides once, offline, how it reaches the
 * session tempo. After that one record beat is exactly one master beat and a
 * deck only has to be started on the right sample.
 *
 * Since #16 step 6b a prepared deck is the source window (Int16) and the
 * stretch plan, a `DeckSource`; the deck's worklet synthesises the stretched
 * record from them as it plays. Its "buffer frames" are frames of that
 * virtual stretched record, so everything here is as it was.
 */
import { LATE_RUNWAY_BEATS, audioEndRecordBeat, playableEndRecordBeat } from '@core/timeline'
import { deckSourceBytes, type DeckSource, type DeckSourceFormat } from '@dsp/deckSource'
import { resampleWindow } from '@dsp/resample'
import { frameSpan } from '@dsp/span'
import type { BeatGrid, Play, RecordId, SelectorRecord } from '@shared/types'

export { LATE_RUNWAY_BEATS }

/** Audio kept ahead of the first heard beat: room for the deck's fade-in and the stretcher's transient guard. */
export const LEAD_IN_BEATS = 0.25
/**
 * Audio kept after the last beat a play can be heard on (its window end): room for the deck's stop fade
 * (DECK_FADE_SEC), the 4-point read either side of the last frame, and the stretcher's frames at the very end of its
 * input, so that what is heard up to the window end is exactly what the whole record would have given.
 */
export const LEAD_OUT_BEATS = 1

/** What of a play decides which part of the record is prepared: where it starts, and its prime structure (where it can end). */
export type PlaySpan = Pick<Play, 'startRecordBeat' | 'prime'>

/**
 * Record beat the prepared audio of a play ends on, or undefined when it runs to the end of the audio. Only a
 * record with a labelled Drop after its Postprime Break and more than the late runway of audio after that Drop is
 * cut short; everything else is prepared to the end exactly as before (#16, step 3).
 */
export function windowEndRecordBeat(play: Pick<Play, 'prime'>): number | undefined {
  const end = playableEndRecordBeat(play)
  return end < audioEndRecordBeat(play) ? end : undefined
}

export interface PreparedDeck {
  /** Cache identity: record, analysis, tempo and span. */
  key: string
  recordId: RecordId
  /**
   * The audio: the source window (one or two channels at `sampleRate`) and the plan that stretches it to exactly the
   * session tempo. Its virtual length (`plan.outLength`) is the length the stretched buffer used to have.
   */
  source: DeckSource
  /** The record's frame (at `sampleRate`) the source window starts on. */
  firstSourceFrame: number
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
  /**
   * Source frame the span ends before (exclusive): nothing after it can be heard. Clamped to the audio when its
   * length is given to `stretchSpan` (as `cutForStretch` does); otherwise Infinity when there is no window end.
   */
  endFrame: number
  /** Output duration / input duration. */
  ratio: number
  beatFrames: number
  beatZeroFrame: number
}

/**
 * Where to cut the source and how the stretched result maps to beats. The span
 * starts a little before `startRecordBeat` and ends a little after
 * `endRecordBeat` (the last beat that can be heard, see `windowEndRecordBeat`),
 * or at the end of the audio (`frames`) when there is no such beat or it lies
 * beyond. The end never moves the start or the beat mapping, so a deck cut
 * short plays every beat it holds exactly where the whole record would.
 */
export function stretchSpan(
  grid: BeatGrid,
  startRecordBeat: number,
  targetBpm: number,
  sampleRate: number,
  endRecordBeat?: number,
  frames = Number.POSITIVE_INFINITY,
): StretchSpan {
  if (!(grid.bpm > 0) || !(targetBpm > 0)) throw new Error(`Cannot stretch from ${grid.bpm} BPM to ${targetBpm} BPM.`)
  const ratio = grid.bpm / targetBpm
  const { fromSec, toSec } = spanSeconds(grid, startRecordBeat, endRecordBeat)
  // Never before the start: an end at or before it leaves an empty span, which the caller refuses.
  const { start: startFrame, end: endFrame } = frameSpan(fromSec, toSec, sampleRate, frames)
  return {
    startFrame,
    endFrame,
    ratio,
    beatFrames: (60 / targetBpm) * sampleRate,
    // The stretcher maps source frame i of the span to i * ratio.
    beatZeroFrame: (grid.firstBeatSec * sampleRate - startFrame) * ratio,
  }
}

/**
 * The span of `stretchSpan` in seconds of the record, before any sample rate is known: what a windowed decode is
 * asked for (the deck worker turns it into frames with the file's own rate and `frameSpan`, as `stretchSpan` does).
 * `toSec` is Infinity when there is no window end.
 */
export function spanSeconds(grid: Pick<BeatGrid, 'bpm' | 'firstBeatSec'>, startRecordBeat: number, endRecordBeat?: number): { fromSec: number; toSec: number } {
  return {
    fromSec: grid.firstBeatSec + ((startRecordBeat - LEAD_IN_BEATS) * 60) / grid.bpm,
    toSec: endRecordBeat === undefined ? Number.POSITIVE_INFINITY : grid.firstBeatSec + ((endRecordBeat + LEAD_OUT_BEATS) * 60) / grid.bpm,
  }
}

/** The seconds of a record a play needs decoded: its stretch span (see `spanSeconds`), with the window end of step 3. */
export function playSpanSeconds(record: SelectorRecord, play: PlaySpan): { fromSec: number; toSec: number } | null {
  const grid = record.prep.grid
  if (!grid || !(grid.bpm > 0)) return null
  return spanSeconds(grid, play.startRecordBeat, windowEndRecordBeat(play))
}

/**
 * Seconds read on either side of a play's span for a WAV or AIFF window: the rate converter (`atDeckRate`) needs 16
 * input frames past each end of the span, which this covers at any rate up to 320 kHz.
 */
export const CONVERSION_MARGIN_SEC = 0.05

/** A play's span widened by `CONVERSION_MARGIN_SEC` on both sides, for a window read by range. */
export function windowForConversion(window: { fromSec: number; toSec: number }): { fromSec: number; toSec: number } {
  return { fromSec: Math.max(0, window.fromSec - CONVERSION_MARGIN_SEC), toSec: window.toSec + CONVERSION_MARGIN_SEC }
}

/**
 * Decoded audio at the deck's rate (the device's), converted once with Chromium-quality filtering (@dsp/resample) if
 * it is at another (#23 for 0.1.3): a WAV or AIFF read by the app's own decoders, or an MP3 streamed at the file's
 * rate. The deck then plays it frame for frame, as it always played Chromium's decodes, instead of converting with its
 * 4-point interpolator. The result's arrays are new and its own (`owned`); the input is left as it was.
 */
export function atDeckRate<T extends DecodedForStretch & { owned?: boolean }>(audio: T, deckRate: number): T {
  if (!(deckRate > 0) || audio.sampleRate === deckRate || audio.channels.length === 0) return audio
  const startFrame = audio.startFrame ?? 0
  const held = Math.min(...audio.channels.slice(0, 2).map((channel) => channel.length))
  const converted = resampleWindow({ channels: audio.channels.slice(0, 2), sampleRate: audio.sampleRate, startFrame, totalFrames: audio.totalFrames ?? startFrame + held }, deckRate)
  return { ...audio, channels: converted.channels, sampleRate: deckRate, startFrame: converted.startFrame, totalFrames: converted.totalFrames, owned: true }
}

/** Buffer frame (fractional) of a record beat in a prepared deck. */
export function bufferFrameOfBeat(prepared: Pick<PreparedDeck, 'beatZeroFrame' | 'beatFrames'>, recordBeat: number): number {
  return prepared.beatZeroFrame + recordBeat * prepared.beatFrames
}

/**
 * Cache identity of a prepared deck: record, analysis, audio file, tempo and span (start and window end). The window
 * end comes from the play's prime structure only, never from where the plan currently ends the play, so the key
 * stays the same when a transition is re-timed or edited (`setPlayEnd`) and a deck is never prepared twice for it.
 */
export function prepareKey(record: Pick<SelectorRecord, 'id' | 'analysisKey' | 'audio'>, play: PlaySpan, targetBpm: number): string {
  const end = windowEndRecordBeat(play)
  // importedAt distinguishes a replaced audio file even before it has been analysed again.
  return [record.id, record.analysisKey ?? '', record.audio?.importedAt ?? '', targetBpm.toFixed(4), play.startRecordBeat, end ?? 'end'].join('|')
}

export interface PrepareInput {
  record: SelectorRecord
  play: PlaySpan
  targetBpm: number
  audio: { channels: readonly Float32Array[]; sampleRate: number }
  /** Plans the stretch and makes the deck source (`buildDeckSource`); it may take ownership of (detach) the arrays it is given. */
  build: (channels: Float32Array[], sampleRate: number, ratio: number, format: DeckSourceFormat) => Promise<DeckSource>
  /** 'int16' (the default, what the app plays) or 'float32' (the reference). */
  format?: DeckSourceFormat
}

/** Decoded audio of a record: the whole of it, or (with `startFrame`) a window of it. */
export interface DecodedForStretch {
  channels: readonly Float32Array[]
  sampleRate: number
  /** The record's frame that `channels[c][0]` is; 0 (the default) for the whole record. */
  startFrame?: number
  /** Frames in the whole record; by default `startFrame` + the frames held. */
  totalFrames?: number
}

/** The part of a record a play can be heard in, cut out of the decoded audio and ready for the stretcher. */
export interface CutForStretch {
  span: StretchSpan
  /** Arrays the caller owns: the stretcher may take (detach) them. */
  channels: Float32Array[]
  /** Leading frames of `channels` that are before the span and must be left out of the stretch. */
  skipFrames: number
  /** Frames of `channels` from `skipFrames` on that make up the span; whatever follows them is never heard. */
  frames: number
  sampleRate: number
}

/**
 * The span to stretch, out of the decoded audio.
 *
 * By default it is copied out, so the result does not refer to `audio` (which
 * may be shared, or a view the decoder owns). With `take` the decoded arrays
 * themselves are handed on, with the frames to skip and the frames to keep: for
 * audio that was decoded for this deck alone, which saves holding a seven-minute
 * record twice (160 MB each) for the moment between the copy and the release.
 * The stretcher's worker then lets go of everything outside the span before it
 * starts (see `takeSpan` in @dsp/span).
 */
export function cutForStretch(
  record: SelectorRecord,
  play: PlaySpan,
  targetBpm: number,
  audio: DecodedForStretch,
  options: { take?: boolean } = {},
): CutForStretch {
  const grid = record.prep.grid
  if (!grid) throw new Error(`"${record.title}" has no beat grid, so it cannot be brought to the session tempo.`)
  if (audio.channels.length === 0 || audio.channels[0].length === 0) throw new Error(`"${record.title}" has no audio to play.`)
  const held = Math.min(...audio.channels.slice(0, 2).map((channel) => channel.length))
  // A window decoded on its own (by range for WAV/AIFF, step 4; by the streaming decoder, step 5) starts at a frame of
  // the file other than 0; the span is found in the file's frames, exactly as for the whole record, and then in the window's.
  const offset = audio.startFrame ?? 0
  const length = audio.totalFrames ?? offset + held
  const span = stretchSpan(grid, play.startRecordBeat, targetBpm, audio.sampleRate, windowEndRecordBeat(play), length)
  if (span.startFrame >= length || span.endFrame <= span.startFrame) {
    throw new Error(`"${record.title}" starts at beat ${play.startRecordBeat}, which is past the end of its audio.`)
  }
  if (span.startFrame < offset || span.endFrame > offset + held) {
    // Never silently shift a record: a window that does not hold its span is refused, not stretched from elsewhere.
    throw new Error(`The decoded window of "${record.title}" (frames ${offset}–${offset + held}) does not hold its span (frames ${span.startFrame}–${span.endFrame}).`)
  }
  const frames = span.endFrame - span.startFrame
  const skipFrames = span.startFrame - offset
  if (options.take) return { span, channels: audio.channels.slice(0, 2), skipFrames, frames, sampleRate: audio.sampleRate }
  // Copies: the decoded audio may be shared (and may be a view the decoder owns), while the stretcher takes what it is given.
  const channels = audio.channels.slice(0, 2).map((channel) => channel.slice(skipFrames, skipFrames + frames))
  return { span, channels, skipFrames: 0, frames, sampleRate: audio.sampleRate }
}

/**
 * The part of the record a play can be heard in, in seconds: what the streaming decoder needs to decode for it.
 * A little wider than the span (`stretchSpan` rounds to frames at a rate this does not know yet), so the span cut
 * from it afterwards is exactly the one a whole decode would give. `toSec` is absent when the span runs to the end.
 */
export function decodeWindowFor(record: Pick<SelectorRecord, 'prep'>, play: PlaySpan): { fromSec: number; toSec?: number } | null {
  const grid = record.prep.grid
  if (!grid || !(grid.bpm > 0)) return null
  const margin = 0.05
  const fromSec = Math.max(0, grid.firstBeatSec + ((play.startRecordBeat - LEAD_IN_BEATS) * 60) / grid.bpm - margin)
  const end = windowEndRecordBeat(play)
  if (end === undefined) return { fromSec }
  return { fromSec, toSec: grid.firstBeatSec + ((end + LEAD_OUT_BEATS) * 60) / grid.bpm + margin }
}

export function finishPreparedDeck(
  record: SelectorRecord,
  play: PlaySpan,
  targetBpm: number,
  cut: Pick<CutForStretch, 'span' | 'sampleRate'>,
  source: DeckSource,
): PreparedDeck {
  const expected = Math.round((cut.span.endFrame - cut.span.startFrame) * cut.span.ratio)
  if (Number.isFinite(cut.span.endFrame) && source.plan.outLength !== expected) {
    // A plan made for another span would put every beat in the wrong place without any other sign.
    throw new Error(`The prepared audio of "${record.title}" is ${source.plan.outLength} frames, its span ${expected}.`)
  }
  return {
    key: prepareKey(record, play, targetBpm),
    recordId: record.id,
    source,
    firstSourceFrame: cut.span.startFrame,
    sampleRate: cut.sampleRate,
    targetBpm,
    beatFrames: cut.span.beatFrames,
    beatZeroFrame: cut.span.beatZeroFrame,
    bytes: deckSourceBytes(source),
  }
}

export async function prepareDeckBuffer(input: PrepareInput): Promise<PreparedDeck> {
  const { record, play, targetBpm } = input
  const cut = cutForStretch(record, play, targetBpm, input.audio)
  const source = await input.build(cut.channels, cut.sampleRate, cut.span.ratio, input.format ?? 'int16')
  return finishPreparedDeck(record, play, targetBpm, cut, source)
}
