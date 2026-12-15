/**
 * One decode helper job (issue #16, step 4b), apart from the window plumbing so it can be tested: exactly what the
 * app window did before this step, in the same order and with the same functions, so the result is the same to the
 * bit (scripts/verify-memory.mjs and the 'decoder-helper' smoke check compare SHA-256 hashes of both paths).
 *
 * - decode: `loadRecordAudioHere` at the job's context rate (the platform decoder; WAV and AIFF by the pure decoders
 *   at the file's rate).
 * - prepare: the same decode, `cutForStretch` (span-relative, as today), `takeSpan`, `timeStretch`, all Float32. A WAV
 *   or AIFF record decodes only the play's window, read by range (step 4, `loadRecordWindow`): exactly the frames
 *   `cutForStretch` would cut from the whole decode, so the deck is the same to the bit, and the helper never holds
 *   the file or the whole record. A window that cannot be read that way falls back to the whole decode.
 */
import { takeSpan } from '@dsp/span'
import { timeStretch } from '@dsp/stretch'
import type { DecoderJob, DecoderMessage, DecoderStage, PrepareJob } from '@shared/decoder'
import { decodePcmInline, loadRecordAudioHere, loadRecordWindow, setDecodeSampleRate, type LoadedAudio, type SecondsWindow } from '../src/audio/decode'
import { cutForStretch, playSpanSeconds } from '../src/engine/prepare'

export interface JobDeps {
  /** Loads the whole record at the job's rate; the library over `selector-media://` by default. */
  load?: (job: DecoderJob) => Promise<LoadedAudio>
  /**
   * Loads a window of a WAV or AIFF record for a prepare job, at the file's rate; the library by range by default.
   * Null: whole records only.
   */
  loadWindow?: ((job: PrepareJob, window: SecondsWindow) => Promise<LoadedAudio>) | null
  /** Where a window that could not be read is said to fall back to the whole decode; console.warn by default. */
  warn?: (message: string) => void
  progress?: (stage: DecoderStage, fraction: number) => void
}

const defaultLoad = (job: DecoderJob): Promise<LoadedAudio> => {
  // The rate is the job's, never this page's guess: a device that changed rate meanwhile cannot shift a deck.
  setDecodeSampleRate(job.contextRate)
  return loadRecordAudioHere(job.recordId, job.cacheBust, job.title, decodePcmInline)
}

const defaultLoadWindow = (job: PrepareJob, window: SecondsWindow): Promise<LoadedAudio> => loadRecordWindow(job.recordId, window, job.cacheBust, { inline: true })

/**
 * The audio a job starts from: for a WAV or AIFF deck only the play's window (as MixEngine does in the app window),
 * else the whole record.
 */
async function loadFor(job: DecoderJob, deps: JobDeps): Promise<LoadedAudio> {
  const load = deps.load ?? defaultLoad
  const loadWindow = deps.loadWindow === undefined ? defaultLoadWindow : deps.loadWindow
  if (job.kind !== 'prepare' || !loadWindow) return load(job)
  const format = job.record.audio?.format
  const window = format === 'wav' || format === 'aiff' ? playSpanSeconds(job.record, job.play) : null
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
    return {
      message: { type: 'decoded', channels, sampleRate: audio.sampleRate, durationSec: audio.durationSec },
      transfer: buffersOf(channels),
    }
  }
  const decodedFrames = audio.channels[0]?.length ?? 0
  // The decoded record is this job's alone: it is handed to the stretch as it is, which cuts the span out of it.
  const cut = cutForStretch(job.record, job.play, job.targetBpm, audio, { take: true })
  const input = takeSpan(cut.channels, cut.skipFrames, cut.frames)
  progress('stretching', 0)
  const channels = timeStretch(input, cut.sampleRate, cut.span.ratio, { onProgress: (fraction) => progress('stretching', fraction) })
  const { startFrame, endFrame, ratio, beatFrames, beatZeroFrame } = cut.span
  return {
    message: { type: 'prepared', channels, sampleRate: cut.sampleRate, span: { startFrame, endFrame, ratio, beatFrames, beatZeroFrame }, decodedFrames },
    transfer: buffersOf(channels),
  }
}

/** Distinct, transferable buffers behind the channels (two channels may share one). */
function buffersOf(channels: readonly Float32Array[]): ArrayBuffer[] {
  return [...new Set(channels.map((channel) => channel.buffer))].filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer && buffer.byteLength > 0)
}
