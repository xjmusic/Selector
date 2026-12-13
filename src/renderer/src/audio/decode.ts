/**
 * Fetches a record's audio from the library (custom protocol) and decodes it.
 *
 * Chromium's decoder handles mp3, wav, flac, m4a and ogg; it cannot read AIFF,
 * which is what Beatport sells for lossless purchases, so anything it rejects
 * is offered to the pure decoders in src/dsp.
 */
import { decodeAiff, decodeWav, plainWavSampleRate, sniffAudioFormat } from '@dsp/decode'
import { audioUrl } from '@shared/ipc'
import { discardBuffers } from './discard'
import { getDeckDspClient } from './dspClient'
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
 * - AIFF goes straight to the pure decoder: Chromium cannot read it, and
 *   finding that out cost a copy of the whole file each time.
 * - WAV at the device's own sample rate goes straight to the pure decoder
 *   too. At any other rate it is tried on Chromium first (which converts to
 *   the device rate, so the deck plays it sample for sample) and falls back to
 *   the pure decoder for the variants Chromium rejects; this is the one case
 *   that needs the copy.
 * - Everything else is Chromium's alone.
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
  if (format === 'wav') {
    // Plain PCM at the very rate the decks play at needs nothing Chromium adds (it would only convert the rate):
    // the pure decoder reads it sample for sample in the worker, the file is handed over instead of copied, and
    // Chromium's own working copies never exist. For a seven-minute WAV that is some 400 MB less at the peak.
    if (plainWavSampleRate(bytes) === decodeSampleRate) return pure('wav', bytes)
    let decoded: LoadedAudio
    try {
      decoded = await decodeWithPlatform(bytes.slice(0))
    } catch {
      return pure('wav', bytes)
    }
    // The fallback was not needed: the file itself (76 MB for seven minutes) goes now, not at the next collection.
    discardBuffers([bytes])
    return decoded
  }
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
 * Fetches and decodes the audio file attached to a record. `title` is what
 * the record is called in the error messages; pass it wherever it is known.
 */
export async function loadRecordAudio(recordId: RecordId, cacheBust?: string, title?: string): Promise<LoadedAudio> {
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
  return { ...(await decodeAudioBytes(bytes, `audio of ${name}`)), owned: true }
}
