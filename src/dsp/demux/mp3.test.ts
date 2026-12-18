import { describe, expect, it } from 'vitest'
import { seededRandom } from '../util'
import { MP3_DECODER_DELAY, demuxMp3, id3v2Size, readMp3FrameHeader } from './mp3'
import { demux, streamsFormat } from './registry'
import { MP3_FIXTURES, type Mp3Fixture } from './testing/mp3Fixtures'
import { timelineFrames } from './timeline'
import { DemuxRefusal, isDemuxRefusal } from './types'

const bytesOf = (fixture: Mp3Fixture): Uint8Array => Uint8Array.from(atob(fixture.base64), (c) => c.charCodeAt(0))
const fixture = (name: string): Uint8Array => bytesOf(MP3_FIXTURES.find((f) => f.name === name) as Mp3Fixture)

/** A hand-built frame header: MPEG-1 Layer III 128 kbps 44.1 kHz stereo unless told otherwise. */
function header(options: { version?: number; layer?: number; bitrate?: number; rate?: number; mono?: boolean } = {}): number[] {
  const version = options.version ?? 3
  const layer = options.layer ?? 1
  return [0xff, 0xe0 | (version << 3) | (layer << 1) | 1, ((options.bitrate ?? 9) << 4) | ((options.rate ?? 0) << 2), options.mono ? 0xc0 : 0x00]
}

describe('MP3 frame headers', () => {
  it('reads lengths, rates and channels for every MPEG version', () => {
    const v1 = readMp3FrameHeader(Uint8Array.from(header()), 0)
    expect(v1).toMatchObject({ version: 1, layer: 3, bitrateKbps: 128, sampleRate: 44100, channels: 2, samplesPerFrame: 1152, frameBytes: 417, sideInfoBytes: 32 })
    const v2 = readMp3FrameHeader(Uint8Array.from(header({ version: 2, bitrate: 4, rate: 0, mono: true })), 0)
    expect(v2).toMatchObject({ version: 2, sampleRate: 22050, channels: 1, samplesPerFrame: 576, bitrateKbps: 32, frameBytes: 104, sideInfoBytes: 9 })
    const v25 = readMp3FrameHeader(Uint8Array.from(header({ version: 0, bitrate: 2, rate: 2 })), 0)
    expect(v25).toMatchObject({ version: 2.5, sampleRate: 8000, bitrateKbps: 16, frameBytes: 144 })
  })
  it('rejects reserved fields and missing sync', () => {
    expect(readMp3FrameHeader(Uint8Array.from(header({ version: 1 })), 0)).toBeNull()
    expect(readMp3FrameHeader(Uint8Array.from(header({ layer: 0 })), 0)).toBeNull()
    expect(readMp3FrameHeader(Uint8Array.from(header({ bitrate: 15 })), 0)).toBeNull()
    expect(readMp3FrameHeader(Uint8Array.from(header({ rate: 3 })), 0)).toBeNull()
    expect(readMp3FrameHeader(Uint8Array.from([0xfe, 0xfb, 0x90, 0]), 0)).toBeNull()
    expect(readMp3FrameHeader(Uint8Array.from([0xff, 0xfb]), 0)).toBeNull()
  })
  it('sizes ID3v2 tags, footer included, and ignores what only looks like one', () => {
    expect(id3v2Size(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 1, 0]), 0)).toBe(10 + 128)
    expect(id3v2Size(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0x10, 0, 0, 0, 5]), 0)).toBe(25)
    expect(id3v2Size(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0x80, 0, 0, 0]), 0)).toBe(0)
  })
})

describe('demuxMp3 on the fixtures', () => {
  for (const f of MP3_FIXTURES) {
    it(`${f.name}: puts the record on FFmpeg's (and so Chromium's) timeline`, () => {
      const stream = demuxMp3(bytesOf(f))
      expect(stream.config).toEqual({ codec: 'mp3', sampleRate: f.sampleRate, numberOfChannels: f.channels })
      expect(timelineFrames(stream)).toBe(f.ffmpegFrames)
      // Every packet is a whole frame inside the file.
      for (let i = 0; i < stream.packetCount; i++) {
        const packet = stream.packet(i)
        expect(packet.length).toBe(readMp3FrameHeader(packet, 0)?.frameBytes)
      }
    })
  }
  it('skips the Xing frame and reads the LAME gapless fields', () => {
    const stream = demuxMp3(fixture('cbrLame'))
    expect(stream.xing?.tag).toBe('Info')
    expect(stream.xing?.frames).toBe(stream.packetCount)
    const lame = stream.xing?.lame
    expect(lame?.encoder.startsWith('Lavc')).toBe(true)
    expect(stream.removed[0]).toEqual({ start: 0, end: (lame?.delay ?? 0) + MP3_DECODER_DELAY })
    expect(timelineFrames(stream)).toBe(stream.packetCount * 1152 - (lame?.delay ?? 0) - (lame?.padding ?? 0))
  })
  it('steps over ID3v2 at the start and ID3v1 at the end', () => {
    const bytes = fixture('vbrLameTagged')
    const stream = demuxMp3(bytes)
    expect(id3v2Size(bytes, 0)).toBeGreaterThan(0)
    expect(String.fromCharCode(...bytes.subarray(bytes.length - 128, bytes.length - 125))).toBe('TAG')
    expect(stream.offsets[stream.packetCount]).toBe(bytes.length - 128)
  })
  it('refuses a Xing frame with a CRC, wherever its tag sits', () => {
    for (const shift of [0, 2]) {
      const bytes = fixture('cbrLame')
      const first = id3v2Size(bytes, 0)
      // Clear every frame's protection bit: the stream now says it carries CRCs.
      for (let at = first, h = readMp3FrameHeader(bytes, at); h && h.frameBytes > 0; at += h.frameBytes, h = readMp3FrameHeader(bytes, at)) bytes[at + 1] &= 0xfe
      // The tag two bytes later, inside the (208-byte) Xing frame.
      const frameEnd = first + (readMp3FrameHeader(bytes, first)?.frameBytes ?? 0)
      if (shift) bytes.copyWithin(first + 4 + 32 + shift, first + 4 + 32, frameEnd - shift)
      expect(() => demuxMp3(bytes)).toThrow(/Xing\/Info header in a frame with a CRC/)
    }
  })
  it('trims nothing when the Xing frame has no LAME tag (as Chromium does)', () => {
    const bytes = fixture('cbrLame')
    const at = String.fromCharCode(...bytes).indexOf('Lavc')
    bytes.fill(0, at, at + 36)
    const stream = demuxMp3(bytes)
    expect(stream.xing?.lame).toBeNull()
    expect(stream.removed).toEqual([])
    expect(timelineFrames(stream)).toBe(stream.packetCount * 1152)
  })
  it('drops a truncated last frame and keeps the start trim, without the end trim the header can no longer reach', () => {
    const whole = fixture('cbrLame')
    const stream = demuxMp3(whole.subarray(0, Math.floor(whole.length * 0.6)))
    const lame = demuxMp3(whole).xing?.lame
    expect(stream.removed).toEqual([{ start: 0, end: (lame?.delay ?? 0) + MP3_DECODER_DELAY }])
    expect(timelineFrames(stream)).toBe(stream.packetCount * 1152 - (lame?.delay ?? 0) - MP3_DECODER_DELAY)
  })
  it('pre-rolls enough frames for the bit reservoir and the overlapping transforms', () => {
    for (const f of MP3_FIXTURES) {
      const stream = demuxMp3(bytesOf(f))
      expect(stream.prerollStart(0)).toBe(0)
      for (let i = 1; i < stream.packetCount; i++) {
        const start = stream.prerollStart(i)
        expect(start).toBeLessThanOrEqual(Math.max(0, i - 3))
        expect(start).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('demuxMp3 refuses what it cannot vouch for', () => {
  const refusal = (bytes: Uint8Array): string => {
    try {
      demuxMp3(bytes)
    } catch (error) {
      expect(isDemuxRefusal(error)).toBe(true)
      return (error as Error).message
    }
    throw new Error('not refused')
  }
  const frames = (head: number[], count: number, length: number): Uint8Array => {
    const out = new Uint8Array(count * length)
    for (let i = 0; i < count; i++) out.set(head, i * length)
    return out
  }
  it('free-format streams', () => {
    expect(refusal(frames(header({ bitrate: 0 }), 4, 300))).toMatch(/free-format/)
  })
  it('Layer I and II', () => {
    expect(refusal(frames(header({ layer: 2 }), 4, 417))).toMatch(/layer II/)
    expect(refusal(frames(header({ layer: 3 }), 4, 417))).toMatch(/layer I\b/)
  })
  it('a VBRI header', () => {
    const bytes = frames(header(), 4, 417)
    bytes.set([0x56, 0x42, 0x52, 0x49], 36)
    expect(refusal(bytes)).toMatch(/VBRI/)
  })
  it('joined files: a change of sample rate, or of mono and stereo', () => {
    const joined = new Uint8Array([...fixture('cbrLame'), ...fixture('noXing')])
    expect(refusal(joined)).toMatch(/sample rate/)
    const flipped = fixture('noXing')
    const stream = demuxMp3(flipped)
    flipped[stream.offsets[20] + 3] |= 0xc0
    expect(refusal(flipped)).toMatch(/mono and stereo/)
  })
  // Each of these was measured to come out of Chromium on another timeline (scripts/verify-decode.mjs).
  const splice = (bytes: Uint8Array, at: number, insert: Uint8Array): Uint8Array => new Uint8Array([...bytes.subarray(0, at), ...insert, ...bytes.subarray(at)])
  const junk = Uint8Array.from({ length: 333 }, (_, i) => (i * 37 + 11) & 0x7f)
  it('anything between the ID3v2 tag and the first frame, even zeros', () => {
    const bytes = fixture('cbrLame')
    const start = id3v2Size(bytes, 0)
    expect(refusal(splice(bytes, start, junk))).toMatch(/before the first frame/)
    expect(refusal(splice(bytes, start, new Uint8Array(517)))).toMatch(/before the first frame/)
  })
  it('junk, a tag or a second Info frame between frames (damaged or joined files)', () => {
    const bytes = fixture('cbrLame')
    const stream = demuxMp3(bytes)
    const middle = stream.offsets[Math.floor(stream.packetCount / 2)]
    expect(refusal(splice(bytes, middle, junk))).toMatch(/333 bytes that are not audio between two frames/)
    const tag = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5])
    expect(refusal(splice(bytes, middle, tag))).toMatch(/ID3v2 tag between two frames/)
    // The same file twice, the second's tag cut off: its Info frame comes part-way.
    expect(refusal(new Uint8Array([...bytes, ...bytes.subarray(id3v2Size(bytes, 0))]))).toMatch(/second Xing\/Info header/)
  })
  it('more frames than the Info header counts', () => {
    const bytes = fixture('cbrLame')
    const stream = demuxMp3(bytes)
    // The frames again, no Info frame in front of them: the stream simply runs on past the count.
    const audio = bytes.subarray(stream.offsets[0], stream.offsets[stream.packetCount])
    expect(refusal(new Uint8Array([...bytes.subarray(0, stream.offsets[stream.packetCount]), ...audio]))).toMatch(/frames where the Info header counts/)
  })
  it('but not junk or tags after the last frame', () => {
    const bytes = fixture('cbrLame')
    const stream = demuxMp3(bytes)
    const tail = new Uint8Array([...bytes, ...junk, 0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5, ...junk])
    const withTail = demuxMp3(tail)
    expect(withTail.packetCount).toBe(stream.packetCount)
    expect(withTail.removed).toEqual(stream.removed)
  })
  it('nothing that is audio', () => {
    expect(refusal(new Uint8Array(0))).toMatch(/no MPEG audio/)
    expect(refusal(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5]))).toMatch(/tags but no audio/)
    expect(refusal(new TextEncoder().encode('<html><body>403 Forbidden</body></html>'.repeat(50)))).toMatch(/no MPEG audio/)
  })
  it('the registry refuses formats it has no demuxer for, and wraps a parser failure as a refusal', () => {
    expect(streamsFormat('mp3')).toBe(true)
    expect(streamsFormat('flac')).toBe(false)
    expect(() => demux('flac', new Uint8Array(4))).toThrow(DemuxRefusal)
  })
})

describe('demuxMp3 on truncated and corrupt files', () => {
  const check = (bytes: Uint8Array): void => {
    let stream
    try {
      stream = demuxMp3(bytes)
    } catch (error) {
      expect(isDemuxRefusal(error)).toBe(true)
      return
    }
    expect(stream.packetCount).toBeGreaterThan(0)
    expect(timelineFrames(stream)).toBeGreaterThanOrEqual(0)
    for (let i = 0; i < stream.packetCount; i++) {
      const start = stream.offsets[i]
      const packet = stream.packet(i)
      expect(start + packet.length).toBeLessThanOrEqual(bytes.length)
      expect(packet.length).toBeGreaterThan(4)
      expect(stream.prerollStart(i)).toBeLessThanOrEqual(i)
    }
    for (let k = 1; k < stream.removed.length; k++) expect(stream.removed[k].start).toBeGreaterThan(stream.removed[k - 1].end)
  }
  it('never throws anything but a refusal, never reads past the end', () => {
    const random = seededRandom(16)
    for (const f of MP3_FIXTURES) {
      const whole = bytesOf(f)
      for (let cut = 0; cut < whole.length; cut += 1 + Math.floor(random() * 97)) check(whole.subarray(0, cut))
      for (let trial = 0; trial < 60; trial++) {
        const bytes = whole.slice()
        const flips = 1 + Math.floor(random() * 40)
        for (let k = 0; k < flips; k++) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256)
        check(bytes)
        check(bytes.subarray(Math.floor(random() * bytes.length)))
      }
    }
  })
  it('survives random bytes and runs of sync words', () => {
    const random = seededRandom(3)
    for (let trial = 0; trial < 200; trial++) {
      const bytes = Uint8Array.from({ length: Math.floor(random() * 4000) }, () => (random() < 0.3 ? 0xff : Math.floor(random() * 256)))
      check(bytes)
    }
  })
})
