import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  audioCodecOfMoov,
  findFrames,
  parseBpm,
  parseId3v2,
  readAudioTags,
  readAudioTagsOfBytes,
  sniffAudio,
  sniffAudioOfBytes,
  splitArtists,
} from './audioTags'

// ---- byte builders ---------------------------------------------------------------------------------
// Every fixture of the parser tests is built here, byte by byte, so they run wherever vitest does (CI has no ffmpeg).

const enc = new TextEncoder()
type Part = Uint8Array | number[] | string
const cat = (...parts: Part[]): Uint8Array => {
  const arrays = parts.map((part) => (typeof part === 'string' ? Uint8Array.from(part, (c) => c.charCodeAt(0)) : part instanceof Uint8Array ? part : Uint8Array.from(part)))
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0))
  let at = 0
  for (const a of arrays) {
    out.set(a, at)
    at += a.length
  }
  return out
}
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const be24 = (n: number): number[] => [(n >> 16) & 255, (n >> 8) & 255, n & 255]
const syncsafe = (n: number): number[] => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]
const utf16 = (text: string): Uint8Array => cat([0xff, 0xfe], new Uint8Array(Buffer.from(text, 'utf16le')))
const utf8 = (text: string): Uint8Array => enc.encode(text)

/** A JPEG as far as its first bytes go, with 0xFF bytes inside so unsynchronisation has something to do. */
const JPEG = cat([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 'JFIF', [0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xdb, 0xff, 0x00, 0xff, 0xe1, 0xff, 0xd9])
const PNG = cat([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 'IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])

/** Three MPEG-1 Layer III frames (128 kbit/s, 44.1 kHz: 417 bytes each), silent but structurally real. */
const MP3_FRAMES = cat(...[0, 1, 2].map(() => cat([0xff, 0xfb, 0x90, 0x00], new Uint8Array(413))))

/** Inserts 0x00 after every 0xFF that would otherwise look like a sync or an escape (ID3 unsynchronisation). */
const unsync = (bytes: Uint8Array): Uint8Array => {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    out.push(bytes[i])
    if (bytes[i] === 0xff && (i + 1 === bytes.length || bytes[i + 1] >= 0xe0 || bytes[i + 1] === 0)) out.push(0)
  }
  return Uint8Array.from(out)
}

const frame23 = (id: string, body: Uint8Array): Uint8Array => cat(id, be32(body.length), [0, 0], body)

function id3v23(): Uint8Array {
  const frames = cat(
    frame23('TIT2', cat([1], utf16('Ünïcode Títle 日本'))),
    frame23('TPE1', cat([0], Uint8Array.from(Buffer.from('Artist A/Artist B', 'latin1')))),
    frame23('TALB', cat([1], utf16('The Album'))),
    frame23('TBPM', cat([0], '128')),
    frame23('TKEY', cat([0], 'Am')),
    frame23('TSRC', cat([0], 'US-RC1-76-07839')),
    frame23('APIC', cat([1], 'image/jpeg', [0], [3], utf16('cover'), [0, 0], JPEG)),
  )
  return cat('ID3', [3, 0, 0], syncsafe(frames.length + 64), frames, new Uint8Array(64), MP3_FRAMES)
}

function id3v22(): Uint8Array {
  const frame = (id: string, body: Uint8Array): Uint8Array => cat(id, be24(body.length), body)
  const frames = cat(
    frame('TT2', cat([0], 'Two Two Title')),
    frame('TP1', cat([1], utf16('Älpha / Beta'))),
    frame('TAL', cat([0], 'Old Album')),
    frame('TBP', cat([0], '126')),
    frame('TKE', cat([0], 'Gm')),
    frame('PIC', cat([0], 'JPG', [3], [0], JPEG)),
  )
  return cat('ID3', [2, 0, 0], syncsafe(frames.length + 100), frames, new Uint8Array(100), MP3_FRAMES)
}

/** v2.3 with whole-tag unsynchronisation and an extended header. */
function id3v23Unsync(): Uint8Array {
  const frames = cat(
    frame23('TIT2', cat([1], utf16('Unsync Títle'))),
    frame23('TBPM', cat([0], '174')),
    frame23('APIC', cat([1], 'image/jpeg', [0], [3], utf16('cover'), [0, 0], JPEG)),
    frame23('TPE1', cat([0], 'After The Picture')),
  )
  const extended = cat(be32(6), [0, 0], be32(0))
  const body = unsync(cat(extended, frames))
  return cat('ID3', [3, 0, 0x80 | 0x40], syncsafe(body.length), body, MP3_FRAMES)
}

/** v2.4: per-frame unsynchronisation + data length indicator, null-separated artists, TXXX fields, extended header. */
function id3v24(): Uint8Array {
  const frame = (id: string, body: Uint8Array, flags = 0): Uint8Array => {
    let data = body
    if (flags & 2) data = unsync(data)
    if (flags & 1) data = cat(syncsafe(body.length), data)
    return cat(id, syncsafe(data.length), [0, flags], data)
  }
  const frames = cat(
    frame('TIT2', cat([3], utf8('Four Títle'))),
    frame('TPE1', cat([3], utf8('One\u0000Two\u0000Three'))),
    frame('TKEY', cat([3], '11B')),
    frame('APIC', cat([3], 'image/png', [0], [3], 'front', [0], PNG, new Uint8Array(200), [0xff, 0xe0, 0xff, 0x00]), 3),
    frame('TXXX', cat([3], 'BPM', [0], '133.33')),
    frame('TXXX', cat([3], 'ISRC', [0], 'GBAAA2600001')),
  )
  const body = cat(syncsafe(6), [1, 0], frames)
  return cat('ID3', [4, 0, 0x40], syncsafe(body.length), body, MP3_FRAMES)
}

/** v2.4 the way old iTunes wrote it: frame sizes are plain big-endian, which only shows on frames over 127 bytes. */
function id3v24PlainSizes(): Uint8Array {
  const frames = cat(
    frame23('TALB', cat([3], 'x'.repeat(300))),
    frame23('TIT2', cat([3], 'After a big non-syncsafe frame')),
    frame23('TPE1', cat([3], 'Late Artist')),
  )
  return cat('ID3', [4, 0, 0], syncsafe(frames.length), frames, MP3_FRAMES)
}

function id3v1Only(): Uint8Array {
  const tag = new Uint8Array(128)
  tag.set(cat('TAG'), 0)
  tag.set(cat('V1 Title'), 3)
  tag.set(cat('V1 Artist'), 33)
  tag.set(cat('V1 Album'), 63)
  return cat(MP3_FRAMES, tag)
}

const riffChunk = (id: string, body: Uint8Array): Uint8Array => cat(id, le32(body.length), body, body.length & 1 ? [0] : [])
const WAV_FMT = riffChunk('fmt ', cat([1, 0, 2, 0], le32(44100), le32(176400), [4, 0, 16, 0]))
const wav = (...chunks: Uint8Array[]): Uint8Array => {
  const body = cat('WAVE', WAV_FMT, riffChunk('data', new Uint8Array(64)), ...chunks)
  return cat('RIFF', le32(body.length), body)
}

function wavInfo(): Uint8Array {
  const info = cat('INFO', riffChunk('INAM', cat('Peak Hour', [0])), riffChunk('IART', cat(utf8('Hardline, Støj'), [0])), riffChunk('IPRD', cat('Warehouse Tools', [0])))
  return wav(riffChunk('LIST', info))
}

/** The ID3v2 tag of `id3v23()` without the audio behind it, as it sits inside a WAV or AIFF chunk. */
function bareId3(): Uint8Array {
  const whole = id3v23()
  return whole.subarray(0, whole.length - MP3_FRAMES.length)
}

const wavId3 = (): Uint8Array => wav(riffChunk('id3 ', bareId3()))

function aiffId3(): Uint8Array {
  const chunk = (id: string, body: Uint8Array): Uint8Array => cat(id, be32(body.length), body, body.length & 1 ? [0] : [])
  const comm = chunk('COMM', cat([0, 2], be32(16), [0, 16], [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0]))
  // ffmpeg writes NAME as well as the ID3 chunk; the ID3 chunk is the richer source and must win.
  const body = cat('AIFF', comm, chunk('NAME', cat('Name Chunk Title')), chunk('SSND', new Uint8Array(72)), chunk('ID3 ', bareId3()))
  return cat('FORM', be32(body.length), body)
}

function vorbisComment(entries: string[]): Uint8Array {
  const vendor = utf8('selector test')
  return cat(le32(vendor.length), vendor, le32(entries.length), ...entries.map((entry) => cat(le32(utf8(entry).length), utf8(entry))))
}

function flacPicture(image: Uint8Array, mime: string): Uint8Array {
  return cat(be32(3), be32(mime.length), mime, be32(0), be32(1), be32(1), be32(24), be32(0), be32(image.length), image)
}

function flac(): Uint8Array {
  const block = (type: number, body: Uint8Array, last = false): Uint8Array => cat([(last ? 0x80 : 0) | type], be24(body.length), body)
  const comment = vorbisComment(['TITLE=Low Tide', 'ARTIST=Deep Unit', 'artist=Second Artist', 'ALBUM=Tides', 'BPM=122', 'INITIALKEY=8A', 'ISRC=GBAAA2600002'])
  return cat('fLaC', block(0, new Uint8Array(34)), block(4, comment), block(6, flacPicture(PNG, 'image/png'), true), new Uint8Array(32))
}

function oggPage(serial: number, sequence: number, packet: Uint8Array, headerType = 0): Uint8Array {
  const lacing: number[] = []
  for (let left = packet.length; ; left -= 255) {
    if (left < 255) {
      lacing.push(left)
      break
    }
    lacing.push(255)
  }
  return cat('OggS', [0, headerType], new Uint8Array(8), le32(serial), le32(sequence), [0, 0, 0, 0], [lacing.length], lacing, packet)
}

function oggVorbis(): Uint8Array {
  const identification = cat([1], 'vorbis', new Uint8Array(23))
  // Long enough to need more than one lacing value, with the picture the way Vorbis carries it: base64 of a FLAC picture block.
  const picture = Buffer.from(flacPicture(JPEG, 'image/jpeg')).toString('base64')
  const comment = cat([3], 'vorbis', vorbisComment(['TITLE=Free As In Beats', 'ARTIST=Open Source Ollie', 'ALBUM=Xiph', 'TEMPO=127', `METADATA_BLOCK_PICTURE=${picture}`, `COMMENT=${'x'.repeat(400)}`]), [1])
  return cat(oggPage(7, 0, identification, 2), oggPage(7, 1, comment), oggPage(7, 2, new Uint8Array(40)))
}

function opus(): Uint8Array {
  const comment = cat('OpusTags', vorbisComment(['TITLE=Opus Title', 'ARTIST=Opus Artist']))
  return cat(oggPage(9, 0, cat('OpusHead', new Uint8Array(11)), 2), oggPage(9, 1, comment))
}

const atom = (type: string, ...body: Part[]): Uint8Array => {
  const content = cat(...body)
  // The four-character type may hold '©' (0xA9), which is one byte in MP4 but two in UTF-8.
  return cat(be32(content.length + 8), Uint8Array.from(type, (c) => c.charCodeAt(0)), content)
}
const dataAtom = (type: number, value: Uint8Array): Uint8Array => atom('data', be32(type), be32(0), value)

function mp4(codec: string, options: { moovLast?: boolean; quicktimeMeta?: boolean } = {}): Uint8Array {
  const ilst = atom(
    'ilst',
    atom('©nam', dataAtom(1, utf8('Sorry I Am Early'))),
    atom('©ART', dataAtom(1, utf8('Kiko & The Fixtures'))),
    atom('©alb', dataAtom(1, utf8('iTunes Purchases'))),
    atom('tmpo', dataAtom(21, Uint8Array.from([0, 126]))),
    atom('covr', dataAtom(13, JPEG)),
    atom('----', atom('mean', be32(0), 'com.apple.iTunes'), atom('name', be32(0), 'initialkey'), dataAtom(1, utf8('5A'))),
    atom('----', atom('mean', be32(0), 'com.apple.iTunes'), atom('name', be32(0), 'ISRC'), dataAtom(1, utf8('GBAAA2600003'))),
  )
  const meta = options.quicktimeMeta ? atom('meta', ilst) : atom('meta', be32(0), atom('hdlr', new Uint8Array(25)), ilst)
  const stsd = atom('stsd', be32(0), be32(1), be32(36), codec, new Uint8Array(28))
  const track = atom('trak', atom('mdia', atom('hdlr', be32(0), be32(0), 'soun', new Uint8Array(13)), atom('minf', atom('stbl', stsd))))
  const moov = atom('moov', atom('mvhd', new Uint8Array(100)), track, atom('udta', meta))
  const ftyp = atom('ftyp', 'M4A ', be32(0), 'M4A mp42isom')
  const mdat = atom('mdat', new Uint8Array(256))
  return options.moovLast ? cat(ftyp, mdat, moov) : cat(ftyp, moov, mdat)
}

const artworkBytes = (art: { data: Uint8Array } | undefined): number[] | undefined => (art ? [...art.data] : undefined)

// ---- parser tests on hand-built bytes -----------------------------------------------------------------

describe('readAudioTags: ID3', () => {
  it('reads ID3v2.3 with UTF-16 text, tempo, key, ISRC and the cover byte for byte', async () => {
    const tags = await readAudioTagsOfBytes(id3v23())
    expect(tags).toMatchObject({ title: 'Ünïcode Títle 日本', artists: ['Artist A/Artist B'], album: 'The Album', bpm: 128, key: 'Am', isrc: 'USRC17607839' })
    expect(tags.artwork?.mime).toBe('image/jpeg')
    expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
    expect(tags.sources).toEqual(['id3v2.3'])
  })

  it('reads the three-letter frames of ID3v2.2, including PIC', async () => {
    const tags = await readAudioTagsOfBytes(id3v22())
    expect(tags).toMatchObject({ title: 'Two Two Title', artists: ['Älpha', 'Beta'], album: 'Old Album', bpm: 126, key: 'Gm' })
    expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
  })

  it('undoes whole-tag unsynchronisation and steps over an extended header', async () => {
    const tags = await readAudioTagsOfBytes(id3v23Unsync())
    expect(tags).toMatchObject({ title: 'Unsync Títle', bpm: 174, artists: ['After The Picture'] })
    // The picture holds 0xFF 0x00 and 0xFF 0xE1: both come back exactly as they went in.
    expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
  })

  it('reads ID3v2.4: per-frame unsynchronisation, data length indicator, several artists, TXXX fields', async () => {
    const tags = await readAudioTagsOfBytes(id3v24())
    expect(tags).toMatchObject({ title: 'Four Títle', artists: ['One', 'Two', 'Three'], key: '11B', bpm: 133.33, isrc: 'GBAAA2600001' })
    expect(tags.artwork?.mime).toBe('image/png')
    expect(tags.artwork?.data.length).toBe(PNG.length + 204)
  })

  it('copes with v2.4 frame sizes that are not syncsafe', async () => {
    const tags = await readAudioTagsOfBytes(id3v24PlainSizes())
    expect(tags).toMatchObject({ title: 'After a big non-syncsafe frame', artists: ['Late Artist'] })
    expect(tags.album).toHaveLength(300)
  })

  it('falls back to ID3v1 at the end of the file', async () => {
    const tags = await readAudioTagsOfBytes(id3v1Only())
    expect(tags).toMatchObject({ title: 'V1 Title', artists: ['V1 Artist'], album: 'V1 Album', sources: ['id3v1'] })
  })

  it('parses a bare tag without the audio', () => {
    expect(parseId3v2(bareId3())?.tags.title).toBe('Ünïcode Títle 日本')
    expect(parseId3v2(Uint8Array.from([1, 2, 3]))).toBeNull()
  })
})

describe('readAudioTags: other containers', () => {
  it('reads WAV LIST/INFO', async () => {
    expect(await readAudioTagsOfBytes(wavInfo())).toMatchObject({ title: 'Peak Hour', artists: ['Hardline', 'Støj'], album: 'Warehouse Tools', sources: ['riff-info'] })
  })

  it('reads the id3 chunk of a WAV', async () => {
    const tags = await readAudioTagsOfBytes(wavId3())
    expect(tags).toMatchObject({ title: 'Ünïcode Títle 日本', bpm: 128, sources: ['riff-id3v2.3'] })
    expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
  })

  it('prefers the ID3 chunk of an AIFF over its NAME chunk', async () => {
    const tags = await readAudioTagsOfBytes(aiffId3())
    expect(tags).toMatchObject({ title: 'Ünïcode Títle 日本', album: 'The Album', key: 'Am' })
  })

  it('reads FLAC comments (any case, several artists) and the picture block', async () => {
    const tags = await readAudioTagsOfBytes(flac())
    expect(tags).toMatchObject({ title: 'Low Tide', artists: ['Deep Unit', 'Second Artist'], album: 'Tides', bpm: 122, key: '8A', isrc: 'GBAAA2600002' })
    expect(artworkBytes(tags.artwork)).toEqual([...PNG])
  })

  it('reads FLAC behind an ID3v2 tag, the tag winning', async () => {
    const tags = await readAudioTagsOfBytes(cat(bareId3(), flac()))
    expect(tags.title).toBe('Ünïcode Títle 日本')
    expect(tags.sources).toEqual(['id3v2.3'])
  })

  it('rebuilds the Vorbis comment packet from Ogg lacing, with its base64 picture', async () => {
    const tags = await readAudioTagsOfBytes(oggVorbis())
    expect(tags).toMatchObject({ title: 'Free As In Beats', artists: ['Open Source Ollie'], album: 'Xiph', bpm: 127, sources: ['ogg-vorbis'] })
    expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
  })

  it('reads OpusTags', async () => {
    expect(await readAudioTagsOfBytes(opus())).toMatchObject({ title: 'Opus Title', artists: ['Opus Artist'], sources: ['ogg-opus'] })
  })

  it('reads MP4 atoms, including free-form key and ISRC, wherever moov sits', async () => {
    for (const options of [{}, { moovLast: true }, { quicktimeMeta: true }]) {
      const tags = await readAudioTagsOfBytes(mp4('mp4a', options))
      expect(tags).toMatchObject({ title: 'Sorry I Am Early', artists: ['Kiko & The Fixtures'], album: 'iTunes Purchases', bpm: 126, key: '5A', isrc: 'GBAAA2600003' })
      expect(artworkBytes(tags.artwork)).toEqual([...JPEG])
    }
  })

  it('yields nothing, without complaint, for things that carry no tags', async () => {
    expect(await readAudioTagsOfBytes(new Uint8Array(0))).toEqual({ sources: [] })
    expect(await readAudioTagsOfBytes(MP3_FRAMES)).toEqual({ sources: [] })
    expect(await readAudioTagsOfBytes(utf8('<html>403 Forbidden</html>'.repeat(50)))).toEqual({ sources: [] })
  })
})

describe('tag text helpers', () => {
  it('splits artists on the separators taggers use, and leaves a bare slash alone', () => {
    expect(splitArtists('A, B feat. C')).toEqual(['A', 'B', 'C'])
    expect(splitArtists('A; B')).toEqual(['A', 'B'])
    expect(splitArtists('One\u0000Two')).toEqual(['One', 'Two'])
    expect(splitArtists('AC/DC')).toEqual(['AC/DC'])
    expect(splitArtists('Chase & Status vs. Someone')).toEqual(['Chase & Status', 'Someone'])
    // " x " is part of as many names as it is a separator.
    expect(splitArtists('Malcolm x Friends')).toEqual(['Malcolm x Friends'])
    expect(splitArtists('A, a, A')).toEqual(['A'])
  })

  it('accepts only plausible tempos', () => {
    expect(parseBpm('128')).toBe(128)
    expect(parseBpm('127,98')).toBe(127.98)
    expect(parseBpm('0')).toBeUndefined()
    expect(parseBpm('999')).toBeUndefined()
    expect(parseBpm('fast')).toBeUndefined()
    expect(parseBpm(undefined)).toBeUndefined()
  })
})

describe('sniffAudio', () => {
  it('names each container from its own bytes', async () => {
    expect(await sniffAudioOfBytes(id3v23())).toEqual({ container: 'mp3' })
    expect(await sniffAudioOfBytes(MP3_FRAMES)).toEqual({ container: 'mp3' })
    expect(await sniffAudioOfBytes(id3v1Only())).toEqual({ container: 'mp3' })
    expect(await sniffAudioOfBytes(wavInfo())).toEqual({ container: 'wav' })
    expect(await sniffAudioOfBytes(aiffId3())).toEqual({ container: 'aiff' })
    expect(await sniffAudioOfBytes(flac())).toEqual({ container: 'flac' })
    expect(await sniffAudioOfBytes(cat(bareId3(), flac()))).toEqual({ container: 'flac' })
    expect(await sniffAudioOfBytes(oggVorbis())).toEqual({ container: 'ogg' })
    expect(await sniffAudioOfBytes(mp4('mp4a'))).toEqual({ container: 'mp4', codec: 'mp4a' })
  })

  it('tells Apple Lossless from AAC inside an .m4a, wherever moov sits', async () => {
    expect(await sniffAudioOfBytes(mp4('alac'))).toEqual({ container: 'mp4', codec: 'alac' })
    expect(await sniffAudioOfBytes(mp4('alac', { moovLast: true }))).toEqual({ container: 'mp4', codec: 'alac' })
    expect(audioCodecOfMoov(new Uint8Array(40))).toBeUndefined()
  })

  it('recognises raw AAC (ADTS) frames', () => {
    // Two ADTS frames of 32 bytes: sync 0xFFF, layer 00, frame length in bits 30..42.
    const adts = (): Uint8Array => cat([0xff, 0xf1, 0x50, 0x80, 0x04, 0x1f, 0xfc], new Uint8Array(25))
    expect(findFrames(cat(adts(), adts(), adts()))).toBe('aac')
  })

  it('refuses what is not audio, whatever it is called', async () => {
    expect(await sniffAudioOfBytes(utf8('This is not an MP3. It is an HTML error page.\n<html><body>403 Forbidden</body></html>\n'.repeat(200)))).toEqual({ container: null })
    expect(await sniffAudioOfBytes(new Uint8Array(0))).toEqual({ container: null })
    expect(await sniffAudioOfBytes(new Uint8Array(5000))).toEqual({ container: null })
    // Windows Media (ASF) renamed to .m4a.
    expect(await sniffAudioOfBytes(cat([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11], new Uint8Array(400)))).toEqual({ container: null })
    // One stray sync word with nothing in step behind it is not a stream.
    expect(findFrames(cat(new Uint8Array(100), [0xff, 0xfb, 0x90, 0x00], new Uint8Array(1000).fill(0x55)))).toBeNull()
  })
})

// ---- malformed input: never throw, never hang ---------------------------------------------------------

describe('malformed input', () => {
  const fixtures: Record<string, () => Uint8Array> = { id3v22, id3v23, id3v23Unsync, id3v24, id3v24PlainSizes, id3v1Only, wavInfo, wavId3, aiffId3, flac, oggVorbis, opus, mp4: () => mp4('mp4a'), mp4MoovLast: () => mp4('alac', { moovLast: true }) }
  // Deterministic, so a failure can be reproduced.
  let seed = 12345
  const random = (): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32)

  /** Both readers on the same bytes; fails the test if either throws or takes implausibly long. */
  const survive = async (bytes: Uint8Array, what: string): Promise<void> => {
    const started = performance.now()
    try {
      await readAudioTagsOfBytes(bytes)
      await sniffAudioOfBytes(bytes)
    } catch (error) {
      throw new Error(`${what} threw: ${String(error)}`)
    }
    const elapsed = performance.now() - started
    if (elapsed > 1000) throw new Error(`${what} took ${elapsed.toFixed(0)} ms`)
  }

  it('survives every truncation of every fixture', async () => {
    for (const [name, build] of Object.entries(fixtures)) {
      const bytes = build()
      const step = Math.max(1, Math.floor(bytes.length / 400))
      for (let length = 0; length < bytes.length; length += step) await survive(bytes.subarray(0, length), `${name} truncated to ${length}`)
    }
  })

  it('survives random byte flips', async () => {
    for (const [name, build] of Object.entries(fixtures)) {
      for (let i = 0; i < 300; i++) {
        const bytes = build()
        const flips = 1 + Math.floor(random() * 8)
        for (let k = 0; k < flips; k++) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256)
        await survive(bytes, `${name} flip #${i}`)
      }
    }
  })

  it('survives a length field gone absurd at any position', async () => {
    for (const [name, build] of Object.entries(fixtures)) {
      const length = build().length
      const step = Math.max(1, Math.floor(length / 300))
      for (let at = 0; at + 4 <= length; at += step) {
        for (const filler of [0xff, 0x7f, 0x00]) {
          const bytes = build()
          bytes.fill(filler, at, at + 4)
          await survive(bytes, `${name} with 0x${filler.toString(16)} x4 at ${at}`)
        }
      }
    }
  })

  it('survives random bodies behind a valid ID3 header', () => {
    for (let i = 0; i < 20_000; i++) {
      const length = 10 + Math.floor(random() * 400)
      const bytes = new Uint8Array(length)
      for (let k = 0; k < length; k++) bytes[k] = Math.floor(random() * 256)
      bytes.set([0x49, 0x44, 0x33, 2 + (i % 3), 0, [0, 0x80, 0x40, 0xc0][i % 4], 0, 0, (length >> 7) & 0x7f, length & 0x7f])
      expect(() => parseId3v2(bytes)).not.toThrow()
    }
  })

  it('does not allocate what a header merely claims', async () => {
    // A tag that says it is 200 MB, an Ogg page chain that never ends, a FLAC block larger than the file.
    await survive(cat('ID3', [3, 0, 0], [0x5f, 0x7f, 0x7f, 0x7f], new Uint8Array(64)), 'huge ID3 size')
    await survive(cat('fLaC', [4], [0xff, 0xff, 0xff], new Uint8Array(64)), 'huge FLAC block')
    await survive(cat(...Array.from({ length: 200 }, (_, i) => oggPage(1, i, new Uint8Array(255).fill(1)))), 'endless Ogg packet')
    await survive(cat(atom('ftyp', 'M4A '), [0, 0, 0, 1], 'moov', [0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 'moov with a 64-bit size')
  })
})

// ---- real files, when ffmpeg is here to make them ----------------------------------------------------

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
if (!hasFfmpeg) console.warn('[audioTags.test] ffmpeg is not on PATH: the tests against real encoder output are skipped (the parser tests above still ran)')

describe.skipIf(!hasFfmpeg)('real files written by ffmpeg', () => {
  let dir: string
  const ffmpeg = (...args: string[]): void => void execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] })
  const meta = ['-metadata', 'title=Café del Sol (Original Mix)', '-metadata', 'artist=Ana Límon', '-metadata', 'album=Été Éternel', '-metadata', 'TBPM=128', '-metadata', 'tmpo=128']
  const tone = ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.4']
  let cover: Uint8Array

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'selector-tags-'))
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=1', '-frames:v', '1', join(dir, 'cover.jpg'))
    cover = new Uint8Array(readFileSync(join(dir, 'cover.jpg')))
    const withArt = (out: string, codec: string[]): void =>
      ffmpeg(...tone, '-i', join(dir, 'cover.jpg'), '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic', ...codec, ...meta, join(dir, out))
    const plain = (out: string, codec: string[]): void => ffmpeg(...tone, '-map', '0:a', ...codec, ...meta, join(dir, out))
    withArt('v23.mp3', ['-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3'])
    withArt('v24.mp3', ['-c:a', 'libmp3lame', '-q:a', '4', '-id3v2_version', '4'])
    withArt('aac.m4a', ['-c:a', 'aac', '-b:a', '96k'])
    withArt('alac.m4a', ['-c:a', 'alac'])
    withArt('pic.flac', ['-c:a', 'flac'])
    withArt('id3.aiff', ['-c:a', 'pcm_s16be', '-write_id3v2', '1'])
    plain('vorbis.ogg', ['-c:a', 'libvorbis', '-q:a', '3'])
    plain('opus.ogg', ['-c:a', 'libopus', '-b:a', '64k'])
    plain('info.wav', ['-c:a', 'pcm_s16le'])
    plain('raw.aac', ['-c:a', 'aac', '-b:a', '96k', '-f', 'adts'])
    ffmpeg(...tone, '-map', '0:a', '-c:a', 'libmp3lame', '-b:a', '64k', '-ac', '1', '-map_metadata', '-1', '-id3v2_version', '0', '-write_xing', '0', join(dir, 'bare.mp3'))
    writeFileSync(join(dir, 'text.mp3'), 'This is not an MP3.\n<html><body>403 Forbidden</body></html>\n'.repeat(200))
  }, 120_000)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const expected = { title: 'Café del Sol (Original Mix)', artists: ['Ana Límon'], album: 'Été Éternel' }

  it.each([
    ['v23.mp3', 'mp3', true],
    ['v24.mp3', 'mp3', true],
    ['aac.m4a', 'mp4', true],
    ['alac.m4a', 'mp4', true],
    ['pic.flac', 'flac', true],
    ['id3.aiff', 'aiff', true],
    ['vorbis.ogg', 'ogg', false],
    ['opus.ogg', 'ogg', false],
    ['info.wav', 'wav', false],
  ] as const)('%s: tags and container', async (file, container, hasArt) => {
    const tags = await readAudioTags(join(dir, file))
    expect(tags).toMatchObject(expected)
    // ffmpeg writes no tempo into RIFF INFO (and no id3 chunk into a WAV at all; that chunk is covered by the hand-built fixture).
    if (file !== 'info.wav') expect(tags.bpm).toBe(128)
    if (hasArt) expect(artworkBytes(tags.artwork)).toEqual([...cover])
    else expect(tags.artwork).toBeUndefined()
    expect((await sniffAudio(join(dir, file))).container).toBe(container)
  })

  it('names the codec inside an .m4a', async () => {
    expect((await sniffAudio(join(dir, 'aac.m4a'))).codec).toBe('mp4a')
    expect((await sniffAudio(join(dir, 'alac.m4a'))).codec).toBe('alac')
  })

  it('recognises audio without any tag, and refuses text with an audio name', async () => {
    expect(await sniffAudio(join(dir, 'bare.mp3'))).toEqual({ container: 'mp3' })
    expect(await readAudioTags(join(dir, 'bare.mp3'))).toEqual({ sources: [] })
    expect(await sniffAudio(join(dir, 'raw.aac'))).toEqual({ container: 'aac' })
    expect(await sniffAudio(join(dir, 'text.mp3'))).toEqual({ container: null })
  })
})
