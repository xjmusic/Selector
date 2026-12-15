/**
 * Fetches a record's audio from the library (custom protocol) and decodes it.
 *
 * Chromium's decoder handles mp3, wav, flac, m4a and ogg; it cannot read AIFF,
 * which is what Beatport sells for lossless purchases, so anything it rejects
 * is offered to the pure decoders in src/dsp.
 */
import { decodeAiff, decodeWav, plainWavSampleRate, sniffAudioFormat } from '@dsp/decode'
import { quantizeToInt16 } from '@dsp/pcm16'
import { decodePcmWindow } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import type { DecoderJobFacts, DecoderPriority } from '@shared/decoder'
import { audioUrl } from '@shared/ipc'
import { sharedAudioMemory } from '../engine/audioMemory'
import { getDecoderClient, isDecoderUnavailable } from './decoderClient'
import { discardBuffers } from './discard'
import { getDeckDspClient } from './dspClient'
import { httpRangeReader } from './rangeReader'
import type { RecordId } from '@shared/types'

export interface LoadedAudio {
  /**
   * One or two channels. These may be views onto memory owned by the decoder:
   * copy them before transferring to a worker.
   */
  channels: Float32Array[]
  sampleRate: number
  durationSec: number
  /**
   * True when nothing else refers to `channels`: whoever is done with them may
   * free them at once (see discard.ts), which detaches them.
   */
  owned?: boolean
  /** A window of the record (see `loadRecordWindow`): the record's frame that `channels[c][0]` is. */
  startFrame?: number
  /** A window of the record: frames in the whole record. */
  totalFrames?: number
}

let decodeSampleRate = 48000
let decodeContext: OfflineAudioContext | null = null

/**
 * The platform decoder resamples to its context's rate. The engine calls this
 * with the output device's rate so decks need no further resampling.
 */
export function setDecodeSampleRate(sampleRate: number): void {
  if (!(sampleRate >= 8000 && sampleRate <= 192000) || sampleRate === decodeSampleRate) return
  decodeSampleRate = sampleRate
  decodeContext = null
}

export function getDecodeSampleRate(): number {
  return decodeSampleRate
}

function contextForDecoding(): OfflineAudioContext {
  // An offline context decodes without opening an audio device.
  if (!decodeContext) decodeContext = new OfflineAudioContext(2, 1, decodeSampleRate)
  return decodeContext
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Decodes WAV or AIFF bytes to PCM at the file's own rate. May take ownership of (detach) `bytes`. */
export type PcmDecoder = (bytes: ArrayBuffer, format: 'wav' | 'aiff') => Promise<{ channels: Float32Array[]; sampleRate: number }>

/**
 * The pure decoders, run in the deck worker. On the main thread they held it
 * for 60–126 ms per 76 MB file (measured), which during a session is a visible
 * hitch of the timeline every time an AIFF deck is prepared. Where there are
 * no workers (the unit tests) they run inline.
 */
const decodePcmOffThread: PcmDecoder = async (bytes, format) => {
  if (typeof Worker === 'undefined') return decodePcmInline(bytes, format)
  return getDeckDspClient().decode({ bytes, format })
}

/**
 * The pure decoders on the calling thread: what the decode helper uses (issue #16, step 4b). Its thread does nothing
 * else, and the samples are the deck worker's to the bit (same functions, same input).
 */
export const decodePcmInline: PcmDecoder = async (bytes, format) => {
  const decoded = format === 'wav' ? decodeWav(bytes) : decodeAiff(bytes)
  return { channels: decoded.channels.slice(0, 2), sampleRate: decoded.sampleRate }
}

async function decodeWithPlatform(bytes: ArrayBuffer): Promise<LoadedAudio> {
  // decodeAudioData detaches the buffer it is given.
  const buffer = await contextForDecoding().decodeAudioData(bytes)
  const channels: Float32Array[] = []
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) channels.push(buffer.getChannelData(c))
  if (channels.length === 0 || buffer.length === 0) throw new Error('the decoder returned no audio')
  return { channels, sampleRate: buffer.sampleRate, durationSec: buffer.length / buffer.sampleRate }
}

/**
 * Decodes a whole audio file held in memory. `bytes` is consumed: whichever
 * decoder takes the file takes the buffer with it, so that a seven-minute WAV
 * is not held twice (once as the file, once as a copy kept for a fallback that
 * almost never runs).
 *
 * - AIFF and plain WAV go straight to the pure decoders: Chromium cannot read
 *   AIFF at all (finding that out cost a copy of the whole file each time),
 *   and for WAV it only adds a rate conversion and several working copies.
 *   Decks play audio at the file's own rate (the worklet steps through it at
 *   bufferRate / outputRate), as they always have for AIFF.
 * - Everything else is Chromium's alone, which decodes at the device rate.
 */
export async function decodeAudioBytes(bytes: ArrayBuffer, what = 'audio', decodePcm: PcmDecoder = decodePcmOffThread): Promise<LoadedAudio> {
  if (bytes.byteLength === 0) throw new Error(`The file holding the ${what} is empty.`)
  const format = sniffAudioFormat(bytes)
  const pure = async (kind: 'wav' | 'aiff', source: ArrayBuffer): Promise<LoadedAudio> => {
    try {
      const decoded = await decodePcm(source, kind)
      const channels = decoded.channels.slice(0, 2)
      if (channels.length === 0 || channels[0].length === 0) throw new Error('the file contains no audio frames')
      return { channels, sampleRate: decoded.sampleRate, durationSec: channels[0].length / decoded.sampleRate }
    } catch (error) {
      throw new Error(`Could not decode the ${what} (${kind.toUpperCase()}): ${messageOf(error)}`)
    }
  }
  if (format === 'aiff') return pure('aiff', bytes)
  // A WAV the pure decoder can read (plain PCM or float, which is nearly all of them) is read by it, in the
  // worker, at the file's own rate, exactly like AIFF: the file is handed over instead of copied, and Chromium's
  // working copies (some 400 MB at the peak for seven minutes, measured) never exist. The rest (compressed audio
  // in a WAV container) is Chromium's alone, like every other format, so no copy is kept for a second attempt.
  if (format === 'wav' && plainWavSampleRate(bytes) !== null) return pure('wav', bytes)
  try {
    return await decodeWithPlatform(bytes)
  } catch (error) {
    throw new Error(
      `Could not decode the ${what}${format ? ` (${format})` : ' (unrecognised format)'}: ${messageOf(error) || 'the decoder rejected the file'}.`,
    )
  }
}

/**
 * How a record is named in a message a human reads: by its title. The id is
 * only a last resort for a caller that has nothing else; nobody recognises a uuid.
 */
export function nameForMessage(recordId: RecordId, title?: string): string {
  const trimmed = title?.trim()
  return trimmed ? `"${trimmed}"` : `record ${recordId}`
}

/**
 * A decode that falls back to the app window (no helper could start): in the console and in the audio-memory log,
 * which reaches the session log, because it is what puts a decode's whole spike into the renderer (#16 step 9).
 */
function inWindow(message: string): void {
  console.warn(`[decode] ${message}`)
  sharedAudioMemory().log(message)
}

/** Who is asking for a whole record, for the decode helper's queue and its free-memory gate. */
export interface LoadRecordOptions {
  priority?: DecoderPriority
  facts?: DecoderJobFacts
  signal?: AbortSignal
}

/**
 * Fetches and decodes the audio file attached to a record. `title` is what
 * the record is called in the error messages; pass it wherever it is known.
 *
 * The decode runs in a helper process of its own (issue #16, step 4b; src/shared/decoder.ts) at this page's decode
 * rate, so Chromium's decoder working memory never lands in this renderer; only the decoded record comes back. When
 * no helper can be started at all, the record is decoded here as before, and the console says so.
 */
export async function loadRecordAudio(recordId: RecordId, cacheBust?: string, title?: string, options: LoadRecordOptions = {}): Promise<LoadedAudio> {
  const client = getDecoderClient()
  if (client.available) {
    try {
      const result = await client.run(
        {
          kind: 'decode',
          recordId,
          ...(cacheBust ? { cacheBust } : {}),
          ...(title ? { title } : {}),
          contextRate: decodeSampleRate,
          priority: options.priority ?? 'audition',
          ...(options.facts ? { facts: options.facts } : {}),
        },
        options.signal ? { signal: options.signal } : {},
      )
      if (result.type !== 'decoded') throw new Error('the decode helper answered with Int16 audio')
      // Transferred from the helper: nothing else refers to these arrays.
      return { channels: result.channels, sampleRate: result.sampleRate, durationSec: result.durationSec, owned: true }
    } catch (error) {
      if (!isDecoderUnavailable(error)) throw error
      inWindow(`no decode helper (${error.message}); decoding ${nameForMessage(recordId, title)} in the app window`)
    }
  }
  return loadRecordAudioHere(recordId, cacheBust, title)
}

/** A whole record as Int16 (`quantizeToInt16`): what Prepare's audition holds (#16 step 6b). */
export interface LoadedInt16Audio {
  /** One or two channels; nothing else refers to them. */
  pcm: Int16Array[]
  /** One scale per INT16_BLOCK frames, shared by the channels. */
  scales: Float32Array
  sampleRate: number
  durationSec: number
  /** Largest absolute sample of the decoded Float32 audio. */
  peak: number
}

/**
 * `loadRecordAudio` as Int16: the helper decodes and quantises, so this renderer receives half the bytes and never
 * holds the Float32 record (the audition used to hold it next to its own AudioBuffer copy: 460 MB for ten minutes
 * at 48 kHz, the renderer's peak after step 4b). Without a helper it is decoded and quantised here.
 */
export async function loadRecordAudioInt16(recordId: RecordId, cacheBust?: string, title?: string, options: LoadRecordOptions = {}): Promise<LoadedInt16Audio> {
  const client = getDecoderClient()
  if (client.available) {
    try {
      const result = await client.run(
        {
          kind: 'decode',
          as: 'int16',
          recordId,
          ...(cacheBust ? { cacheBust } : {}),
          ...(title ? { title } : {}),
          contextRate: decodeSampleRate,
          priority: options.priority ?? 'audition',
          ...(options.facts ? { facts: options.facts } : {}),
        },
        options.signal ? { signal: options.signal } : {},
      )
      if (result.type !== 'decodedInt16') throw new Error('the decode helper answered with Float32 audio')
      return { pcm: result.audio.pcm, scales: result.audio.scales, sampleRate: result.sampleRate, durationSec: result.durationSec, peak: result.peak }
    } catch (error) {
      if (!isDecoderUnavailable(error)) throw error
      inWindow(`no decode helper (${error.message}); decoding ${nameForMessage(recordId, title)} in the app window`)
    }
  }
  const audio = await loadRecordAudioHere(recordId, cacheBust, title)
  const channels = audio.channels.slice(0, 2)
  let peak = 0
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const v = channel[i] < 0 ? -channel[i] : channel[i]
      if (v > peak) peak = v
    }
  }
  const { pcm, scales } = quantizeToInt16(channels)
  if (audio.owned) discardBuffers(audio.channels)
  return { pcm, scales, sampleRate: audio.sampleRate, durationSec: audio.durationSec, peak }
}

/**
 * Fetches and decodes the audio file attached to a record in this page: in the decode helper, and in the app window
 * only when no helper can be started. `decodePcm` runs the pure decoders (the deck worker by default).
 */
export async function loadRecordAudioHere(recordId: RecordId, cacheBust?: string, title?: string, decodePcm: PcmDecoder = decodePcmOffThread): Promise<LoadedAudio> {
  const name = nameForMessage(recordId, title)
  let response: Response
  try {
    response = await fetch(audioUrl(recordId, cacheBust))
  } catch (error) {
    throw new Error(`Could not read the audio file of ${name}: ${messageOf(error)}`)
  }
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? `${name.charAt(0).toUpperCase()}${name.slice(1)} has no audio file in the library.`
        : `Could not read the audio file of ${name} (status ${response.status}).`,
    )
  }
  const bytes = await response.arrayBuffer()
  // Decoded here and now for this caller alone.
  return { ...(await decodeAudioBytes(bytes, `audio of ${name}`, decodePcm)), owned: true }
}

/** Seconds of a record: from `fromSec` to `toSec` (Infinity: to the end of the audio). */
export interface SecondsWindow {
  fromSec: number
  toSec: number
}

/**
 * Decodes only a window of a record's WAV or AIFF file (issue #16, step 4): the deck worker reads the header and then
 * just the window's bytes from the media protocol by range, and decodes them as they arrive. The window is the
 * frames `frameSpan(fromSec, toSec, rate, frames)` at the file's own rate: exactly the span `stretchSpan` cuts from
 * the whole record for the same seconds, so the deck is sample for sample what the whole-file decode gave.
 *
 * Throws for a file the app's own decoders cannot read (a compressed WAV, say): the caller then decodes the whole
 * file the usual way. Without workers (the unit tests), or with `inline`, it runs on the calling thread.
 */
export async function loadRecordWindow(
  recordId: RecordId,
  window: SecondsWindow,
  cacheBust?: string,
  options: { signal?: AbortSignal; inline?: boolean } = {},
): Promise<LoadedAudio> {
  const url = audioUrl(recordId, cacheBust)
  // `inline`: the decode helper (step 4b), a process of its own for this one job, has no reason to start a worker.
  const decoded =
    options.inline || typeof Worker === 'undefined'
      ? await decodePcmWindow(
          httpRangeReader(url, options.signal ? { signal: options.signal } : {}),
          (layout) => frameSpan(window.fromSec, window.toSec, layout.sampleRate, layout.frames),
          { maxChannels: 2, ...(options.signal ? { signal: options.signal } : {}) },
        )
      : await getDeckDspClient().decodeWindow({ url, fromSec: window.fromSec, toSec: window.toSec }, options.signal ? { signal: options.signal } : {})
  const channels = decoded.channels.slice(0, 2)
  if (channels.length === 0 || channels[0].length === 0) throw new Error('the window holds no audio frames')
  return {
    channels,
    sampleRate: decoded.sampleRate,
    durationSec: decoded.totalFrames / decoded.sampleRate,
    // Decoded for this caller alone.
    owned: true,
    startFrame: decoded.startFrame,
    totalFrames: decoded.totalFrames,
  }
}
