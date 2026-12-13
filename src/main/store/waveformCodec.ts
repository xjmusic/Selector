import type { WaveformData } from '@shared/types'

/**
 * waveform.bin layout (all integers little-endian):
 *
 *   offset 0   4 bytes   ASCII magic "SWF1"
 *   offset 4   uint32    N = byte length of the header
 *   offset 8   N bytes   UTF-8 JSON header { pointsPerSecond, durationSec, length }
 *   then       length    low  band, one byte (0..255) per column
 *   then       length    mid  band
 *   then       length    high band
 *
 * JSON would cost ~4 bytes per column per band; this is exactly 1.
 */
const MAGIC = 'SWF1'
const PREFIX_BYTES = 8

interface WaveformHeader {
  pointsPerSecond: number
  durationSec: number
  length: number
}

export function encodeWaveform(waveform: WaveformData): Uint8Array {
  const length = waveform.low.length
  if (waveform.mid.length !== length || waveform.high.length !== length) {
    throw new Error('Waveform bands must all have the same length')
  }
  const header: WaveformHeader = {
    pointsPerSecond: waveform.pointsPerSecond,
    durationSec: waveform.durationSec,
    length,
  }
  const headerBytes = new TextEncoder().encode(JSON.stringify(header))
  const out = new Uint8Array(PREFIX_BYTES + headerBytes.length + length * 3)
  out.set(new TextEncoder().encode(MAGIC), 0)
  new DataView(out.buffer).setUint32(4, headerBytes.length, true)
  let offset = PREFIX_BYTES
  out.set(headerBytes, offset)
  offset += headerBytes.length
  for (const band of [waveform.low, waveform.mid, waveform.high]) {
    out.set(band, offset)
    offset += length
  }
  return out
}

/** Throws if the bytes are not a complete waveform.bin. */
export function decodeWaveform(bytes: Uint8Array): WaveformData {
  if (bytes.length < PREFIX_BYTES || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) {
    throw new Error('Not a waveform file')
  }
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true)
  const bodyStart = PREFIX_BYTES + headerLength
  if (bodyStart > bytes.length) throw new Error('Waveform file is truncated')
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(PREFIX_BYTES, bodyStart))) as Partial<WaveformHeader>
  const { pointsPerSecond, durationSec, length } = header
  if (
    typeof pointsPerSecond !== 'number' ||
    typeof durationSec !== 'number' ||
    typeof length !== 'number' ||
    !Number.isInteger(length) ||
    length < 0 ||
    bodyStart + length * 3 !== bytes.length
  ) {
    throw new Error('Waveform file is corrupt')
  }
  // Real copies as plain Uint8Arrays: the input is usually a Node Buffer, whose
  // slice() is only a view and which would not reach the renderer as a Uint8Array.
  const band = (index: number): Uint8Array =>
    Uint8Array.from(bytes.subarray(bodyStart + index * length, bodyStart + (index + 1) * length))
  return { pointsPerSecond, durationSec, low: band(0), mid: band(1), high: band(2) }
}
