/**
 * WAV and AIFF codecs.
 *
 * Chromium's decodeAudioData cannot read AIFF, which is what Beatport sells
 * for lossless purchases, so the renderer falls back to these decoders. WAV
 * is covered too so that both lossless formats take the same exact path.
 */
import type { AudioFormat } from '@shared/types'

export interface DecodedAudio {
  channels: Float32Array[]
  sampleRate: number
}

type Bytes = ArrayBuffer | ArrayBufferView

type SampleKind = 'int' | 'float'

function viewOf(data: Bytes): DataView {
  if (ArrayBuffer.isView(data)) return new DataView(data.buffer, data.byteOffset, data.byteLength)
  return new DataView(data)
}

function fourCC(view: DataView, offset: number): string {
  if (offset + 4 > view.byteLength) return ''
  return String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
}

/**
 * Where a WAV or AIFF file keeps its samples and how they are stored: everything needed to decode any range of
 * frames without the rest of the file. Read from the header alone (see `scanPcmLayout`), so a deck can decode only
 * the window it plays from bytes read with an HTTP Range request (issue #16, step 4).
 */
export interface PcmLayout {
  container: 'wav' | 'aiff'
  channelCount: number
  sampleRate: number
  /** Bytes one sample occupies in the file (the container size: 20-bit audio sits in 3). */
  bytesPerSample: number
  kind: SampleKind
  littleEndian: boolean
  /** 8-bit WAV is unsigned, 8-bit AIFF signed. */
  unsigned8: boolean
  /** Byte offset of frame 0 in the file. */
  dataOffset: number
  /** Frames the file holds: what its header declares, cut to the bytes that are really there. */
  frames: number
}

/** Frames `start` (inclusive) to `end` (exclusive) of a file. */
export interface FrameRange {
  start: number
  end: number
}

/** Bytes per frame (all channels) in the file. */
export const frameBytesOf = (layout: Pick<PcmLayout, 'bytesPerSample' | 'channelCount'>): number => layout.bytesPerSample * layout.channelCount

/** A range clamped to `[0, frames]`, whole frames, never inverted; a value that is not a number means "from the start" or "to the end". */
export function clampFrameRange(range: Partial<FrameRange> | undefined, frames: number): FrameRange {
  const pick = (value: number | undefined, fallback: number): number =>
    value === undefined || Number.isNaN(value) ? fallback : Math.min(frames, Math.max(0, Math.floor(value)))
  const start = pick(range?.start, 0)
  return { start, end: Math.max(start, pick(range?.end, frames)) }
}

function checkSampleFormat(channelCount: number, bytesPerSample: number, kind: SampleKind): void {
  if (channelCount < 1) throw new Error('Audio file declares no channels')
  if (kind === 'float' ? bytesPerSample !== 4 && bytesPerSample !== 8 : bytesPerSample < 1 || bytesPerSample > 4) {
    throw new Error(`Unsupported sample size: ${bytesPerSample * 8}-bit ${kind}`)
  }
}

/**
 * De-interleaves `frames` frames of raw PCM, starting at byte `p` of `view`, into `out` from index `at` on, as
 * normalised floats. Only the first `out.length` channels are read; the stride is always the file's whole frame.
 * The one sample reader of both the whole-file and the windowed decoders, so the two cannot disagree on a sample.
 */
export function readFramesInto(view: DataView, p: number, layout: PcmLayout, out: readonly Float32Array[], at: number, frames: number): void {
  const { bytesPerSample, kind, littleEndian, unsigned8 } = layout
  const frameBytes = frameBytesOf(layout)
  const channelCount = Math.min(out.length, layout.channelCount)
  for (let c = 0; c < channelCount; c++) {
    const channel = out[c]
    let q = p + c * bytesPerSample
    const end = at + frames
    if (kind === 'float') {
      if (bytesPerSample === 4) for (let i = at; i < end; i++, q += frameBytes) channel[i] = view.getFloat32(q, littleEndian)
      else for (let i = at; i < end; i++, q += frameBytes) channel[i] = view.getFloat64(q, littleEndian)
    } else if (bytesPerSample === 1) {
      if (unsigned8) for (let i = at; i < end; i++, q += frameBytes) channel[i] = (view.getUint8(q) - 128) / 128
      else for (let i = at; i < end; i++, q += frameBytes) channel[i] = view.getInt8(q) / 128
    } else if (bytesPerSample === 2) {
      for (let i = at; i < end; i++, q += frameBytes) channel[i] = view.getInt16(q, littleEndian) / 32768
    } else if (bytesPerSample === 3) {
      for (let i = at; i < end; i++, q += frameBytes) {
        const b0 = view.getUint8(q)
        const b1 = view.getUint8(q + 1)
        const b2 = view.getUint8(q + 2)
        const v = littleEndian ? b0 | (b1 << 8) | (b2 << 16) : b2 | (b1 << 8) | (b0 << 16)
        // Shift up and back down to sign-extend the 24-bit value.
        channel[i] = ((v << 8) >> 8) / 8388608
      }
    } else {
      for (let i = at; i < end; i++, q += frameBytes) channel[i] = view.getInt32(q, littleEndian) / 2147483648
    }
  }
}

/** Decodes a range of frames (default: all) of a file held whole in `view`, at most `maxChannels` channels. */
function decodeFrames(view: DataView, layout: PcmLayout, range?: Partial<FrameRange>, maxChannels = Number.POSITIVE_INFINITY): Float32Array[] {
  const { start, end } = clampFrameRange(range, layout.frames)
  const channels: Float32Array[] = []
  for (let c = 0; c < Math.min(layout.channelCount, maxChannels); c++) channels.push(new Float32Array(end - start))
  readFramesInto(view, layout.dataOffset + start * frameBytesOf(layout), layout, channels, 0, end - start)
  return channels
}

/** Thrown inside a scan when the header bytes it needs are not held yet; `scanPcmLayout` turns it into a `need`. */
class NeedBytes {
  constructor(
    readonly offset: number,
    readonly length: number,
  ) {}
}

/**
 * Header bytes `[offset, offset + length)` of the file as a view of exactly that length, or null when the caller
 * does not hold them (yet). Never asked for bytes beyond the file's size.
 */
export type HeaderBytes = (offset: number, length: number) => DataView | null

/** The layout, or which bytes of the file the scan needs next to get on (read them, then scan again). */
export type LayoutScan = { layout: PcmLayout } | { need: { offset: number; length: number } }

type At = (offset: number, length: number) => DataView

function atOf(read: HeaderBytes, fileSize: number, what: string): At {
  return (offset, length) => {
    if (offset < 0 || offset + length > fileSize) throw new Error(`${what}: the header is cut short`)
    const view = read(offset, length)
    if (!view) throw new NeedBytes(offset, length)
    return view
  }
}

/**
 * Finds the layout of a WAV or AIFF file of `fileSize` bytes from its header, reading only through `read`. Walks the
 * chunks the way `decodeWav` and `decodeAiff` always have (the same rules, the same errors), so the windowed decode
 * and the whole-file decode agree on every file. Throws for a file neither decoder reads.
 */
export function scanPcmLayout(read: HeaderBytes, fileSize: number): LayoutScan {
  try {
    const head = fileSize >= 12 ? atOf(read, fileSize, 'Audio file')(0, 12) : null
    const id = head ? fourCC(head, 0) : ''
    if (id === 'RIFF') return { layout: scanWav(atOf(read, fileSize, 'WAV'), fileSize) }
    if (id === 'FORM') return { layout: scanAiff(atOf(read, fileSize, 'AIFF'), fileSize) }
    throw new Error('Not a WAV or AIFF file')
  } catch (error) {
    if (error instanceof NeedBytes) return { need: { offset: error.offset, length: error.length } }
    throw error
  }
}

/** A reader over a whole file in memory. */
function wholeFile(view: DataView): HeaderBytes {
  return (offset, length) => new DataView(view.buffer, view.byteOffset + offset, length)
}

/** The layout of a file held whole. */
function layoutOfWhole(view: DataView, scan: (at: At, size: number) => PcmLayout, what: string): PcmLayout {
  return scan(atOf(wholeFile(view), view.byteLength, what), view.byteLength)
}

const WAVE_FORMAT_PCM = 1
const WAVE_FORMAT_IEEE_FLOAT = 3
const WAVE_FORMAT_EXTENSIBLE = 0xfffe

/**
 * The sample rate of a WAV file that `decodeWav` can read, from its header
 * alone; null for anything else (not a WAV, a compressed WAV, a sample size
 * `decodeWav` refuses). Lets a caller decide where to decode a file without
 * reading its audio.
 */
export function plainWavSampleRate(data: Bytes): number | null {
  const view = viewOf(data)
  if (fourCC(view, 0) !== 'RIFF' || fourCC(view, 8) !== 'WAVE') return null
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (fourCC(view, offset) === 'fmt ') {
      if (size < 16 || body + 16 > view.byteLength) return null
      let format = view.getUint16(body, true)
      const channelCount = view.getUint16(body + 2, true)
      const sampleRate = view.getUint32(body + 4, true)
      const blockAlign = view.getUint16(body + 12, true)
      const bits = view.getUint16(body + 14, true)
      if (format === WAVE_FORMAT_EXTENSIBLE) {
        if (size < 40 || body + 26 > view.byteLength) return null
        format = view.getUint16(body + 24, true)
      }
      if (channelCount < 1 || !(sampleRate > 0)) return null
      const bytesPerSample = blockAlign > 0 ? blockAlign / channelCount : Math.ceil(bits / 8)
      if (!Number.isInteger(bytesPerSample)) return null
      if (format === WAVE_FORMAT_IEEE_FLOAT) return bytesPerSample === 4 || bytesPerSample === 8 ? sampleRate : null
      if (format === WAVE_FORMAT_PCM) return bytesPerSample >= 1 && bytesPerSample <= 4 ? sampleRate : null
      return null
    }
    if (fourCC(view, offset) === 'data') return null
    offset = body + size + (size & 1)
  }
  return null
}

/** The layout of a RIFF/WAVE file; see `scanPcmLayout`. */
function scanWav(at: At, size: number): PcmLayout {
  if (size < 12) throw new Error('Not a WAV file')
  const head = at(0, 12)
  if (fourCC(head, 0) !== 'RIFF' || fourCC(head, 8) !== 'WAVE') throw new Error('Not a WAV file')
  let format = 0
  let channelCount = 0
  let sampleRate = 0
  let bytesPerSample = 0
  let haveFormat = false
  let offset = 12
  while (offset + 8 <= size) {
    const header = at(offset, 8)
    const id = fourCC(header, 0)
    const chunkSize = header.getUint32(4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      if (chunkSize < 16) throw new Error('WAV: fmt chunk too short')
      const fmt = at(body, Math.min(chunkSize, 40))
      format = fmt.getUint16(0, true)
      channelCount = fmt.getUint16(2, true)
      sampleRate = fmt.getUint32(4, true)
      const blockAlign = fmt.getUint16(12, true)
      const bits = fmt.getUint16(14, true)
      // The container size (block align) is what matters for reading; 20-bit audio sits in 3 bytes.
      bytesPerSample = channelCount > 0 && blockAlign > 0 ? blockAlign / channelCount : Math.ceil(bits / 8)
      if (format === WAVE_FORMAT_EXTENSIBLE) {
        if (chunkSize < 40) throw new Error('WAV: extensible fmt chunk too short')
        // The real format tag is the first two bytes of the SubFormat GUID.
        format = fmt.getUint16(24, true)
      }
      haveFormat = true
    } else if (id === 'data') {
      if (!haveFormat) throw new Error('WAV: data chunk before fmt chunk')
      if (format !== WAVE_FORMAT_PCM && format !== WAVE_FORMAT_IEEE_FLOAT) {
        throw new Error(`WAV: unsupported format tag 0x${format.toString(16)}`)
      }
      if (!Number.isInteger(bytesPerSample)) throw new Error('WAV: inconsistent block alignment')
      const kind: SampleKind = format === WAVE_FORMAT_IEEE_FLOAT ? 'float' : 'int'
      checkSampleFormat(channelCount, bytesPerSample, kind)
      // Streamed files leave the size as 0 or 0xFFFFFFFF: the data then runs to the end of the file.
      const length = chunkSize === 0 || chunkSize === 0xffffffff ? size - body : chunkSize
      const available = Math.max(0, Math.min(length, size - body))
      return {
        container: 'wav',
        channelCount,
        sampleRate,
        bytesPerSample,
        kind,
        littleEndian: true,
        unsigned8: true,
        dataOffset: body,
        frames: Math.floor(available / (bytesPerSample * channelCount)),
      }
    }
    offset = body + chunkSize + (chunkSize & 1)
  }
  throw new Error('WAV: no data chunk')
}

/**
 * Decodes RIFF/WAVE: PCM 8/16/24/32-bit, IEEE float 32/64-bit, plain or WAVE_FORMAT_EXTENSIBLE. With `range`, only
 * those frames (clamped to the file), exactly as they are in the whole decode.
 */
export function decodeWav(data: Bytes, range?: Partial<FrameRange>): DecodedAudio {
  const view = viewOf(data)
  const layout = layoutOfWhole(view, scanWav, 'WAV')
  return { channels: decodeFrames(view, layout, range), sampleRate: layout.sampleRate }
}

/** Reads an 80-bit IEEE 754 extended float (big-endian), as used for the AIFF sample rate. */
export function readExtended80(view: DataView, offset: number): number {
  const signExponent = view.getUint16(offset, false)
  const sign = signExponent & 0x8000 ? -1 : 1
  const exponent = signExponent & 0x7fff
  const high = view.getUint32(offset + 2, false)
  const low = view.getUint32(offset + 6, false)
  if (exponent === 0 && high === 0 && low === 0) return 0
  if (exponent === 0x7fff) return sign * Infinity
  const mantissa = high * 4294967296 + low
  return sign * mantissa * Math.pow(2, exponent - 16383 - 63)
}

/** Writes an 80-bit IEEE 754 extended float (big-endian). */
export function writeExtended80(view: DataView, offset: number, value: number): void {
  for (let i = 0; i < 10; i++) view.setUint8(offset + i, 0)
  if (!(value > 0) && !(value < 0)) return
  const sign = value < 0 ? 0x8000 : 0
  const abs = Math.abs(value)
  const exponent = Math.floor(Math.log2(abs))
  const mantissa = abs / Math.pow(2, exponent - 63)
  view.setUint16(offset, sign | (exponent + 16383), false)
  view.setUint32(offset + 2, Math.floor(mantissa / 4294967296), false)
  view.setUint32(offset + 6, mantissa % 4294967296 >>> 0, false)
}

/** The layout of an AIFF or AIFF-C file; see `scanPcmLayout`. */
function scanAiff(at: At, size: number): PcmLayout {
  if (size < 12) throw new Error('Not an AIFF file')
  const head = at(0, 12)
  const form = fourCC(head, 8)
  if (fourCC(head, 0) !== 'FORM' || (form !== 'AIFF' && form !== 'AIFC')) throw new Error('Not an AIFF file')
  let channelCount = 0
  let frames = 0
  let bits = 0
  let sampleRate = 0
  let compression = 'NONE'
  let haveCommon = false
  let soundOffset = -1
  let soundLength = 0
  // Unlike WAV, the chunks may come in any order (the sound data before the COMM chunk), and the last of each wins:
  // every chunk header is read, to the end of the file. Only headers: the sound data itself is never read here.
  let offset = 12
  while (offset + 8 <= size) {
    const header = at(offset, 8)
    const id = fourCC(header, 0)
    const chunkSize = header.getUint32(4, false)
    const body = offset + 8
    if (id === 'COMM') {
      if (chunkSize < 18) throw new Error('AIFF: COMM chunk too short')
      const aifc = form === 'AIFC' && chunkSize >= 22
      const comm = at(body, aifc ? 22 : 18)
      channelCount = comm.getInt16(0, false)
      frames = comm.getUint32(2, false)
      bits = comm.getInt16(6, false)
      sampleRate = readExtended80(comm, 8)
      if (aifc) compression = fourCC(comm, 18)
      haveCommon = true
    } else if (id === 'SSND') {
      const dataOffset = at(body, 4).getUint32(0, false)
      soundOffset = body + 8 + dataOffset
      soundLength = Math.max(0, Math.min(chunkSize, size - body) - 8 - dataOffset)
    }
    offset = body + chunkSize + (chunkSize & 1)
  }
  if (!haveCommon) throw new Error('AIFF: no COMM chunk')
  const layout = (fields: Pick<PcmLayout, 'channelCount' | 'bytesPerSample' | 'kind' | 'littleEndian' | 'dataOffset' | 'frames'>): PcmLayout => ({
    container: 'aiff',
    sampleRate,
    // Unlike WAV, 8-bit AIFF is signed.
    unsigned8: false,
    ...fields,
  })
  if (soundOffset < 0) {
    // A file with zero frames may legally omit the sound chunk; it decodes to silence of no length, whatever its format.
    if (frames === 0) return layout({ channelCount: Math.max(1, channelCount), bytesPerSample: 2, kind: 'int', littleEndian: false, dataOffset: 0, frames: 0 })
    throw new Error('AIFF: no SSND chunk')
  }

  let kind: SampleKind = 'int'
  let littleEndian = false
  let bytesPerSample = Math.ceil(bits / 8)
  switch (compression) {
    case 'NONE':
    case 'twos':
      break
    case 'sowt':
      littleEndian = true
      break
    case 'in24':
      bytesPerSample = 3
      break
    case 'in32':
      bytesPerSample = 4
      break
    case 'fl32':
    case 'FL32':
      kind = 'float'
      bytesPerSample = 4
      break
    case 'fl64':
    case 'FL64':
      kind = 'float'
      bytesPerSample = 8
      break
    default:
      throw new Error(`AIFF: unsupported compression '${compression}'`)
  }
  checkSampleFormat(channelCount, bytesPerSample, kind)
  const available = Math.max(0, Math.min(soundLength, size - soundOffset))
  return layout({
    channelCount,
    bytesPerSample,
    kind,
    littleEndian,
    dataOffset: soundOffset,
    frames: Math.min(frames, Math.floor(available / (bytesPerSample * channelCount))),
  })
}

/**
 * Decodes AIFF and AIFF-C ('NONE', 'twos', 'sowt', 'in24', 'in32', 'fl32', 'fl64'). With `range`, only those frames
 * (clamped to the file), exactly as they are in the whole decode.
 */
export function decodeAiff(data: Bytes, range?: Partial<FrameRange>): DecodedAudio {
  const view = viewOf(data)
  const layout = layoutOfWhole(view, scanAiff, 'AIFF')
  return { channels: decodeFrames(view, layout, range), sampleRate: layout.sampleRate }
}

export type WavBitDepth = 8 | 16 | 24 | 32

/**
 * Encodes channels as a WAV file: integer PCM at `bitDepth`, or 32-bit IEEE
 * float when `float` is set. Integer output is rounded and clipped, not dithered.
 */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number, bitDepth: WavBitDepth = 16, float = false): ArrayBuffer {
  if (channels.length === 0) throw new Error('encodeWav: need at least one channel')
  if (float && bitDepth !== 32) throw new Error('encodeWav: float output is 32-bit')
  const channelCount = channels.length
  const frames = channels[0].length
  const bytesPerSample = bitDepth / 8
  const blockAlign = bytesPerSample * channelCount
  const dataBytes = frames * blockAlign
  const buffer = new ArrayBuffer(44 + dataBytes + (dataBytes & 1))
  const view = new DataView(buffer)
  const tag = (offset: number, text: string): void => {
    for (let i = 0; i < 4; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  tag(0, 'RIFF')
  view.setUint32(4, buffer.byteLength - 8, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, float ? WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM, true)
  view.setUint16(22, channelCount, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitDepth, true)
  tag(36, 'data')
  view.setUint32(40, dataBytes, true)

  const fullScale = Math.pow(2, bitDepth - 1)
  const max = fullScale - 1
  for (let c = 0; c < channelCount; c++) {
    const input = channels[c]
    let p = 44 + c * bytesPerSample
    for (let i = 0; i < frames; i++, p += blockAlign) {
      const x = input[i]
      if (float) {
        view.setFloat32(p, x, true)
        continue
      }
      let v = Math.round(x * fullScale)
      if (v > max) v = max
      else if (v < -fullScale) v = -fullScale
      if (bitDepth === 8) view.setUint8(p, v + 128)
      else if (bitDepth === 16) view.setInt16(p, v, true)
      else if (bitDepth === 24) {
        view.setUint8(p, v & 0xff)
        view.setUint8(p + 1, (v >> 8) & 0xff)
        view.setUint8(p + 2, (v >> 16) & 0xff)
      } else view.setInt32(p, v, true)
    }
  }
  return buffer
}

/** Identifies an audio container from its first bytes (at least 12), or null if unknown. */
export function sniffAudioFormat(data: Bytes): AudioFormat | null {
  const view = viewOf(data)
  if (view.byteLength < 4) return null
  const head = fourCC(view, 0)
  const kind = fourCC(view, 8)
  if (head === 'RIFF' && kind === 'WAVE') return 'wav'
  if (head === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')) return 'aiff'
  if (head === 'fLaC') return 'flac'
  if (head === 'OggS') return 'ogg'
  if (fourCC(view, 4) === 'ftyp') return 'm4a'
  if (head.startsWith('ID3')) return 'mp3'
  const b0 = view.getUint8(0)
  const b1 = view.getUint8(1)
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0) {
    // MPEG audio sync word. Layer bits 00 mean ADTS AAC; anything else is MPEG audio (mp3).
    return (b1 & 0x06) === 0 ? 'm4a' : 'mp3'
  }
  return null
}

/** Decodes WAV or AIFF by sniffing the header; throws for any other format. */
export function decodePcmFile(data: Bytes): DecodedAudio {
  const format = sniffAudioFormat(data)
  if (format === 'wav') return decodeWav(data)
  if (format === 'aiff') return decodeAiff(data)
  throw new Error(`Cannot decode ${format ?? 'unknown'} audio without the platform decoder`)
}
