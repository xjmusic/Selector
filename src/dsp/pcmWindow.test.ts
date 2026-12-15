import { describe, expect, it } from 'vitest'
import { decodeAiff, decodePcmFile, decodeWav, scanPcmLayout } from './decode'
import { HEADER_PROBE_BYTES, decodePcmWindow, memoryRangeReader, readPcmLayout } from './pcmWindow'
import { frameSpan } from './span'
import { buildPcmFile, describeSpec, type PcmSpec } from './testing/pcmFiles'

import { expectSameChannels } from './testing/sameChannels'

const whole = (file: Uint8Array): { channels: Float32Array[]; sampleRate: number } => decodePcmFile(file)

const FRAMES = 1500

/** Every sample format the decoders read, in mono and stereo, and the chunk layouts real files have. */
const SPECS: PcmSpec[] = [
  ...([1, 2, 3, 4] as const).flatMap((bytes) => [1, 2].map((channels): PcmSpec => ({ container: 'wav', bytes, channels, frames: FRAMES }))),
  ...([4, 8] as const).flatMap((bytes) => [1, 2].map((channels): PcmSpec => ({ container: 'wav', bytes, float: true, channels, frames: FRAMES }))),
  { container: 'wav', bytes: 3, channels: 2, frames: FRAMES, extensible: true, sampleRate: 96000 },
  { container: 'wav', bytes: 4, float: true, channels: 2, frames: FRAMES, extensible: true, sampleRate: 48000 },
  { container: 'wav', bytes: 3, bits: 20, channels: 2, frames: FRAMES },
  { container: 'wav', bytes: 2, channels: 3, frames: FRAMES },
  { container: 'wav', bytes: 2, channels: 2, frames: FRAMES, chunksBefore: [3, 17], chunksAfter: [5, 100] },
  { container: 'wav', bytes: 3, channels: 1, frames: FRAMES, chunksBefore: [1], chunksAfter: [7] },
  { container: 'wav', bytes: 2, channels: 2, frames: FRAMES, dataSize: 0 },
  { container: 'wav', bytes: 2, channels: 2, frames: FRAMES, dataSize: 0xffffffff },
  // A header bigger than one probe: the windowed reader must go back for the format chunk.
  { container: 'wav', bytes: 2, channels: 2, frames: FRAMES, chunksBefore: [HEADER_PROBE_BYTES + 1001] },
  ...([1, 2, 3, 4] as const).flatMap((bytes) => [1, 2].map((channels): PcmSpec => ({ container: 'aiff', bytes, channels, frames: FRAMES }))),
  ...([1, 2, 3, 4] as const).map((bytes): PcmSpec => ({ container: 'aiff', compression: 'NONE', bytes, channels: 2, frames: FRAMES })),
  ...([2, 3, 4] as const).flatMap((bytes) => [1, 2].map((channels): PcmSpec => ({ container: 'aiff', compression: 'sowt', bytes, channels, frames: FRAMES }))),
  { container: 'aiff', compression: 'fl32', bytes: 4, float: true, channels: 2, frames: FRAMES },
  { container: 'aiff', compression: 'fl64', bytes: 8, float: true, channels: 1, frames: FRAMES },
  { container: 'aiff', bytes: 3, bits: 20, channels: 2, frames: FRAMES },
  { container: 'aiff', bytes: 2, channels: 2, frames: FRAMES, ssndOffset: 6 },
  { container: 'aiff', bytes: 2, channels: 2, frames: FRAMES, soundFirst: true },
  { container: 'aiff', compression: 'sowt', bytes: 2, channels: 2, frames: FRAMES, soundFirst: true, chunksBefore: [9], chunksAfter: [3, 1] },
  { container: 'aiff', bytes: 2, channels: 2, frames: FRAMES, chunksBefore: [13], chunksAfter: [21] },
  // COMM after sound data that is longer than a probe: the scan reads the chunk headers beyond it by range.
  { container: 'aiff', bytes: 2, channels: 2, frames: 40000, soundFirst: true, chunksAfter: [11] },
]

/** Ranges of every kind: whole, either end, the middle, one frame, empty, beyond the audio, not numbers. */
const RANGES = (frames: number): { start?: number; end?: number }[] => [
  {},
  { start: 0, end: frames },
  { start: 0, end: 1 },
  { start: frames - 1, end: frames },
  { start: 377, end: 1123 },
  { start: 1, end: frames - 1 },
  { start: 500, end: 500 },
  { start: 900, end: 200 },
  { start: -50, end: frames + 50 },
  { start: frames + 10, end: frames + 20 },
  { start: 10.7, end: 20.2 },
  { start: Number.NaN, end: 33 },
  { start: 33, end: Number.POSITIVE_INFINITY },
]

/** Piece sizes a network may deliver: tiny, prime, never a whole number of frames, and big. */
const PIECES = [1, 7, 4093, 65536]

describe('decodeWav / decodeAiff with a frame range', () => {
  it.each(SPECS.map((spec) => [describeSpec(spec), spec] as const))('%s: each range is exactly that slice of the whole decode', (_name, spec) => {
    const file = buildPcmFile(spec)
    const full = whole(file)
    const decode = spec.container === 'wav' ? decodeWav : decodeAiff
    for (const range of RANGES(spec.frames)) {
      const start = Number.isNaN(range.start ?? 0) ? 0 : Math.min(spec.frames, Math.max(0, Math.floor(range.start ?? 0)))
      const end = Math.max(start, Math.min(spec.frames, Math.max(0, Math.floor(range.end ?? spec.frames))))
      const part = decode(file, range)
      expect(part.sampleRate).toBe(full.sampleRate)
      expectSameChannels(
        part.channels,
        full.channels.map((channel) => channel.slice(start, end)),
      )
    }
  })
})

describe('decodePcmWindow (ranged reads)', () => {
  it.each(SPECS.map((spec) => [describeSpec(spec), spec] as const))('%s: equals the slice of the whole decode, sample-exact', async (_name, spec) => {
    const file = buildPcmFile(spec)
    const full = whole(file)
    for (const pieces of PIECES) {
      for (const range of RANGES(spec.frames)) {
        const window = await decodePcmWindow(memoryRangeReader(file, pieces), range)
        const start = window.startFrame
        expect(window.sampleRate).toBe(full.sampleRate)
        expect(window.totalFrames).toBe(full.channels[0].length)
        expectSameChannels(
          window.channels,
          full.channels.map((channel) => channel.slice(start, start + window.channels[0].length)),
        )
        // The same frames the whole-file decoder takes for the same range.
        const decode = spec.container === 'wav' ? decodeWav : decodeAiff
        expect(window.channels[0].length).toBe(decode(file, range).channels[0].length)
      }
    }
  })

  it('reads only the header and the window, and decodes only the channels asked for', async () => {
    const spec: PcmSpec = { container: 'wav', bytes: 2, channels: 4, frames: 48000, chunksBefore: [33] }
    const file = buildPcmFile(spec)
    const reads: [number, number][] = []
    const layout = (scanPcmLayout((offset, length) => new DataView(file.buffer, offset, length), file.length) as { layout: { dataOffset: number } }).layout
    const window = await decodePcmWindow(memoryRangeReader(file, 4096, (offset, length) => reads.push([offset, length])), { start: 10000, end: 10100 }, { maxChannels: 2 })
    expect(window.channels).toHaveLength(2)
    const full = whole(file)
    expectSameChannels(window.channels, [full.channels[0].slice(10000, 10100), full.channels[1].slice(10000, 10100)])
    // One probe for the header, then exactly the window's bytes.
    expect(reads).toEqual([
      [0, HEADER_PROBE_BYTES],
      [layout.dataOffset + 10000 * 8, 100 * 8],
    ])
    expect(window.bytesRead).toBe(Math.min(HEADER_PROBE_BYTES, file.length) + 800)
  })

  it('turns seconds into frames with the file rate, through a function of the layout', async () => {
    const file = buildPcmFile({ container: 'aiff', compression: 'sowt', bytes: 2, channels: 2, frames: 44100, sampleRate: 44100 })
    const window = await decodePcmWindow(memoryRangeReader(file), (layout) => frameSpan(0.25, 0.5, layout.sampleRate, layout.frames))
    expect(window.startFrame).toBe(11025)
    expect(window.channels[0].length).toBe(22050 - 11025)
    const toEnd = await decodePcmWindow(memoryRangeReader(file), (layout) => frameSpan(0.9, Number.POSITIVE_INFINITY, layout.sampleRate, layout.frames))
    expect(toEnd.startFrame + toEnd.channels[0].length).toBe(44100)
  })

  it('rejects a file that ends before its header says, and stops when aborted', async () => {
    const file = buildPcmFile({ container: 'wav', bytes: 2, channels: 2, frames: 1000 })
    // A reader whose stream stops early (a file shortened between the header read and the window read).
    const base = memoryRangeReader(file, 100)
    const short = {
      read: async (offset: number, length: number) => {
        const read = await base.read(offset, length)
        return offset === 0 ? read : { size: read.size, pieces: (await memoryRangeReader(file.slice(0, offset + 400), 100).read(offset, length)).pieces }
      },
    }
    await expect(decodePcmWindow(short, { start: 0, end: 1000 })).rejects.toThrow(/ended early/)
    const abort = new AbortController()
    abort.abort(new Error('stopped'))
    await expect(decodePcmWindow(memoryRangeReader(file), {}, { signal: abort.signal })).rejects.toThrow(/stopped/)
  })

  it('refuses a file that changed size between the header read and the window read', async () => {
    const file = buildPcmFile({ container: 'wav', bytes: 2, channels: 2, frames: 1000 })
    const longer = buildPcmFile({ container: 'wav', bytes: 2, channels: 2, frames: 2000 })
    const base = memoryRangeReader(file)
    // The header comes from the old file, the window from its replacement.
    const replaced = { read: (offset: number, length: number) => (offset === 0 ? base.read(offset, length) : memoryRangeReader(longer).read(offset, length)) }
    await expect(decodePcmWindow(replaced, { start: 10, end: 500 })).rejects.toThrow(/changed while/)
  })

  it('gives up on a header scattered over too many places', async () => {
    // Forty chunks of a probe and more each, before the format chunk: every one a read of its own.
    const spec: PcmSpec = { container: 'wav', bytes: 2, channels: 1, frames: 10, chunksBefore: Array.from({ length: 40 }, () => HEADER_PROBE_BYTES + 1) }
    await expect(readPcmLayout(memoryRangeReader(buildPcmFile(spec)))).rejects.toThrow(/more than/)
  })
})

describe('decodePcmWindow on truncated and corrupt files', () => {
  /** Either both throw, or both give the same samples: the windowed decoder never reads a file differently. */
  async function agree(file: Uint8Array, range: { start: number; end: number }): Promise<void> {
    let expected: Float32Array[] | null = null
    try {
      const decoded = decodePcmFile(file)
      expected = decoded.channels.slice(0, 2).map((channel) => channel.slice(range.start, range.end))
    } catch {
      expected = null
    }
    let actual: Float32Array[] | null = null
    let failure: unknown = null
    try {
      actual = (await decodePcmWindow(memoryRangeReader(file, 333), range, { maxChannels: 2 })).channels
    } catch (error) {
      failure = error
    }
    if (expected === null) {
      expect(actual).toBeNull()
      // A refusal is always an Error with a message, never a RangeError from reading past a view, nor a hang.
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).name).toBe('Error')
    } else {
      expect(failure).toBeNull()
      expectSameChannels(actual!, expected)
    }
  }

  it.each(
    (
      [
        { container: 'wav', bytes: 2, channels: 2, frames: 40, chunksBefore: [5], chunksAfter: [3] },
        { container: 'wav', bytes: 3, channels: 1, frames: 40, extensible: true },
        { container: 'aiff', bytes: 2, channels: 2, frames: 40, soundFirst: true, chunksAfter: [5] },
        { container: 'aiff', compression: 'sowt', bytes: 3, channels: 2, frames: 40, ssndOffset: 4 },
      ] as PcmSpec[]
    ).map((spec) => [describeSpec(spec), spec] as const),
  )('%s: cut short at every length', async (_name, spec) => {
    const file = buildPcmFile(spec)
    for (let length = 0; length <= file.length; length++) await agree(file.slice(0, length), { start: 5, end: 30 })
  })

  it.each(
    (
      [
        { container: 'wav', bytes: 2, channels: 2, frames: 40, chunksBefore: [5] },
        { container: 'aiff', compression: 'sowt', bytes: 2, channels: 2, frames: 40, soundFirst: true },
        { container: 'aiff', bytes: 3, channels: 1, frames: 40 },
      ] as PcmSpec[]
    ).map((spec) => [describeSpec(spec), spec] as const),
  )('%s: random bytes of the header corrupted', async (_name, spec) => {
    const file = buildPcmFile(spec)
    let seed = 12345
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return seed / 0x100000000
    }
    for (let trial = 0; trial < 400; trial++) {
      const copy = file.slice()
      const hits = 1 + Math.floor(random() * 3)
      for (let h = 0; h < hits; h++) copy[Math.floor(random() * Math.min(copy.length, 80))] = Math.floor(random() * 256)
      await agree(copy, { start: 3, end: 37 })
    }
  })
})
