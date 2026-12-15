/**
 * From a decoder's raw output to the record's timeline, and back (issue #16, step 5).
 *
 * The decoder emits every sample of every packet it is fed. The record is that output minus the samples the
 * demuxer marks as removed (priming at the start, padding at the end). A window of the record, `[from, to)` in
 * record frames, is decoded by feeding the packets that cover it, plus a pre-roll, and keeping only the samples
 * that map into the window. All of that arithmetic lives here, apart from WebCodecs, so it is tested in Node to the
 * sample (`timeline.test.ts`).
 */
import type { DemuxedAudio, SampleRange } from './types'

/** Record frames in the stream: the decoder's whole output less what is removed. */
export function timelineFrames(audio: Pick<DemuxedAudio, 'packetCount' | 'packetStart' | 'removed'>): number {
  const total = audio.packetStart(audio.packetCount)
  return Math.max(0, total - removedBefore(audio.removed, total))
}

/** Removed decoder samples before decoder sample `sample`. */
export function removedBefore(removed: readonly SampleRange[], sample: number): number {
  let count = 0
  for (const range of removed) {
    if (range.start >= sample) break
    count += Math.min(range.end, sample) - range.start
  }
  return count
}

/** The decoder sample that becomes record frame `frame` (which must be inside the record). */
export function decoderSampleOf(removed: readonly SampleRange[], frame: number): number {
  // Walk the removed ranges in order: each one that starts at or before the sample found so far pushes it on.
  let sample = frame
  for (const range of removed) {
    if (range.start > sample) break
    sample += range.end - range.start
  }
  return sample
}

export interface WindowPlan {
  /** Record frames wanted: `[from, to)`, clamped to the record. */
  from: number
  to: number
  /** Packets to feed: `[feedFrom, feedTo)`, pre-roll included. */
  feedFrom: number
  feedTo: number
  /** Decoder sample at which the output of packet `feedFrom` starts. */
  decoderStart: number
  /** Decoder samples the fed packets will produce, all told. */
  decoderSamples: number
}

/** Which packets to feed for record frames `[from, to)`. An empty window feeds nothing. */
export function planWindow(audio: DemuxedAudio, from: number, to: number): WindowPlan {
  const frames = timelineFrames(audio)
  const start = Math.max(0, Math.min(frames, Math.floor(from)))
  const end = Math.max(start, Math.min(frames, Math.ceil(to)))
  if (end <= start) return { from: start, to: start, feedFrom: 0, feedTo: 0, decoderStart: 0, decoderSamples: 0 }
  const first = audio.packetAt(decoderSampleOf(audio.removed, start))
  const last = audio.packetAt(decoderSampleOf(audio.removed, end - 1))
  const feedFrom = Math.max(0, Math.min(first, audio.prerollStart(first)))
  const feedTo = last + 1
  const decoderStart = audio.packetStart(feedFrom)
  return { from: start, to: end, feedFrom, feedTo, decoderStart, decoderSamples: audio.packetStart(feedTo) - decoderStart }
}

/** Copies `count` frames of one channel of a decoded chunk, from `sourceOffset` on, into `target` at `targetOffset`. */
export type CopyFrames = (channel: number, sourceOffset: number, count: number, target: Float32Array, targetOffset: number) => void

/**
 * Places the decoder's output, chunk by chunk, into preallocated window arrays. Chunks must arrive in order (the
 * decoder's output order); each covers the next `frames` decoder samples. Samples outside the window or removed
 * from the record are skipped without being copied.
 */
export class WindowWriter {
  /** The next decoder sample expected. */
  private cursor: number
  readonly channels: Float32Array[]

  constructor(
    private readonly removed: readonly SampleRange[],
    readonly plan: WindowPlan,
    channelCount: number,
  ) {
    this.cursor = plan.decoderStart
    this.channels = Array.from({ length: Math.max(1, channelCount) }, () => new Float32Array(plan.to - plan.from))
  }

  /** Decoder samples received so far, relative to the plan's start. */
  get received(): number {
    return this.cursor - this.plan.decoderStart
  }

  accept(frames: number, copy: CopyFrames): void {
    const chunkStart = this.cursor
    const chunkEnd = chunkStart + Math.max(0, frames)
    this.cursor = chunkEnd
    // The chunk's samples, cut at every removed range, each kept run mapped to the record and clipped to the window.
    let sample = chunkStart
    while (sample < chunkEnd) {
      const range = this.removed.find((r) => r.end > sample && r.start < chunkEnd)
      if (range && range.start <= sample) {
        sample = Math.min(chunkEnd, range.end)
        continue
      }
      const runEnd = range ? range.start : chunkEnd
      const frame = sample - removedBefore(this.removed, sample)
      const from = Math.max(frame, this.plan.from)
      const to = Math.min(frame + (runEnd - sample), this.plan.to)
      if (to > from) {
        const sourceOffset = sample - chunkStart + (from - frame)
        for (let c = 0; c < this.channels.length; c++) copy(c, sourceOffset, to - from, this.channels[c], from - this.plan.from)
      }
      sample = runEnd
    }
  }
}
