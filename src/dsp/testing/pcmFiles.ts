/**
 * Tests only: WAV and AIFF files built byte by byte, in every sample format the app's decoders read and in the odd
 * chunk layouts real files have, from a reference encoder of its own (so the decoders are never tested against
 * themselves). Shared by the decoder tests and the ranged-read tests.
 */

export interface PcmSpec {
  container: 'wav' | 'aiff'
  /** Bytes per sample in the file. */
  bytes: 1 | 2 | 3 | 4 | 8
  float?: boolean
  /** AIFF-C compression type ('NONE', 'sowt', 'fl32', …); undefined: plain AIFF. */
  compression?: string
  /** WAVE_FORMAT_EXTENSIBLE. */
  extensible?: boolean
  channels: number
  frames: number
  sampleRate?: number
  /** Bits declared in the header (20-bit audio sits in 3 bytes). */
  bits?: number
  /** Unknown chunks (odd-sized, so padded) before the format chunk. */
  chunksBefore?: number[]
  /** Unknown chunks after the sound data. */
  chunksAfter?: number[]
  /** AIFF: the sound data before the COMM chunk. */
  soundFirst?: boolean
  /** AIFF: the SSND chunk's data offset (bytes skipped before frame 0). */
  ssndOffset?: number
  /** WAV: what the data chunk declares as its size (0 and 0xFFFFFFFF as streaming encoders write). */
  dataSize?: number
  /** Seed of the samples. */
  seed?: number
}

/** Deterministic samples in [-1, 1], the extremes included, so every bit of a sample is exercised. */
export function sampleValue(seed: number, channel: number, frame: number): number {
  let x = (seed * 0x9e3779b1 + channel * 0x85ebca6b + frame * 0xc2b2ae35) >>> 0
  x ^= x >>> 16
  x = Math.imul(x, 0x7feb352d) >>> 0
  x ^= x >>> 15
  x = Math.imul(x, 0x846ca68b) >>> 0
  x ^= x >>> 16
  const r = x / 0xffffffff
  if (frame % 97 === 0) return channel % 2 === 0 ? -1 : 1
  return r * 2 - 1
}

function putSample(view: DataView, offset: number, value: number, bytes: number, float: boolean, littleEndian: boolean, unsigned8: boolean): void {
  if (float) {
    if (bytes === 4) view.setFloat32(offset, value, littleEndian)
    else view.setFloat64(offset, value, littleEndian)
    return
  }
  const full = Math.pow(2, bytes * 8 - 1)
  const v = Math.max(-full, Math.min(full - 1, Math.round(value * full)))
  if (bytes === 1) view.setUint8(offset, unsigned8 ? v + 128 : v & 0xff)
  else if (bytes === 2) view.setInt16(offset, v, littleEndian)
  else if (bytes === 4) view.setInt32(offset, v, littleEndian)
  else {
    const u = v < 0 ? v + 0x1000000 : v
    const b = [u & 0xff, (u >> 8) & 0xff, (u >> 16) & 0xff]
    if (!littleEndian) b.reverse()
    b.forEach((byte, i) => view.setUint8(offset + i, byte))
  }
}

function chunk(id: string, body: Uint8Array, littleEndian: boolean, declared = body.length): Uint8Array {
  const out = new Uint8Array(8 + body.length + (body.length & 1))
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, declared, littleEndian)
  out.set(body, 8)
  return out
}

function filler(size: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed * 7) & 0xff)
}

function writeExtended80(view: DataView, offset: number, value: number): void {
  const exponent = Math.floor(Math.log2(value))
  const mantissa = value / Math.pow(2, exponent - 63)
  view.setUint16(offset, exponent + 16383, false)
  view.setUint32(offset + 2, Math.floor(mantissa / 4294967296), false)
  view.setUint32(offset + 6, mantissa % 4294967296 >>> 0, false)
}

/** The interleaved sample bytes of a spec. */
function pcmBytes(spec: PcmSpec, littleEndian: boolean, unsigned8: boolean): Uint8Array {
  const out = new Uint8Array(spec.frames * spec.channels * spec.bytes)
  const view = new DataView(out.buffer)
  let p = 0
  for (let i = 0; i < spec.frames; i++) {
    for (let c = 0; c < spec.channels; c++, p += spec.bytes) putSample(view, p, sampleValue(spec.seed ?? 1, c, i), spec.bytes, !!spec.float, littleEndian, unsigned8)
  }
  return out
}

/** Builds the file a spec describes. */
export function buildPcmFile(spec: PcmSpec): Uint8Array {
  const sampleRate = spec.sampleRate ?? 44100
  const before = (spec.chunksBefore ?? []).map((size, i) => chunk(i % 2 ? 'junk' : 'LIST', filler(size, i), spec.container === 'wav'))
  const after = (spec.chunksAfter ?? []).map((size, i) => chunk(i % 2 ? 'ID3 ' : 'APPL', filler(size, i + 5), spec.container === 'wav'))
  let chunks: Uint8Array[]
  let id: string
  let form: string
  let littleEndian: boolean
  if (spec.container === 'wav') {
    littleEndian = true
    id = 'RIFF'
    form = 'WAVE'
    const tag = spec.float ? 3 : 1
    const fmt = new Uint8Array(spec.extensible ? 40 : 16)
    const v = new DataView(fmt.buffer)
    v.setUint16(0, spec.extensible ? 0xfffe : tag, true)
    v.setUint16(2, spec.channels, true)
    v.setUint32(4, sampleRate, true)
    v.setUint32(8, sampleRate * spec.channels * spec.bytes, true)
    v.setUint16(12, spec.channels * spec.bytes, true)
    v.setUint16(14, spec.bits ?? spec.bytes * 8, true)
    if (spec.extensible) {
      v.setUint16(16, 22, true)
      v.setUint16(18, spec.bits ?? spec.bytes * 8, true)
      v.setUint32(20, spec.channels === 1 ? 4 : 3, true)
      v.setUint16(24, tag, true)
      ;[0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71].forEach((b, i) => v.setUint8(26 + i, b))
    }
    const pcm = pcmBytes(spec, true, true)
    chunks = [...before, chunk('fmt ', fmt, true), chunk('data', pcm, true, spec.dataSize ?? pcm.length), ...after]
  } else {
    littleEndian = false
    id = 'FORM'
    const aifc = spec.compression !== undefined
    form = aifc ? 'AIFC' : 'AIFF'
    const comm = new Uint8Array(aifc ? 24 : 18)
    const v = new DataView(comm.buffer)
    v.setInt16(0, spec.channels, false)
    v.setUint32(2, spec.frames, false)
    v.setInt16(6, spec.bits ?? spec.bytes * 8, false)
    writeExtended80(v, 8, sampleRate)
    if (aifc) for (let i = 0; i < 4; i++) comm[18 + i] = spec.compression!.charCodeAt(i)
    const pcm = pcmBytes(spec, spec.compression === 'sowt', false)
    const skip = spec.ssndOffset ?? 0
    const ssnd = new Uint8Array(8 + skip + pcm.length)
    new DataView(ssnd.buffer).setUint32(0, skip, false)
    ssnd.set(filler(skip, 9), 8)
    ssnd.set(pcm, 8 + skip)
    const commChunk = chunk('COMM', comm, false)
    const ssndChunk = chunk('SSND', ssnd, false)
    const fver = aifc ? [chunk('FVER', Uint8Array.from([0xa2, 0x80, 0x51, 0x40]), false)] : []
    chunks = spec.soundFirst ? [...fver, ...before, ssndChunk, commChunk, ...after] : [...fver, ...before, commChunk, ssndChunk, ...after]
  }
  const size = 4 + chunks.reduce((total, c) => total + c.length, 0)
  const out = new Uint8Array(8 + size)
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, size, littleEndian)
  for (let i = 0; i < 4; i++) out[8 + i] = form.charCodeAt(i)
  let p = 12
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  return out
}

/** A name for a spec in a test title. */
export function describeSpec(spec: PcmSpec): string {
  const format = spec.float ? `${spec.bytes * 8}-bit float` : `${spec.bits ?? spec.bytes * 8}-bit int`
  const kind = spec.container === 'wav' ? `WAV${spec.extensible ? ' (extensible)' : ''}` : spec.compression ? `AIFC '${spec.compression}'` : 'AIFF'
  const extras = [
    spec.chunksBefore?.length ? `${spec.chunksBefore.length} chunk(s) before` : '',
    spec.chunksAfter?.length ? `${spec.chunksAfter.length} chunk(s) after` : '',
    spec.soundFirst ? 'SSND before COMM' : '',
    spec.ssndOffset ? `SSND offset ${spec.ssndOffset}` : '',
    spec.dataSize !== undefined ? `data size ${spec.dataSize}` : '',
  ].filter(Boolean)
  return `${kind} ${format}, ${spec.channels} ch${extras.length ? `, ${extras.join(', ')}` : ''}`
}
