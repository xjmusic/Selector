/**
 * Decoding only a window of a WAV or AIFF file, from bytes read by range (issue #16, step 4).
 *
 * A deck plays a window of its record: from just before the Preprime Break to the late runway after the mix-out
 * (core/timeline.ts, step 3). Decoding the whole file to keep that window meant holding the whole file (106 MB for
 * ten minutes of 16-bit 44.1 kHz stereo) and the whole decoded record (212 MB of Float32) for a moment. Here the
 * header is read first (a few kilobytes), then only the window's bytes, as a stream of pieces that are decoded as
 * they arrive into arrays allocated once at the window's size. No whole file and no whole decoded record ever exist.
 *
 * The bytes come through a `RangeReader`: in the app, HTTP Range requests to the media protocol (see
 * src/renderer/src/audio/rangeReader.ts); in the tests, a file in memory cut into pieces of any size.
 */
import { clampFrameRange, frameBytesOf, readFramesInto, scanPcmLayout, type FrameRange, type PcmLayout } from './decode'

/** What one ranged read gives: the file's size, and the bytes asked for, in order, in pieces of any size. */
export interface RangeRead {
  size: number
  pieces: AsyncIterable<Uint8Array>
}

/**
 * Reads bytes `[offset, offset + length)` of one file; fewer at the end of the file, none past it. The pieces must
 * be exactly those bytes, in order (a reader over a server that ignores Range skips what comes before them).
 */
export interface RangeReader {
  read(offset: number, length: number): Promise<RangeRead>
}

/** How much is read at a time while looking for the header: most files have it all in the first few hundred bytes. */
export const HEADER_PROBE_BYTES = 64 * 1024
/**
 * Reads the header may take before the file is given up on. An AIFF's chunk headers are all read (its COMM chunk may
 * follow the sound data), each read takes a probe's worth, so this is a file with dozens of scattered chunks: not
 * something an encoder writes.
 */
export const MAX_HEADER_READS = 32

export interface PcmWindow {
  /** The window's frames, at most `maxChannels` channels, at the file's own rate. */
  channels: Float32Array[]
  sampleRate: number
  /** The file's frame that `channels[c][0]` is. */
  startFrame: number
  /** Frames in the whole file. */
  totalFrames: number
  /** Bytes read from the file, header included. */
  bytesRead: number
}

export interface PcmWindowOptions {
  /** Channels decoded (the first ones); a deck plays two. Default: all. */
  maxChannels?: number
  /** Checked between pieces: an aborted read stops and rejects with the signal's reason. */
  signal?: AbortSignal
}

async function collect(read: RangeRead, limit: number): Promise<Uint8Array> {
  const out = new Uint8Array(limit)
  let filled = 0
  for await (const piece of read.pieces) {
    const take = Math.min(piece.length, limit - filled)
    out.set(piece.subarray(0, take), filled)
    filled += take
    if (filled >= limit) break
  }
  return filled === limit ? out : out.subarray(0, filled)
}

/** Reads the header through `reader` until the layout is known: the bytes it needs, a probe at a time. */
export async function readPcmLayout(reader: RangeReader, signal?: AbortSignal): Promise<{ layout: PcmLayout; size: number; bytesRead: number }> {
  const held: { offset: number; bytes: Uint8Array }[] = []
  const lookup = (offset: number, length: number): DataView | null => {
    for (const { offset: from, bytes } of held) {
      if (offset >= from && offset + length <= from + bytes.length) return new DataView(bytes.buffer, bytes.byteOffset + offset - from, length)
    }
    return null
  }
  let size = -1
  let bytesRead = 0
  for (let reads = 0; reads <= MAX_HEADER_READS; reads++) {
    signal?.throwIfAborted()
    if (size >= 0) {
      const scan = scanPcmLayout(lookup, size)
      if ('layout' in scan) return { layout: scan.layout, size, bytesRead }
      const length = Math.max(scan.need.length, Math.min(HEADER_PROBE_BYTES, size - scan.need.offset))
      const read = await reader.read(scan.need.offset, length)
      if (read.size !== size) throw new Error('The audio file changed while it was being read')
      const bytes = await collect(read, length)
      if (bytes.length < scan.need.length) throw new Error('The audio file ended in the middle of its header')
      held.push({ offset: scan.need.offset, bytes })
      bytesRead += bytes.length
    } else {
      const read = await reader.read(0, HEADER_PROBE_BYTES)
      size = read.size
      const bytes = await collect(read, Math.min(HEADER_PROBE_BYTES, size))
      held.push({ offset: 0, bytes })
      bytesRead += bytes.length
    }
  }
  throw new Error(`The audio file's header is spread over more than ${MAX_HEADER_READS} places`)
}

/**
 * Decodes frames `range` (clamped to the file) of the WAV or AIFF file behind `reader`: sample for sample what the
 * whole-file decoders (`decodeWav`, `decodeAiff`) give for those frames, holding only the window and one piece at a
 * time. Throws for anything those decoders refuse, and when the file is shorter than its header says.
 *
 * `range` may also be a function of the layout (its rate and length), for a caller that knows the window in seconds.
 */
export async function decodePcmWindow(
  reader: RangeReader,
  range: Partial<FrameRange> | ((layout: PcmLayout) => Partial<FrameRange>),
  options: PcmWindowOptions = {},
): Promise<PcmWindow> {
  const { signal } = options
  const { layout, size, bytesRead: headerBytes } = await readPcmLayout(reader, signal)
  const { start, end } = clampFrameRange(typeof range === 'function' ? range(layout) : range, layout.frames)
  const frames = end - start
  const channels: Float32Array[] = []
  for (let c = 0; c < Math.min(layout.channelCount, options.maxChannels ?? Number.POSITIVE_INFINITY); c++) channels.push(new Float32Array(frames))
  const result = (bytesRead: number): PcmWindow => ({ channels, sampleRate: layout.sampleRate, startFrame: start, totalFrames: layout.frames, bytesRead })
  if (frames === 0) return result(headerBytes)

  const frameBytes = frameBytesOf(layout)
  const wanted = frames * frameBytes
  const read = await reader.read(layout.dataOffset + start * frameBytes, wanted)
  // The layout is only good for the file it was read from: a file replaced between the two reads (re-imported, say)
  // would be decoded with the old one's offsets and format.
  if (read.size !== size) throw new Error('The audio file changed while it was being read')
  // A frame split between two pieces is put together here; pieces are often 64 KiB, and no frame size divides that.
  const carry = new Uint8Array(frameBytes)
  const carryView = new DataView(carry.buffer)
  let carried = 0
  let written = 0
  let received = 0
  for await (const piece of read.pieces) {
    signal?.throwIfAborted()
    let p = 0
    const usable = Math.min(piece.length, wanted - received)
    received += usable
    if (carried > 0) {
      const take = Math.min(frameBytes - carried, usable)
      carry.set(piece.subarray(0, take), carried)
      carried += take
      p = take
      if (carried < frameBytes) continue
      readFramesInto(carryView, 0, layout, channels, written, 1)
      written += 1
      carried = 0
    }
    const whole = Math.floor((usable - p) / frameBytes)
    if (whole > 0) {
      readFramesInto(new DataView(piece.buffer, piece.byteOffset, piece.byteLength), p, layout, channels, written, whole)
      written += whole
      p += whole * frameBytes
    }
    if (p < usable) {
      carry.set(piece.subarray(p, usable), 0)
      carried = usable - p
    }
    if (received >= wanted) break
  }
  if (written < frames) throw new Error(`The audio file ended early: ${written} of ${frames} frames could be read`)
  return result(headerBytes + received)
}

/** A reader over a file held in memory, in pieces of `pieceBytes` (tests, and callers that already hold the file). */
export function memoryRangeReader(file: ArrayBuffer | Uint8Array, pieceBytes = 64 * 1024, onRead?: (offset: number, length: number) => void): RangeReader {
  const bytes = file instanceof Uint8Array ? file : new Uint8Array(file)
  return {
    read(offset, length) {
      onRead?.(offset, length)
      const from = Math.min(Math.max(0, offset), bytes.length)
      const to = Math.min(bytes.length, from + Math.max(0, length))
      async function* pieces(): AsyncGenerator<Uint8Array> {
        for (let p = from; p < to; p += pieceBytes) yield bytes.slice(p, Math.min(to, p + pieceBytes))
      }
      return Promise.resolve({ size: bytes.length, pieces: pieces() })
    },
  }
}
