/**
 * Fetches a record's audio from the library (custom protocol) and decodes it.
 *
 * Three decoders, by format:
 * - WAV and AIFF: the app's own (src/dsp/decode.ts). Chromium cannot read AIFF at all.
 * - Formats with a demuxer in src/dsp/demux (MP3 so far): WebCodecs, streaming, and only the window a deck can play
 *   when one is asked for (issue #16, step 5). The output is on the same timeline as Chromium's decoder, to the
 *   sample, so grids detected before still land where they did.
 * - Everything else, and any file the streaming decoder refuses: Chromium's whole-file `decodeAudioData` (logged).
 *
 * All three run in the decode helper (step 4b, `loadRecordAudio`), on its own thread; in the app window (the deck
 * worker for the first two) only when no helper can be started.
 */
import { decodeAiff, decodeWav, plainWavSampleRate, sniffAudioFormat } from '@dsp/decode'
import { streamsFormat } from '@dsp/demux/registry'
import { quantizeToInt16 } from '@dsp/pcm16'
import { decodePcmWindow } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import type { DecoderJobFacts, DecoderPriority } from '@shared/decoder'
import { audioUrl } from '@shared/ipc'
import { sharedAudioMemory } from '../engine/audioMemory'
import { getDecoderClient, isDecoderUnavailable } from './decoderClient'
import { discardBuffers } from './discard'
import { getDeckDspClient, isDspCancelled } from './dspClient'
import type { DecodeStreamResult } from './dspProtocol'
import { httpRangeReader } from './rangeReader'
import { decodeStreamBytes } from './streamDecode'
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

/** The streaming decoder. May take (detach) `bytes`; a refused file comes back in the result. */
export type StreamDecoder = (input: { bytes: ArrayBuffer; format: AudioFormat; fromSec?: number; toSec?: number }, signal?: AbortSignal) => Promise<DecodeStreamResult>

/** The deck worker's `decodeStream`: the app window's, when it decodes itself because no helper could start. */
const decodeStreamOffThread: StreamDecoder | null =
  typeof Worker === 'undefined' ? null : (input, signal) => getDeckDspClient().decodeStream(input, signal ? { signal } : {})

/**
 * The streaming decoder on the calling thread: what the decode helper uses (step 4b), as it does `decodePcmInline`.
 * The same functions as the deck worker's, so the same samples.
 */
export const decodeStreamInline: StreamDecoder = (input) => decodeStreamBytes(input)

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

/**
 * Remembers that the streaming decoder refused this record's file (`recordKey`): the decode helper says so with its
 * result, as the app window's own decode does here.
 */
export function noteStreamRefusal(recordKey: string): void {
  refusedByStream.add(recordKey)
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
 *   A deck's span is then converted to the device rate once while it is
 *   prepared (`atDeckRate`, @dsp/resample; 0.1.3), at Chromium's quality.
 * - Everything else is Chromium's alone, which decodes at the device rate.
 */
export interface DecodeOptions {
  /** Only this part of the record is needed: honoured by the streaming decoder, which then decodes only it. */
  window?: DecodeWindow
  /** Remembered when the streaming decoder refuses the file (see `decodesOnPlatform`). */
  recordKey?: string
  /** Reads the file again: for the slow path, when the streaming decoder's worker failed with the bytes in hand. */
  refetch?: () => Promise<ArrayBuffer>
  /** The streaming decoder (default: the deck worker's; the decode helper's `decodeStreamInline`); null to never stream. */
  stream?: StreamDecoder | null
  /** Cancels the deck worker's streaming decode (a preparation that is no longer wanted). */
  signal?: AbortSignal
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
      result = await stream(
        { bytes, format, ...(options.window ? { fromSec: options.window.fromSec, ...(options.window.toSec !== undefined ? { toSec: options.window.toSec } : {}) } : {}) },
        options.signal,
      )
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
    // Only a file the demuxer refused is known to be Chromium's next time: a worker that went down may not again.
    if (result?.kind === 'refused' && options.recordKey !== undefined) refusedByStream.add(options.recordKey)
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
  /**
   * Only this part of the record is needed: honoured by the streaming decoder, in the helper or (when no helper can
   * start) in this window. Every other decoder returns the whole record.
   */
  window?: DecodeWindow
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
          ...(options.window ? { window: options.window } : {}),
        },
        options.signal ? { signal: options.signal } : {},
      )
      if (result.type !== 'decoded') throw new Error('the decode helper answered with Int16 audio')
      // The helper's streaming decoder refused the file: its next load is known to be Chromium's (`decodesOnPlatform`).
      if (result.fallback) noteStreamRefusal(recordDecodeKey(recordId, cacheBust))
      // Transferred from the helper: nothing else refers to these arrays.
      return {
        channels: result.channels,
        sampleRate: result.sampleRate,
        durationSec: result.durationSec,
        owned: true,
        ...(result.startFrame !== undefined ? { startFrame: result.startFrame } : {}),
        ...(result.totalFrames !== undefined ? { totalFrames: result.totalFrames } : {}),
        ...(result.decoder ? { decoder: result.decoder } : {}),
        ...(result.fallback ? { fallback: result.fallback } : {}),
      }
    } catch (error) {
      if (!isDecoderUnavailable(error)) throw error
      inWindow(`no decode helper (${error.message}); decoding ${nameForMessage(recordId, title)} in the app window`)
    }
  }
  return loadRecordAudioHere(recordId, cacheBust, title, decodePcmOffThread, {
    ...(options.window ? { window: options.window } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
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
  /** Why a file of a format the streaming decoder takes went to Chromium's whole-file decoder instead. */
  fallback?: string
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
      if (result.fallback) noteStreamRefusal(recordDecodeKey(recordId, cacheBust))
      return {
        pcm: result.audio.pcm,
        scales: result.audio.scales,
        sampleRate: result.sampleRate,
        durationSec: result.durationSec,
        peak: result.peak,
        ...(result.fallback ? { fallback: result.fallback } : {}),
      }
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
  return { pcm, scales, sampleRate: audio.sampleRate, durationSec: audio.durationSec, peak, ...(audio.fallback ? { fallback: audio.fallback } : {}) }
}

/**
 * Fetches and decodes the audio file attached to a record in this page: in the decode helper, and in the app window
 * only when no helper can be started. `decodePcm` runs the pure decoders (the deck worker by default); `stream` the
 * streaming decoder (the deck worker's by default), over `window` when given.
 */
export async function loadRecordAudioHere(
  recordId: RecordId,
  cacheBust?: string,
  title?: string,
  decodePcm: PcmDecoder = decodePcmOffThread,
  options: { window?: DecodeWindow; stream?: StreamDecoder | null; signal?: AbortSignal } = {},
): Promise<LoadedAudio> {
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
          ? `${name.charAt(0).toUpperCase()}${name.slice(1)} has no audio file that can be read right now: none is attached, or its drive is not connected, or the file was moved.`
          : `Could not read the audio file of ${name} (status ${response.status}).`,
      )
    }
    return response.arrayBuffer()
  }
  const bytes = await read()
  // Decoded here and now for this caller alone.
  const decoded = await decodeAudioBytes(bytes, `audio of ${name}`, decodePcm, {
    ...(options.window ? { window: options.window } : {}),
    ...(options.stream !== undefined ? { stream: options.stream } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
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
    decoder: 'pcm',
  }
}
