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

/** De-interleaves raw PCM into normalised float channels. */
function readSamples(
  view: DataView,
  offset: number,
  byteLength: number,
  channelCount: number,
  bytesPerSample: number,
  kind: SampleKind,
  littleEndian: boolean,
  unsigned8: boolean,
  frameLimit = Infinity,
): Float32Array[] {
  if (channelCount < 1) throw new Error('Audio file declares no channels')
  if (kind === 'float' ? bytesPerSample !== 4 && bytesPerSample !== 8 : bytesPerSample < 1 || bytesPerSample > 4) {
    throw new Error(`Unsupported sample size: ${bytesPerSample * 8}-bit ${kind}`)
  }
  const available = Math.max(0, Math.min(byteLength, view.byteLength - offset))
  const frameBytes = bytesPerSample * channelCount
  const frames = Math.min(frameLimit, Math.floor(available / frameBytes))
  const channels: Float32Array[] = []
  for (let c = 0; c < channelCount; c++) channels.push(new Float32Array(frames))

  for (let c = 0; c < channelCount; c++) {
    const out = channels[c]
    let p = offset + c * bytesPerSample
    if (kind === 'float') {
      if (bytesPerSample === 4) for (let i = 0; i < frames; i++, p += frameBytes) out[i] = view.getFloat32(p, littleEndian)
      else for (let i = 0; i < frames; i++, p += frameBytes) out[i] = view.getFloat64(p, littleEndian)
    } else if (bytesPerSample === 1) {
      if (unsigned8) for (let i = 0; i < frames; i++, p += frameBytes) out[i] = (view.getUint8(p) - 128) / 128
      else for (let i = 0; i < frames; i++, p += frameBytes) out[i] = view.getInt8(p) / 128
    } else if (bytesPerSample === 2) {
      for (let i = 0; i < frames; i++, p += frameBytes) out[i] = view.getInt16(p, littleEndian) / 32768
    } else if (bytesPerSample === 3) {
      for (let i = 0; i < frames; i++, p += frameBytes) {
        const b0 = view.getUint8(p)
        const b1 = view.getUint8(p + 1)
        const b2 = view.getUint8(p + 2)
        const v = littleEndian ? b0 | (b1 << 8) | (b2 << 16) : b2 | (b1 << 8) | (b0 << 16)
        // Shift up and back down to sign-extend the 24-bit value.
        out[i] = ((v << 8) >> 8) / 8388608
      }
    } else {
      for (let i = 0; i < frames; i++, p += frameBytes) out[i] = view.getInt32(p, littleEndian) / 2147483648
    }
  }
  return channels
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

/** Decodes RIFF/WAVE: PCM 8/16/24/32-bit, IEEE float 32/64-bit, plain or WAVE_FORMAT_EXTENSIBLE. */
export function decodeWav(data: Bytes): DecodedAudio {
  const view = viewOf(data)
  if (fourCC(view, 0) !== 'RIFF' || fourCC(view, 8) !== 'WAVE') throw new Error('Not a WAV file')
  let format = 0
  let channelCount = 0
  let sampleRate = 0
  let bytesPerSample = 0
  let haveFormat = false
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const id = fourCC(view, offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      if (size < 16) throw new Error('WAV: fmt chunk too short')
      format = view.getUint16(body, true)
      channelCount = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      const blockAlign = view.getUint16(body + 12, true)
      const bits = view.getUint16(body + 14, true)
      // The container size (block align) is what matters for reading; 20-bit audio sits in 3 bytes.
      bytesPerSample = channelCount > 0 && blockAlign > 0 ? blockAlign / channelCount : Math.ceil(bits / 8)
      if (format === WAVE_FORMAT_EXTENSIBLE) {
        if (size < 40) throw new Error('WAV: extensible fmt chunk too short')
        // The real format tag is the first two bytes of the SubFormat GUID.
        format = view.getUint16(body + 24, true)
      }
      haveFormat = true
    } else if (id === 'data') {
      if (!haveFormat) throw new Error('WAV: data chunk before fmt chunk')
      if (format !== WAVE_FORMAT_PCM && format !== WAVE_FORMAT_IEEE_FLOAT) {
        throw new Error(`WAV: unsupported format tag 0x${format.toString(16)}`)
      }
      if (!Number.isInteger(bytesPerSample)) throw new Error('WAV: inconsistent block alignment')
      // Streamed files leave the size as 0 or 0xFFFFFFFF; readSamples clamps to what is there.
      const length = size === 0 || size === 0xffffffff ? view.byteLength - body : size
      const kind: SampleKind = format === WAVE_FORMAT_IEEE_FLOAT ? 'float' : 'int'
      return { channels: readSamples(view, body, length, channelCount, bytesPerSample, kind, true, true), sampleRate }
    }
    offset = body + size + (size & 1)
  }
  throw new Error('WAV: no data chunk')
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

/** Decodes AIFF and AIFF-C ('NONE', 'twos', 'sowt', 'in24', 'in32', 'fl32', 'fl64'). */
export function decodeAiff(data: Bytes): DecodedAudio {
  const view = viewOf(data)
  const form = fourCC(view, 8)
  if (fourCC(view, 0) !== 'FORM' || (form !== 'AIFF' && form !== 'AIFC')) throw new Error('Not an AIFF file')
  let channelCount = 0
  let frames = 0
  let bits = 0
  let sampleRate = 0
  let compression = 'NONE'
  let haveCommon = false
  let soundOffset = -1
  let soundLength = 0
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const id = fourCC(view, offset)
    const size = view.getUint32(offset + 4, false)
    const body = offset + 8
    if (id === 'COMM') {
      if (size < 18) throw new Error('AIFF: COMM chunk too short')
      channelCount = view.getInt16(body, false)
      frames = view.getUint32(body + 2, false)
      bits = view.getInt16(body + 6, false)
      sampleRate = readExtended80(view, body + 8)
      if (form === 'AIFC' && size >= 22) compression = fourCC(view, body + 18)
      haveCommon = true
    } else if (id === 'SSND') {
      const dataOffset = view.getUint32(body, false)
      soundOffset = body + 8 + dataOffset
      soundLength = Math.max(0, Math.min(size, view.byteLength - body) - 8 - dataOffset)
    }
    offset = body + size + (size & 1)
  }
  if (!haveCommon) throw new Error('AIFF: no COMM chunk')
  if (soundOffset < 0) {
    // A file with zero frames may legally omit the sound chunk.
    if (frames === 0) return { channels: Array.from({ length: Math.max(1, channelCount) }, () => new Float32Array(0)), sampleRate }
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
  // Unlike WAV, 8-bit AIFF is signed.
  const channels = readSamples(view, soundOffset, soundLength, channelCount, bytesPerSample, kind, littleEndian, false, frames)
  return { channels, sampleRate }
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
