import { describe, expect, it } from 'vitest'
import { decodeAiff, decodePcmFile, decodeWav, encodeWav, plainWavSampleRate, readExtended80, sniffAudioFormat, writeExtended80 } from './decode'

/** Known sample values (as fractions of full scale) in two channels. */
const LEFT = [0, 0.5, -0.5, 0.25, -1, 0.999]
const RIGHT = [0.125, -0.125, 0.75, -0.75, 0, 0.0625]

type Sample = { bytes: 1 | 2 | 3 | 4 | 8; float?: boolean; littleEndian: boolean; unsigned8?: boolean }

/** Independent reference encoder for one sample, so decoders are not tested against themselves. */
function putSample(view: DataView, offset: number, value: number, s: Sample): void {
  if (s.float) {
    if (s.bytes === 4) view.setFloat32(offset, value, s.littleEndian)
    else view.setFloat64(offset, value, s.littleEndian)
    return
  }
  const full = Math.pow(2, s.bytes * 8 - 1)
  const v = Math.max(-full, Math.min(full - 1, Math.round(value * full)))
  if (s.bytes === 1) view.setUint8(offset, s.unsigned8 ? v + 128 : v & 0xff)
  else if (s.bytes === 2) view.setInt16(offset, v, s.littleEndian)
  else if (s.bytes === 4) view.setInt32(offset, v, s.littleEndian)
  else {
    const u = v < 0 ? v + 0x1000000 : v
    const b = [u & 0xff, (u >> 8) & 0xff, (u >> 16) & 0xff]
    if (!s.littleEndian) b.reverse()
    b.forEach((byte, i) => view.setUint8(offset + i, byte))
  }
}

function interleave(s: Sample): Uint8Array {
  const out = new Uint8Array(LEFT.length * 2 * s.bytes)
  const view = new DataView(out.buffer)
  for (let i = 0; i < LEFT.length; i++) {
    putSample(view, i * 2 * s.bytes, LEFT[i], s)
    putSample(view, (i * 2 + 1) * s.bytes, RIGHT[i], s)
  }
  return out
}

function chunk(id: string, body: Uint8Array, littleEndian: boolean): Uint8Array {
  const out = new Uint8Array(8 + body.length + (body.length & 1))
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, body.length, littleEndian)
  out.set(body, 8)
  return out
}

function container(id: string, form: string, chunks: Uint8Array[], littleEndian: boolean): ArrayBuffer {
  const size = 4 + chunks.reduce((a, c) => a + c.length, 0)
  const out = new Uint8Array(8 + size)
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, size, littleEndian)
  for (let i = 0; i < 4; i++) out[8 + i] = form.charCodeAt(i)
  let p = 12
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  return out.buffer
}

function wavFile(s: Sample, opts: { extensible?: boolean; sampleRate?: number; extraChunk?: boolean; dataSize?: number } = {}): ArrayBuffer {
  const sampleRate = opts.sampleRate ?? 44100
  const tag = s.float ? 3 : 1
  const fmt = new Uint8Array(opts.extensible ? 40 : 16)
  const v = new DataView(fmt.buffer)
  v.setUint16(0, opts.extensible ? 0xfffe : tag, true)
  v.setUint16(2, 2, true)
  v.setUint32(4, sampleRate, true)
  v.setUint32(8, sampleRate * 2 * s.bytes, true)
  v.setUint16(12, 2 * s.bytes, true)
  v.setUint16(14, s.bytes * 8, true)
  if (opts.extensible) {
    v.setUint16(16, 22, true)
    v.setUint16(18, s.bytes * 8, true)
    v.setUint32(20, 3, true)
    v.setUint16(24, tag, true)
    // Rest of the KSDATAFORMAT_SUBTYPE GUID.
    ;[0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71].forEach((b, i) => v.setUint8(26 + i, b))
  }
  const chunks = [chunk('fmt ', fmt, true)]
  // An odd-sized chunk before the data exercises pad-byte handling.
  if (opts.extraChunk) chunks.push(chunk('LIST', Uint8Array.from([1, 2, 3]), true))
  const data = chunk('data', interleave(s), true)
  if (opts.dataSize !== undefined) new DataView(data.buffer).setUint32(4, opts.dataSize, true)
  chunks.push(data)
  return container('RIFF', 'WAVE', chunks, true)
}

function aiffFile(s: Sample, opts: { compression?: string; sampleRate?: number; bits?: number; ssndOffset?: number } = {}): ArrayBuffer {
  const sampleRate = opts.sampleRate ?? 44100
  const aifc = opts.compression !== undefined
  const comm = new Uint8Array(aifc ? 24 : 18)
  const v = new DataView(comm.buffer)
  v.setInt16(0, 2, false)
  v.setUint32(2, LEFT.length, false)
  v.setInt16(6, opts.bits ?? s.bytes * 8, false)
  writeExtended80(v, 8, sampleRate)
  if (aifc) {
    for (let i = 0; i < 4; i++) comm[18 + i] = opts.compression!.charCodeAt(i)
    // Empty pascal string for the compression name (count byte + pad).
  }
  const pcm = interleave(s)
  const skip = opts.ssndOffset ?? 0
  const ssnd = new Uint8Array(8 + skip + pcm.length)
  new DataView(ssnd.buffer).setUint32(0, skip, false)
  ssnd.set(pcm, 8 + skip)
  const chunks = [chunk('COMM', comm, false), chunk('SSND', ssnd, false)]
  if (aifc) chunks.unshift(chunk('FVER', Uint8Array.from([0xa2, 0x80, 0x51, 0x40]), false))
  return container('FORM', aifc ? 'AIFC' : 'AIFF', chunks, false)
}

function expectSamples(decoded: { channels: Float32Array[]; sampleRate: number }, sampleRate: number, tolerance: number): void {
  expect(decoded.sampleRate).toBe(sampleRate)
  expect(decoded.channels).toHaveLength(2)
  expect(decoded.channels[0]).toHaveLength(LEFT.length)
  expect(decoded.channels[1]).toHaveLength(RIGHT.length)
  for (let i = 0; i < LEFT.length; i++) {
    expect(Math.abs(decoded.channels[0][i] - LEFT[i])).toBeLessThanOrEqual(tolerance)
    expect(Math.abs(decoded.channels[1][i] - RIGHT[i])).toBeLessThanOrEqual(tolerance)
  }
}

/** Worst-case quantisation error of an n-byte integer sample (never finer than float32 itself). */
const lsb = (bytes: number): number => Math.max(1 / Math.pow(2, bytes * 8 - 1), 6e-8)

describe('decodeWav', () => {
  it.each([1, 2, 3, 4] as const)('decodes %i-byte integer PCM', (bytes) => {
    expectSamples(decodeWav(wavFile({ bytes, littleEndian: true, unsigned8: true })), 44100, lsb(bytes))
  })

  it('decodes 32-bit and 64-bit float', () => {
    expectSamples(decodeWav(wavFile({ bytes: 4, float: true, littleEndian: true })), 44100, 1e-7)
    expectSamples(decodeWav(wavFile({ bytes: 8, float: true, littleEndian: true })), 44100, 1e-7)
  })

  it.each([2, 3, 4] as const)('decodes WAVE_FORMAT_EXTENSIBLE %i-byte PCM', (bytes) => {
    expectSamples(decodeWav(wavFile({ bytes, littleEndian: true }, { extensible: true, sampleRate: 96000 })), 96000, lsb(bytes))
  })

  it('decodes WAVE_FORMAT_EXTENSIBLE float', () => {
    expectSamples(decodeWav(wavFile({ bytes: 4, float: true, littleEndian: true }, { extensible: true, sampleRate: 48000 })), 48000, 1e-7)
  })

  it('skips unknown chunks (with pad bytes) and tolerates a streamed data size', () => {
    expectSamples(decodeWav(wavFile({ bytes: 2, littleEndian: true }, { extraChunk: true })), 44100, lsb(2))
    expectSamples(decodeWav(wavFile({ bytes: 2, littleEndian: true }, { dataSize: 0xffffffff })), 44100, lsb(2))
    expectSamples(decodeWav(wavFile({ bytes: 2, littleEndian: true }, { dataSize: 0 })), 44100, lsb(2))
  })

  it('accepts typed-array views with an offset', () => {
    const file = new Uint8Array(wavFile({ bytes: 3, littleEndian: true, unsigned8: true }))
    const padded = new Uint8Array(file.length + 7)
    padded.set(file, 7)
    expectSamples(decodeWav(padded.subarray(7)), 44100, lsb(3))
  })

  it('rejects non-WAV data and unsupported encodings', () => {
    expect(() => decodeWav(new ArrayBuffer(64))).toThrow(/Not a WAV/)
    expect(() => decodeWav(aiffFile({ bytes: 2, littleEndian: false }))).toThrow(/Not a WAV/)
    const adpcm = new Uint8Array(wavFile({ bytes: 2, littleEndian: true }))
    new DataView(adpcm.buffer).setUint16(20, 2, true)
    expect(() => decodeWav(adpcm)).toThrow(/unsupported format/)
    const noData = container('RIFF', 'WAVE', [chunk('fmt ', new Uint8Array(16), true)], true)
    expect(() => decodeWav(noData)).toThrow(/no data/)
  })
})

describe('decodeAiff', () => {
  it.each([1, 2, 3, 4] as const)('decodes %i-byte big-endian PCM (AIFF)', (bytes) => {
    expectSamples(decodeAiff(aiffFile({ bytes, littleEndian: false })), 44100, lsb(bytes))
  })

  it.each([1, 2, 3, 4] as const)("decodes %i-byte AIFF-C 'NONE'", (bytes) => {
    expectSamples(decodeAiff(aiffFile({ bytes, littleEndian: false }, { compression: 'NONE' })), 44100, lsb(bytes))
  })

  it.each([2, 3, 4] as const)("decodes %i-byte little-endian AIFF-C 'sowt'", (bytes) => {
    expectSamples(decodeAiff(aiffFile({ bytes, littleEndian: true }, { compression: 'sowt' })), 44100, lsb(bytes))
  })

  it("decodes AIFF-C 'fl32' and 'fl64'", () => {
    expectSamples(decodeAiff(aiffFile({ bytes: 4, float: true, littleEndian: false }, { compression: 'fl32' })), 44100, 1e-7)
    expectSamples(decodeAiff(aiffFile({ bytes: 4, float: true, littleEndian: false }, { compression: 'FL32' })), 44100, 1e-7)
    expectSamples(decodeAiff(aiffFile({ bytes: 8, float: true, littleEndian: false }, { compression: 'fl64' })), 44100, 1e-7)
  })

  it.each([8000, 22050, 44100, 48000, 88200, 96000, 192000])('parses the 80-bit sample rate %i', (sampleRate) => {
    expectSamples(decodeAiff(aiffFile({ bytes: 2, littleEndian: false }, { sampleRate })), sampleRate, lsb(2))
  })

  it('honours the SSND data offset and 20-bit samples stored in 3 bytes', () => {
    expectSamples(decodeAiff(aiffFile({ bytes: 2, littleEndian: false }, { ssndOffset: 6 })), 44100, lsb(2))
    expectSamples(decodeAiff(aiffFile({ bytes: 3, littleEndian: false }, { bits: 20 })), 44100, lsb(3))
  })

  it('rejects non-AIFF data and compressed AIFF-C', () => {
    expect(() => decodeAiff(new ArrayBuffer(64))).toThrow(/Not an AIFF/)
    expect(() => decodeAiff(wavFile({ bytes: 2, littleEndian: true }))).toThrow(/Not an AIFF/)
    expect(() => decodeAiff(aiffFile({ bytes: 2, littleEndian: false }, { compression: 'ima4' }))).toThrow(/unsupported compression/)
  })
})

describe('80-bit extended floats', () => {
  it('reads the canonical encoding of 44100', () => {
    // 44100 as written by every AIFF encoder: 40 0E AC 44 00 00 00 00 00 00
    const bytes = Uint8Array.from([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0])
    expect(readExtended80(new DataView(bytes.buffer), 0)).toBe(44100)
  })

  it('round-trips assorted values', () => {
    const view = new DataView(new ArrayBuffer(10))
    for (const value of [0, 1, 44100, 48000, 96000, 11025.5, -3.25, 1e-3]) {
      writeExtended80(view, 0, value)
      expect(readExtended80(view, 0)).toBeCloseTo(value, 12)
    }
  })
})

describe('encodeWav', () => {
  it.each([8, 16, 24, 32] as const)('round-trips at %i bits within one LSB', (bits) => {
    const channels = [Float32Array.from(LEFT), Float32Array.from(RIGHT)]
    const file = encodeWav(channels, 48000, bits)
    expect(file.byteLength).toBe(44 + LEFT.length * 2 * (bits / 8))
    expect(sniffAudioFormat(file)).toBe('wav')
    expectSamples(decodeWav(file), 48000, lsb(bits / 8) + 1e-7)
  })

  it('defaults to 16-bit, clips out-of-range samples and supports float', () => {
    const file = encodeWav([Float32Array.from([2, -2, 0.5])], 44100)
    const view = new DataView(file)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint16(22, true)).toBe(1)
    const decoded = decodeWav(file)
    expect(decoded.channels).toHaveLength(1)
    expect(decoded.channels[0][0]).toBeCloseTo(1, 4)
    expect(decoded.channels[0][1]).toBe(-1)
    expect(decoded.channels[0][2]).toBeCloseTo(0.5, 4)
    const float = decodeWav(encodeWav([Float32Array.from([2, -2, 0.123])], 44100, 32, true))
    expect(Array.from(float.channels[0])).toEqual(Array.from(Float32Array.from([2, -2, 0.123])))
    expect(() => encodeWav([], 44100)).toThrow()
  })
})

describe('sniffAudioFormat / decodePcmFile', () => {
  const bytes = (...values: (number | string)[]): Uint8Array =>
    Uint8Array.from(values.flatMap((v) => (typeof v === 'string' ? Array.from(v, (c) => c.charCodeAt(0)) : [v])))

  it('recognises each container by its magic bytes', () => {
    expect(sniffAudioFormat(wavFile({ bytes: 2, littleEndian: true }))).toBe('wav')
    expect(sniffAudioFormat(aiffFile({ bytes: 2, littleEndian: false }))).toBe('aiff')
    expect(sniffAudioFormat(aiffFile({ bytes: 2, littleEndian: true }, { compression: 'sowt' }))).toBe('aiff')
    expect(sniffAudioFormat(bytes('fLaC', 0, 0, 0, 34, 0, 0, 0, 0))).toBe('flac')
    expect(sniffAudioFormat(bytes('OggS', 0, 2, 0, 0, 0, 0, 0, 0))).toBe('ogg')
    expect(sniffAudioFormat(bytes('ID3', 4, 0, 0, 0, 0, 0, 0, 0, 0))).toBe('mp3')
    expect(sniffAudioFormat(bytes(0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0))).toBe('mp3')
    expect(sniffAudioFormat(bytes(0, 0, 0, 0x20, 'ftypM4A ', 0, 0, 0, 0))).toBe('m4a')
    expect(sniffAudioFormat(bytes(0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0, 0, 0, 0, 0))).toBe('m4a')
    expect(sniffAudioFormat(bytes('hello world!'))).toBeNull()
    expect(sniffAudioFormat(new ArrayBuffer(2))).toBeNull()
  })

  it('decodes WAV and AIFF by sniffing, and refuses the rest', () => {
    expectSamples(decodePcmFile(wavFile({ bytes: 2, littleEndian: true })), 44100, lsb(2))
    expectSamples(decodePcmFile(aiffFile({ bytes: 3, littleEndian: false })), 44100, lsb(3))
    expect(() => decodePcmFile(bytes('fLaC', 0, 0, 0, 34, 0, 0, 0, 0))).toThrow(/flac/)
  })
})

describe('plainWavSampleRate', () => {
  const tone = [new Float32Array(64), new Float32Array(64)]

  it('reads the rate of every WAV that decodeWav can read', () => {
    expect(plainWavSampleRate(encodeWav(tone, 48000, 16))).toBe(48000)
    expect(plainWavSampleRate(encodeWav(tone, 44100, 24))).toBe(44100)
    expect(plainWavSampleRate(encodeWav(tone, 96000, 32, true))).toBe(96000)
    // Only the header is needed.
    expect(plainWavSampleRate(encodeWav(tone, 48000, 16).slice(0, 44))).toBe(48000)
  })

  it('answers null for what is not a plain WAV', () => {
    expect(plainWavSampleRate(new ArrayBuffer(0))).toBeNull()
    expect(plainWavSampleRate(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]).buffer)).toBeNull()
    expect(plainWavSampleRate(aiffFile({ bytes: 2, littleEndian: false }))).toBeNull()
    // A compressed WAV (format tag 0x55, MP3 in a WAV container): Chromium's business, not the pure decoder's.
    const compressed = encodeWav(tone, 44100, 16)
    new DataView(compressed).setUint16(20, 0x55, true)
    expect(plainWavSampleRate(compressed)).toBeNull()
    expect(() => decodeWav(compressed)).toThrow(/unsupported format tag/)
    // Header cut short before the format is known.
    expect(plainWavSampleRate(encodeWav(tone, 48000, 16).slice(0, 20))).toBeNull()
  })
})
