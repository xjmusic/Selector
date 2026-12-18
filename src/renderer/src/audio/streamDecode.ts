/**
 * Streaming, windowed decode with WebCodecs (issue #16, step 5). Runs in the decode helper's job, on its own thread
 * (src/renderer/decoder/job.ts, step 4b), and in the deck worker (dsp.worker.ts, op `decodeStream`) when the app
 * window decodes itself because no helper could start. `AudioDecoder` exists in both in Electron 45: the
 * `codec-support` smoke check asks the deck worker, and the `decoder-helper` smoke check streams an MP3 in the helper.
 *
 * Chromium's `decodeAudioData` decodes a whole file and keeps several working copies: a ten-minute MP3 adds about
 * 540 MB for a second or two (step 1's measurements). Here the file is demuxed in-house (src/dsp/demux), only the
 * packets that cover the window (plus a pre-roll) are fed to the decoder, a few dozen at a time, and each decoded
 * chunk is copied straight into the window's preallocated arrays and closed at once. No whole-file PCM exists, and
 * what is held is the file's bytes and the window.
 *
 * The output is on Chromium's timeline (see src/dsp/demux/types.ts), at the file's own rate, as Float32.
 */
import { demux } from '@dsp/demux/registry'
import { planWindow, timelineFrames, WindowWriter } from '@dsp/demux/timeline'
import { DemuxRefusal, isDemuxRefusal, type DemuxedAudio } from '@dsp/demux/types'
import type { AudioFormat } from '@shared/types'
import type { DecodeStreamResult } from './dspProtocol'

/** Chunks in the decoder's queue before feeding waits for it: enough to keep it busy, few enough to hold little. */
const MAX_QUEUED_CHUNKS = 64
/**
 * How long the decoder may take to give back its last queued chunks (at most MAX_QUEUED_CHUNKS, milliseconds of work)
 * before the decode is given up and the file goes to the slow path. The decode helper has its own job timeout; this
 * keeps a decoder that never finishes from holding the app window's deck worker when no helper could start.
 */
const FLUSH_TIMEOUT_MS = 30_000

export interface StreamWindow {
  /** One or two channels of record frames `[startFrame, startFrame + length)`, at `sampleRate`. */
  channels: Float32Array[]
  sampleRate: number
  startFrame: number
  /** Frames in the whole record. */
  totalFrames: number
}

/** The WebCodecs constructors, injectable so the unit tests can stand in for a decoder. */
export interface WebCodecs {
  AudioDecoder: typeof AudioDecoder
  EncodedAudioChunk: typeof EncodedAudioChunk
}

export function webCodecs(): WebCodecs | null {
  const scope = globalThis as Partial<WebCodecs>
  return scope.AudioDecoder && scope.EncodedAudioChunk ? { AudioDecoder: scope.AudioDecoder, EncodedAudioChunk: scope.EncodedAudioChunk } : null
}

/** Whether this runtime's WebCodecs can decode `audio` at all; a refusal (the slow path) when not. */
export async function assertDecodable(audio: DemuxedAudio, codecs: WebCodecs | null = webCodecs()): Promise<WebCodecs> {
  if (!codecs) throw new DemuxRefusal('this runtime has no WebCodecs AudioDecoder')
  const support = await codecs.AudioDecoder.isConfigSupported(audio.config as AudioDecoderConfig).catch(() => null)
  if (!support?.supported) throw new DemuxRefusal(`WebCodecs cannot decode ${audio.config.codec} at ${audio.config.sampleRate} Hz × ${audio.config.numberOfChannels}`)
  return codecs
}

/**
 * Demuxes `bytes` as `format` and decodes the record between `fromSec` and `toSec` (default: all of it). The bytes
 * are only read (the demuxer's packets are views, and each chunk handed to the decoder is its own copy), so a file
 * that is refused, or that the decoder fails on, comes back untouched in the result for Chromium's whole-file decoder.
 */
export async function decodeStreamBytes(
  input: { bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number },
  codecs?: WebCodecs,
): Promise<DecodeStreamResult> {
  try {
    const audio = demux(input.format, new Uint8Array(input.bytes))
    const rate = audio.config.sampleRate
    const from = input.fromSec !== undefined && input.fromSec > 0 ? Math.floor(input.fromSec * rate) : 0
    const to = input.toSec !== undefined && Number.isFinite(input.toSec) ? Math.ceil(input.toSec * rate) : Number.POSITIVE_INFINITY
    const window = await decodeWindow(audio, from, to, codecs)
    return { kind: 'decoded', ...window, notes: audio.notes }
  } catch (error) {
    const reason = isDemuxRefusal(error) ? error.message : `the streaming decoder failed: ${error instanceof Error ? error.message : String(error)}`
    return { kind: 'refused', reason, bytes: input.bytes }
  }
}

/**
 * Decodes record frames `[fromFrame, toFrame)` (clamped to the record; `toFrame` defaults to the end). Keeps at most
 * two channels. Throws when the decoder fails, or when its output does not add up to what was fed (a frame it
 * silently dropped would shift everything after it): the caller then takes the slow path.
 */
export async function decodeWindow(audio: DemuxedAudio, fromFrame: number, toFrame: number = Number.POSITIVE_INFINITY, codecs?: WebCodecs): Promise<StreamWindow> {
  const { AudioDecoder: Decoder, EncodedAudioChunk: Chunk } = await assertDecodable(audio, codecs)
  const totalFrames = timelineFrames(audio)
  const plan = planWindow(audio, fromFrame, Math.min(toFrame, totalFrames))
  const channelCount = Math.min(2, audio.config.numberOfChannels)
  const writer = new WindowWriter(audio.removed, plan, channelCount)
  const result = (): StreamWindow => ({ channels: writer.channels, sampleRate: audio.config.sampleRate, startFrame: plan.from, totalFrames })
  if (plan.feedTo <= plan.feedFrom) return result()

  let failure: Error | null = null
  const decoder = new Decoder({
    output: (data) => {
      try {
        if (failure) return
        if (data.sampleRate !== audio.config.sampleRate || data.numberOfChannels < channelCount) {
          throw new Error(`the decoder changed format part-way (${data.numberOfChannels} channels at ${data.sampleRate} Hz)`)
        }
        writer.accept(data.numberOfFrames, (channel, sourceOffset, count, target, targetOffset) => {
          // Straight into the window: no scratch buffer, no intermediate copy of the chunk.
          data.copyTo(target.subarray(targetOffset, targetOffset + count), { planeIndex: channel, frameOffset: sourceOffset, frameCount: count, format: 'f32-planar' })
        })
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
      } finally {
        data.close()
      }
    },
    error: (error) => {
      failure ??= new Error(`the decoder failed: ${error.message}`)
    },
  })
  try {
    decoder.configure(audio.config as AudioDecoderConfig)
    const rate = audio.config.sampleRate
    for (let i = plan.feedFrom; i < plan.feedTo && !failure; i++) {
      if (decoder.decodeQueueSize > MAX_QUEUED_CHUNKS) await dequeued(decoder)
      decoder.decode(new Chunk({ type: 'key', timestamp: Math.round((audio.packetStart(i) * 1e6) / rate), data: audio.packet(i) }))
    }
    if (!failure) await flushWithin(decoder, FLUSH_TIMEOUT_MS)
  } catch (error) {
    failure ??= error instanceof Error ? error : new Error(String(error))
  } finally {
    if (decoder.state !== 'closed') decoder.close()
  }
  if (failure) throw failure
  if (writer.received !== plan.decoderSamples) {
    throw new Error(`the decoder returned ${writer.received} samples for packets that hold ${plan.decoderSamples}`)
  }
  return result()
}

/** The decoder's flush, or an error once `ms` have gone by without it (the caller then closes the decoder). */
function flushWithin(decoder: AudioDecoder, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the decoder did not finish within ${ms / 1000} s`)), ms)
  })
  return Promise.race([decoder.flush(), timeout]).finally(() => clearTimeout(timer))
}

/**
 * Resolves when the decoder has taken a chunk off its queue. Also checked on a timer: a decoder that fails closes
 * and empties its queue, and whether a 'dequeue' event comes with that is not something to hang a preparation on.
 */
function dequeued(decoder: AudioDecoder): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearInterval(timer)
      decoder.removeEventListener('dequeue', done)
      resolve()
    }
    const timer = setInterval(() => {
      if (decoder.state === 'closed' || decoder.decodeQueueSize <= MAX_QUEUED_CHUNKS) done()
    }, 20)
    decoder.addEventListener('dequeue', done)
  })
}
