/**
 * One decode helper job (issue #16, step 4b), apart from the window plumbing so it can be tested: exactly what the
 * app window did before this step, in the same order and with the same functions, so the result is the same to the
 * bit (scripts/verify-memory.mjs and the 'decoder-helper' smoke check compare SHA-256 hashes of both paths).
 *
 * - decode: `loadRecordAudioHere` at the job's context rate (the platform decoder; WAV and AIFF by the pure decoders
 *   at the file's rate; MP3 by the streaming decoder, demuxer and WebCodecs, at the file's rate, issue #16 step 5,
 *   with Chromium's decoder for a file it refuses).
 * - decode as Int16 (Prepare's audition, #16 step 6b): the same decode, quantised (`quantizeToInt16`) here, so the
 *   app window receives half the bytes and never holds the Float32 record at all.
 * - prepare: the same decode, `cutForStretch` (span-relative, as today), `takeSpan`, then `buildDeckSource`: the
 *   stretch plan (`planStretch`, made from the Float32 window exactly as `timeStretch` made it) and the window
 *   quantised to Int16 (#16 step 6b). The deck synthesises the stretched record from the two as it plays. A WAV
 *   or AIFF record decodes only the play's window, read by range (step 4, `loadRecordWindow`): exactly the frames
 *   `cutForStretch` would cut from the whole decode, so the deck is the same to the bit, and the helper never holds
 *   the file or the whole record. A window that cannot be read that way falls back to the whole decode. An MP3 record
 *   is streamed for the play's window alone (`decodeWindowFor`, a little wider than the span): the same frames as
 *   the whole decode, so the deck is the same to the bit too.
 */
import { takeSpan } from '@dsp/span'
import { buildDeckSource, deckSourceBuffers } from '@dsp/deckSource'
import { quantizeToInt16 } from '@dsp/pcm16'
import type { DecoderJob, DecoderMessage, DecoderOrigin, DecoderStage, PrepareJob } from '@shared/decoder'
import { streamsFormat } from '@dsp/demux/registry'
import {
  decodePcmInline,
  decodeStreamInline,
  loadRecordAudioHere,
  loadRecordWindow,
  setDecodeSampleRate,
  type DecodeWindow,
  type LoadedAudio,
  type SecondsWindow,
} from '../src/audio/decode'
import { discardBuffers } from '../src/audio/discard'
import { atDeckRate, cutForStretch, decodeWindowFor, playSpanSeconds, windowForConversion } from '../src/engine/prepare'

export interface JobDeps {
  /**
   * Loads the record at the job's rate; the library over `selector-media://` by default. `window`: the part a prepare
   * job's deck can play, which the streaming decoder (MP3) decodes alone; others decode the whole record.
   */
  load?: (job: DecoderJob, window?: DecodeWindow) => Promise<LoadedAudio>
  /**
   * Loads a window of a WAV or AIFF record for a prepare job, at the file's rate; the library by range by default.
   * Null: whole records only.
   */
  loadWindow?: ((job: PrepareJob, window: SecondsWindow) => Promise<LoadedAudio>) | null
  /** Where a window that could not be read is said to fall back to the whole decode; console.warn by default. */
  warn?: (message: string) => void
  progress?: (stage: DecoderStage, fraction: number) => void
}

const defaultLoad = (job: DecoderJob, window?: DecodeWindow): Promise<LoadedAudio> => {
  // The rate is the job's, never this page's guess: a device that changed rate meanwhile cannot shift a deck.
  setDecodeSampleRate(job.contextRate)
  // WebCodecs on this page's own thread, as the pure decoders are: nothing else runs here.
  return loadRecordAudioHere(job.recordId, job.cacheBust, job.title, decodePcmInline, { stream: decodeStreamInline, ...(window ? { window } : {}) })
}

const defaultLoadWindow = (job: PrepareJob, window: SecondsWindow): Promise<LoadedAudio> => loadRecordWindow(job.recordId, window, job.cacheBust, { inline: true })

/**
 * The audio a job starts from: for a WAV or AIFF deck only the play's window read by range, for a deck of a format
 * the streaming decoder takes only the play's window decoded (as MixEngine does in the app window), else the whole
 * record.
 */
async function loadFor(job: DecoderJob, deps: JobDeps): Promise<LoadedAudio> {
  const load = deps.load ?? defaultLoad
  const loadWindow = deps.loadWindow === undefined ? defaultLoadWindow : deps.loadWindow
  if (job.kind === 'prepare' && streamsFormat(job.record.audio?.format)) return load(job, decodeWindowFor(job.record, job.play) ?? undefined)
  if (job.kind === 'decode') return load(job, job.as !== 'int16' && job.window ? job.window : undefined)
  if (!loadWindow) return load(job)
  const format = job.record.audio?.format
  const span = format === 'wav' || format === 'aiff' ? playSpanSeconds(job.record, job.play) : null
  const window = span ? windowForConversion(span) : null
  if (!window) return load(job)
  try {
    return await loadWindow(job, window)
  } catch (error) {
    ;(deps.warn ?? console.warn)(`[decoder] "${job.title}" reads the whole file: ${error instanceof Error ? error.message : String(error)}`)
    return load(job)
  }
}

/** The message that answers `job`, and the buffers to transfer with it. Throws what the decode or stretch threw. */
export async function runDecoderJob(job: DecoderJob, deps: JobDeps = {}): Promise<{ message: DecoderMessage; transfer: ArrayBuffer[] }> {
  const progress = deps.progress ?? (() => undefined)
  progress('decoding', 0)
  const audio = await loadFor(job, deps)
  if (job.kind === 'decode') {
    const channels = audio.channels.slice(0, 2)
    if (job.as === 'int16') {
      const peak = peakOf(channels)
      const { pcm, scales } = quantizeToInt16(channels)
      return {
        message: { type: 'decodedInt16', audio: { pcm, scales }, sampleRate: audio.sampleRate, durationSec: audio.durationSec, peak, ...originOf(audio) },
        transfer: [...pcm.map((c) => c.buffer as ArrayBuffer), scales.buffer as ArrayBuffer],
      }
    }
    return {
      message: {
        type: 'decoded',
        channels,
        sampleRate: audio.sampleRate,
        durationSec: audio.durationSec,
        ...(audio.startFrame !== undefined ? { startFrame: audio.startFrame } : {}),
        ...(audio.totalFrames !== undefined ? { totalFrames: audio.totalFrames } : {}),
        ...originOf(audio),
      },
      transfer: buffersOf(channels),
    }
  }
  const decodedFrames = audio.channels[0]?.length ?? 0
  // At the deck's rate, converted once at Chromium's quality (a WAV, AIFF or streamed MP3 at the file's own rate).
  const atRate = atDeckRate(audio, job.contextRate)
  // The decoded audio at the file's rate is done with: freed now rather than whenever the collector gets to it, so the
  // helper does not hold it next to the stretch (the job's alone, transferred out of nothing).
  if (atRate !== audio) discardBuffers(audio.channels)
  // The decoded record is this job's alone: it is handed to the stretch as it is, which cuts the span out of it.
  const cut = cutForStretch(job.record, job.play, job.targetBpm, atRate, { take: true })
  const input = takeSpan(cut.channels, cut.skipFrames, cut.frames)
  progress('stretching', 0)
  const source = buildDeckSource(input, cut.sampleRate, cut.span.ratio, job.format ?? 'int16', { onProgress: (fraction) => progress('stretching', fraction) })
  const { startFrame, endFrame, ratio, beatFrames, beatZeroFrame } = cut.span
  return {
    message: { type: 'prepared', source, sampleRate: cut.sampleRate, span: { startFrame, endFrame, ratio, beatFrames, beatZeroFrame }, decodedFrames, ...originOf(audio) },
    transfer: deckSourceBuffers(source),
  }
}

/** Which decoder read the file, and why a file of a streamed format was not streamed (`DecoderOrigin`). */
function originOf(audio: LoadedAudio): DecoderOrigin {
  return { ...(audio.decoder ? { decoder: audio.decoder } : {}), ...(audio.fallback ? { fallback: audio.fallback } : {}) }
}

/** Largest absolute sample, for scaling the audition's raw waveform (as the audition measured it before). */
function peakOf(channels: readonly Float32Array[]): number {
  let peak = 0
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const v = channel[i] < 0 ? -channel[i] : channel[i]
      if (v > peak) peak = v
    }
  }
  return peak
}

/** Distinct, transferable buffers behind the channels (two channels may share one). */
function buffersOf(channels: readonly Float32Array[]): ArrayBuffer[] {
  return [...new Set(channels.map((channel) => channel.buffer))].filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer && buffer.byteLength > 0)
}
