import { describe, expect, it } from 'vitest'
import { seededRandom } from '../util'
import { WindowWriter, decoderSampleOf, planWindow, removedBefore, timelineFrames } from './timeline'
import type { DemuxedAudio, SampleRange } from './types'

/** A stream of `count` packets of `size` samples, whose pre-roll is `preroll` packets. */
function fakeStream(count: number, size: number, removed: SampleRange[], preroll = 0): DemuxedAudio {
  return {
    format: 'mp3',
    config: { codec: 'fake', sampleRate: 1000, numberOfChannels: 2 },
    packetCount: count,
    packet: () => new Uint8Array(0),
    packetStart: (i) => Math.max(0, Math.min(count, i)) * size,
    packetAt: (sample) => Math.max(0, Math.min(count - 1, Math.floor(sample / size))),
    prerollStart: (i) => Math.max(0, i - preroll),
    removed,
    notes: [],
  }
}

/** The record as a list of decoder sample indices: what a whole decode keeps, in order. */
function keptSamples(total: number, removed: SampleRange[]): number[] {
  const kept: number[] = []
  for (let s = 0; s < total; s++) if (!removed.some((r) => s >= r.start && s < r.end)) kept.push(s)
  return kept
}

/** Decodes a window through the writer with a fake decoder whose every sample is its own decoder index (+0.5 on the right). */
function decodeWindow(audio: DemuxedAudio, from: number, to: number, chunk: number): Float32Array[] {
  const plan = planWindow(audio, from, to)
  const writer = new WindowWriter(audio.removed, plan, 2)
  let produced = plan.decoderStart
  const end = plan.decoderStart + plan.decoderSamples
  while (produced < end) {
    const frames = Math.min(chunk, end - produced)
    const base = produced
    writer.accept(frames, (channel, sourceOffset, count, target, targetOffset) => {
      for (let i = 0; i < count; i++) target[targetOffset + i] = base + sourceOffset + i + (channel === 1 ? 0.5 : 0)
    })
    produced += frames
  }
  expect(writer.received).toBe(plan.decoderSamples)
  return writer.channels
}

describe('timeline arithmetic', () => {
  const removed = [
    { start: 0, end: 7 },
    { start: 40, end: 45 },
    { start: 95, end: 100 },
  ]
  it('counts the record and maps both ways', () => {
    const audio = fakeStream(10, 10, removed)
    expect(timelineFrames(audio)).toBe(100 - 17)
    const kept = keptSamples(100, removed)
    for (let frame = 0; frame < kept.length; frame++) {
      expect(decoderSampleOf(removed, frame)).toBe(kept[frame])
      expect(kept[frame] - removedBefore(removed, kept[frame])).toBe(frame)
    }
  })
  it('keeps everything when nothing is removed', () => {
    expect(timelineFrames(fakeStream(4, 576, []))).toBe(2304)
    expect(decoderSampleOf([], 123)).toBe(123)
  })
})

describe('planWindow and WindowWriter', () => {
  it('produce exactly the record frames asked for, for any window and chunking', () => {
    const random = seededRandom(7)
    for (let trial = 0; trial < 300; trial++) {
      const size = 1 + Math.floor(random() * 12)
      const count = 1 + Math.floor(random() * 30)
      const total = size * count
      // Up to three random removed ranges, sorted and disjoint.
      const cuts = Array.from({ length: Math.floor(random() * 6) }, () => Math.floor(random() * (total + 1))).sort((a, b) => a - b)
      const ranges: SampleRange[] = []
      for (let i = 0; i + 1 < cuts.length; i += 2) if (cuts[i + 1] > cuts[i] && (ranges.length === 0 || cuts[i] > ranges[ranges.length - 1].end)) ranges.push({ start: cuts[i], end: cuts[i + 1] })
      const audio = fakeStream(count, size, ranges, Math.floor(random() * 3))
      const kept = keptSamples(total, ranges)
      expect(timelineFrames(audio)).toBe(kept.length)
      const from = Math.floor(random() * (kept.length + 2)) - 1
      const to = from + Math.floor(random() * (kept.length + 2))
      const chunk = 1 + Math.floor(random() * 2 * size)
      const [left, right] = decodeWindow(audio, from, to, chunk)
      const a = Math.max(0, Math.min(kept.length, from))
      const b = Math.max(a, Math.min(kept.length, to))
      expect(left.length).toBe(b - a)
      for (let i = 0; i < b - a; i++) {
        expect(left[i]).toBe(kept[a + i])
        expect(right[i]).toBe(kept[a + i] + 0.5)
      }
    }
  })
  it('feeds the pre-roll and nothing past the window', () => {
    const audio = fakeStream(100, 1152, [{ start: 0, end: 1105 }], 5)
    const plan = planWindow(audio, 50_000, 60_000)
    expect(plan.feedTo).toBe(Math.floor((60_000 - 1 + 1105) / 1152) + 1)
    expect(plan.feedFrom).toBe(Math.floor((50_000 + 1105) / 1152) - 5)
    expect(plan.decoderStart).toBe(plan.feedFrom * 1152)
  })
  it('plans nothing for an empty window', () => {
    const plan = planWindow(fakeStream(10, 10, []), 50, 50)
    expect(plan.feedTo - plan.feedFrom).toBe(0)
    expect(plan.to - plan.from).toBe(0)
  })
})
