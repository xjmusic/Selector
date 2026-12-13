/**
 * Fetches a record's audio from the library (custom protocol) and decodes it.
 *
 * Chromium's decoder handles mp3, wav, flac, m4a and ogg; it cannot read AIFF,
 * which is what Beatport sells for lossless purchases, so anything it rejects
 * is offered to the pure decoders in src/dsp.
 */
import { decodeAiff, decodeWav, sniffAudioFormat } from '@dsp/decode'
import { audioUrl } from '@shared/ipc'
import type { RecordId } from '@shared/types'

export interface LoadedAudio {
  /**
   * One or two channels. These may be views onto memory owned by the decoder:
   * copy them before transferring to a worker.
   */
  channels: Float32Array[]
  sampleRate: number
  durationSec: number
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

/** Decodes a whole audio file held in memory. `bytes` is left intact. */
export async function decodeAudioBytes(bytes: ArrayBuffer, what = 'audio'): Promise<LoadedAudio> {
  if (bytes.byteLength === 0) throw new Error(`The file holding the ${what} is empty.`)
  const format = sniffAudioFormat(bytes)
  let platformError: string
  try {
    // decodeAudioData detaches the buffer it is given, and the fallback below still needs the bytes.
    const buffer = await contextForDecoding().decodeAudioData(bytes.slice(0))
    const channels: Float32Array[] = []
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) channels.push(buffer.getChannelData(c))
    if (channels.length === 0 || buffer.length === 0) throw new Error('the decoder returned no audio')
    return { channels, sampleRate: buffer.sampleRate, durationSec: buffer.length / buffer.sampleRate }
  } catch (error) {
    platformError = messageOf(error)
  }
  if (format === 'wav' || format === 'aiff') {
    try {
      const decoded = format === 'wav' ? decodeWav(bytes) : decodeAiff(bytes)
      const channels = decoded.channels.slice(0, 2)
      if (channels.length === 0 || channels[0].length === 0) throw new Error('the file contains no audio frames')
      return { channels, sampleRate: decoded.sampleRate, durationSec: channels[0].length / decoded.sampleRate }
    } catch (error) {
      throw new Error(`Could not decode the ${what} (${format.toUpperCase()}): ${messageOf(error)}`)
    }
  }
  throw new Error(
    `Could not decode the ${what}${format ? ` (${format})` : ' (unrecognised format)'}: ${platformError || 'the decoder rejected the file'}.`,
  )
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
  return decodeAudioBytes(bytes, `audio of ${name}`)
}
