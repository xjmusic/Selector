/**
 * Fetches a record's audio from the library (custom protocol) and decodes it.
 *
 * Three decoders, by format:
 * - WAV and AIFF: the app's own (src/dsp/decode.ts), in the deck worker. Chromium cannot read AIFF at all.
 * - Formats with a demuxer in src/dsp/demux (MP3 so far): WebCodecs, streaming, in the deck worker, and only the
 *   window a deck can play when one is asked for (issue #16, step 5). The output is on the same timeline as
 *   Chromium's decoder, to the sample, so grids detected before still land where they did.
 * - Everything else, and any file the streaming decoder refuses: Chromium's whole-file `decodeAudioData` (logged).
 */
import { decodeAiff, decodeWav, plainWavSampleRate, sniffAudioFormat } from '@dsp/decode'
import { streamsFormat } from '@dsp/demux/registry'
import { decodePcmWindow } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import { audioUrl } from '@shared/ipc'
import { getDeckDspClient, isDspCancelled } from './dspClient'
import type { DecodeStreamResult } from './dspProtocol'
import { httpRangeReader } from './rangeReader'
import type { AudioFormat, RecordId } from '@shared/types'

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
  /**
   * Record frame of the first frame of `channels`: 0 (or absent) unless only a window of the record was decoded,
   * by range for WAV and AIFF (`loadRecordWindow`) or by the streaming decoder.
   */
  startFrame?: number
  /** A window of the record: frames in the whole record. */
  totalFrames?: number
  /** Which decoder made it. */
  decoder?: 'stream' | 'pcm' | 'platform'
  /** Why a file of a format the streaming decoder takes went to Chromium's whole-file decoder instead. */
  fallback?: string
}

/** Part of a record to decode, in seconds on the record's timeline. Only the streaming decoder honours it. */
export interface DecodeWindow {
  fromSec: number
  /** Default: the end of the record. */
  toSec?: number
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
  if (typeof Worker === 'undefined') {
    const decoded = format === 'wav' ? decodeWav(bytes) : decodeAiff(bytes)
    return { channels: decoded.channels.slice(0, 2), sampleRate: decoded.sampleRate }
  }
  return getDeckDspClient().decode({ bytes, format })
}

/** The streaming decoder: the deck worker's `decodeStream`. Takes (detaches) `bytes`; a refused file comes back in the result. */
export type StreamDecoder = (input: { bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number }) => Promise<DecodeStreamResult>

const decodeStreamOffThread: StreamDecoder | null = typeof Worker === 'undefined' ? null : (input) => getDeckDspClient().decodeStream(input)

/**
 * Records whose file the streaming decoder refused this session (`recordKey`), so their next load is known to be
 * Chromium's: the audio-memory budget treats that one differently (memoryBudget.ts, `platformDecode`).
 */
const refusedByStream = new Set<string>()

export const recordDecodeKey = (recordId: RecordId, importedAt?: string): string => `${recordId}|${importedAt ?? ''}`

/**
 * Whether loading a record of this format goes through Chromium's whole-file decoder, whose working memory the
 * budget cannot see: anything but WAV and AIFF, unless the streaming decoder takes the format and has not refused
 * this record's file before.
 */
export function decodesOnPlatform(format: AudioFormat | null | undefined, recordKey?: string): boolean {
  if (format === 'wav' || format === 'aiff') return false
  if (streamsFormat(format) && decodeStreamOffThread && !(recordKey !== undefined && refusedByStream.has(recordKey))) return false
  return true
}

/** Forgets the refusals (for tests). */
export function resetStreamRefusals(): void {
  refusedByStream.clear()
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
export interface DecodeOptions {
  /** Only this part of the record is needed: honoured by the streaming decoder, which then decodes only it. */
  window?: DecodeWindow
  /** Remembered when the streaming decoder refuses the file (see `decodesOnPlatform`). */
  recordKey?: string
  /** Reads the file again: for the slow path, when the streaming decoder's worker failed with the bytes in hand. */
  refetch?: () => Promise<ArrayBuffer>
  /** The streaming decoder (default: the deck worker's); null to never stream. */
  stream?: StreamDecoder | null
}

export async function decodeAudioBytes(bytes: ArrayBuffer, what = 'audio', decodePcm: PcmDecoder = decodePcmOffThread, options: DecodeOptions = {}): Promise<LoadedAudio> {
  if (bytes.byteLength === 0) throw new Error(`The file holding the ${what} is empty.`)
  const format = sniffAudioFormat(bytes)
  const pure = async (kind: 'wav' | 'aiff', source: ArrayBuffer): Promise<LoadedAudio> => {
    try {
      const decoded = await decodePcm(source, kind)
      const channels = decoded.channels.slice(0, 2)
      if (channels.length === 0 || channels[0].length === 0) throw new Error('the file contains no audio frames')
      return { channels, sampleRate: decoded.sampleRate, durationSec: channels[0].length / decoded.sampleRate, decoder: 'pcm' }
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
  let fallback: string | undefined
  const stream = options.stream === undefined ? decodeStreamOffThread : options.stream
  if (format && streamsFormat(format) && stream) {
    let result: DecodeStreamResult | null = null
    try {
      result = await stream({ bytes, format, ...(options.window ? { fromSec: options.window.fromSec, ...(options.window.toSec !== undefined ? { toSec: options.window.toSec } : {}) } : {}) })
    } catch (error) {
      if (isDspCancelled(error)) throw error
      // The worker went down with the file's bytes (they were handed to it): read again for the slow path.
      if (!options.refetch) throw new Error(`Could not decode the ${what} (${format}): ${messageOf(error)}`)
      fallback = `the streaming decoder's worker failed (${messageOf(error)})`
      bytes = await options.refetch()
    }
    if (result?.kind === 'decoded') {
      const channels = result.channels
      if (channels.length === 0 || result.totalFrames === 0) throw new Error(`Could not decode the ${what} (${format}): the file contains no audio frames`)
      return {
        channels,
        sampleRate: result.sampleRate,
        durationSec: result.totalFrames / result.sampleRate,
        startFrame: result.startFrame,
        totalFrames: result.totalFrames,
        decoder: 'stream',
      }
    }
    if (result?.kind === 'refused') {
      fallback = result.reason
      bytes = result.bytes
    }
    if (options.recordKey !== undefined) refusedByStream.add(options.recordKey)
    // A file the demuxers reject is still played, through the decoder that cannot be bounded: say so.
    console.warn(`[decode] the ${what} is decoded the slow way (whole file, Chromium's decoder): ${fallback}`)
  }
  try {
    return { ...(await decodeWithPlatform(bytes)), decoder: 'platform', ...(fallback ? { fallback } : {}) }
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
 * Fetches and decodes the audio file attached to a record. `title` is what
 * the record is called in the error messages; pass it wherever it is known.
 */
export async function loadRecordAudio(recordId: RecordId, cacheBust?: string, title?: string, options: { window?: DecodeWindow } = {}): Promise<LoadedAudio> {
  const name = nameForMessage(recordId, title)
  const read = async (): Promise<ArrayBuffer> => {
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
    return response.arrayBuffer()
  }
  const bytes = await read()
  // Decoded here and now for this caller alone.
  const decoded = await decodeAudioBytes(bytes, `audio of ${name}`, decodePcmOffThread, {
    ...(options.window ? { window: options.window } : {}),
    recordKey: recordDecodeKey(recordId, cacheBust),
    refetch: read,
  })
  return { ...decoded, owned: true }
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
 * file the usual way. Without workers (the unit tests) it runs inline.
 */
export async function loadRecordWindow(recordId: RecordId, window: SecondsWindow, cacheBust?: string, options: { signal?: AbortSignal } = {}): Promise<LoadedAudio> {
  const url = audioUrl(recordId, cacheBust)
  const decoded =
    typeof Worker === 'undefined'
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
    decoder: 'pcm',
  }
}
