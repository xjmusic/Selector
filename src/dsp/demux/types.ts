/**
 * What a demuxer hands the streaming decoder (issue #16, step 5): the packets of one audio stream, the decoder
 * configuration, and exactly which decoded samples are part of the record.
 *
 * Why the last part matters: beat grids were detected on audio from Chromium's `decodeAudioData`. A decoder that
 * keeps the encoder's priming samples, or drops a few more, shifts every Drop and Break by 20–50 ms, which is a
 * train-wreck at a low swap. So every demuxer describes its file on **Chromium's timeline**: the decoder's raw
 * output (every sample of every packet, in order) minus the samples Chromium removes (`removed`). A golden test per
 * format checks the result against `decodeAudioData` at 0 samples (src/renderer/src/audio/streamGolden.ts).
 *
 * Pure (no WebCodecs types): src/dsp is also compiled for Node, where the unit tests run.
 */
import type { AudioFormat } from '@shared/types'

/** Decoder samples `[start, end)` (per channel), counted from the first sample of the first packet's output. */
export interface SampleRange {
  start: number
  end: number
}

/** `AudioDecoderConfig`, minus the DOM types. */
export interface StreamDecoderConfig {
  codec: string
  sampleRate: number
  numberOfChannels: number
  description?: Uint8Array
}

export interface DemuxedAudio {
  format: AudioFormat
  config: StreamDecoderConfig
  /** Packets (encoded chunks) in decode order. */
  packetCount: number
  /** The bytes of packet `i`: a view onto the file, never a copy. */
  packet(i: number): Uint8Array
  /** Decoder samples output before packet `i`'s (all packets' outputs, in order). `packetStart(packetCount)` is the total. */
  packetStart(i: number): number
  /** Index of the packet whose output holds decoder sample `sample` (clamped to the packets). */
  packetAt(sample: number): number
  /**
   * First packet to feed the decoder so that packet `i` comes out exactly as it does in a decode of the whole file:
   * codecs with state across packets (MP3's bit reservoir and overlapping transforms) need a pre-roll.
   */
  prerollStart(i: number): number
  /** Decoder samples that are not part of the record (encoder priming, padding), sorted and disjoint. */
  removed: readonly SampleRange[]
  /** Why the file is on the timeline it is on, for the log ("LAME gapless: 576 + 529 priming, 756 padding"). */
  notes: string[]
}

/**
 * A file this demuxer will not stream: an unusual stream, a header it does not know, a file it cannot trust to come
 * out on Chromium's timeline. The caller decodes it the slow way instead (Chromium's whole-file decoder), and says so.
 */
export class DemuxRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DemuxRefusal'
  }
}

export const isDemuxRefusal = (error: unknown): error is DemuxRefusal => error instanceof DemuxRefusal
