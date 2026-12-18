import { describe, expect, it } from 'vitest'
import { audioKeyOfBytes } from './audioKey'

type Part = Uint8Array | number[] | string
const cat = (...parts: Part[]): Uint8Array => {
  const arrays = parts.map((part) => (typeof part === 'string' ? new TextEncoder().encode(part) : part instanceof Uint8Array ? part : Uint8Array.from(part)))
  const out = new Uint8Array(arrays.reduce((sum, a) => sum + a.length, 0))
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

/** Stand-in audio: `length` bytes that depend on `seed`. Longer than two hash edges when asked, to cover both paths. */
const samples = (seed: number, length = 4000): Uint8Array => Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 17 + (i >> 8)) & 255)

const id3 = (title: string): Uint8Array => {
  const body = cat('TIT2', be32(title.length + 1), [0, 0, 0], title)
  return cat('ID3', [3, 0, 0], syncsafe(body.length), body)
}
const mp3Frames = (seed: number, length?: number): Uint8Array => cat([0xff, 0xfb, 0x90, 0x00], samples(seed, length))
const id3v1 = (title: string): Uint8Array => cat('TAG', title.padEnd(125, '\0'))
const apeTag = (value: string): Uint8Array => {
  const item = cat(le32(value.length), le32(0), 'Title\0', value)
  const footer = cat('APETAGEX', le32(2000), le32(item.length + 32), le32(1), le32(0), new Uint8Array(8))
  return cat(item, footer)
}

const riff = (id: string, body: Uint8Array): Uint8Array => cat(id, le32(body.length), body, body.length & 1 ? [0] : [])
const wav = (seed: number, ...extra: Uint8Array[]): Uint8Array => {
  const body = cat('WAVE', riff('fmt ', cat([1, 0, 2, 0], le32(44100), le32(176400), [4, 0, 16, 0])), ...extra.slice(0, 1), riff('data', samples(seed)), ...extra.slice(1))
  return cat('RIFF', le32(body.length), body)
}
const iff = (id: string, body: Uint8Array): Uint8Array => cat(id, be32(body.length), body, body.length & 1 ? [0] : [])
const aiff = (seed: number, ...extra: Uint8Array[]): Uint8Array => {
  const body = cat('AIFF', iff('COMM', new Uint8Array(18)), iff('SSND', cat(be32(0), be32(0), samples(seed))), ...extra)
  return cat('FORM', be32(body.length), body)
}
const flac = (seed: number, comment: string): Uint8Array =>
  cat('fLaC', [0], be24(34), new Uint8Array(34), [0x84], be24(comment.length), comment, [0xff, 0xf8], samples(seed))
const atom = (type: string, ...body: Part[]): Uint8Array => {
  const content = cat(...body)
  return cat(be32(content.length + 8), type, content)
}
const mp4 = (seed: number, title: string, moovLast = false): Uint8Array => {
  const ftyp = atom('ftyp', 'M4A ', be32(0))
  const moov = atom('moov', atom('udta', atom('meta', be32(0), atom('ilst', atom('\u00a9nam', atom('data', be32(1), be32(0), title))))))
  const mdat = atom('mdat', samples(seed))
  return moovLast ? cat(ftyp, mdat, moov) : cat(ftyp, moov, mdat)
}

describe('audioKeyOf: the audio alone, whatever the tags say', () => {
  const cases: { name: string; plain: Uint8Array; retagged: Uint8Array; other: Uint8Array }[] = [
    { name: 'MP3, a longer ID3v2 tag', plain: cat(id3('A'), mp3Frames(1)), retagged: cat(id3('A much longer title, as after Serato wrote its cues'), mp3Frames(1)), other: cat(id3('A'), mp3Frames(2)) },
    { name: 'MP3, no tag then a tag', plain: mp3Frames(1), retagged: cat(id3('Now it has one'), mp3Frames(1)), other: mp3Frames(2) },
    { name: 'MP3, an ID3v1 tag added at the end', plain: mp3Frames(1), retagged: cat(mp3Frames(1), id3v1('Old-style title')), other: cat(mp3Frames(2), id3v1('Old-style title')) },
    { name: 'MP3, an APEv2 tag and an ID3v1 tag at the end', plain: mp3Frames(1), retagged: cat(mp3Frames(1), apeTag('ReplayGain says'), id3v1('x')), other: cat(mp3Frames(2), apeTag('ReplayGain says'), id3v1('x')) },
    { name: 'MP3 longer than both hash edges', plain: cat(id3('A'), mp3Frames(1, 700_000)), retagged: cat(id3('Another title altogether'), mp3Frames(1, 700_000)), other: cat(id3('A'), mp3Frames(3, 700_000)) },
    { name: 'WAV, an id3 chunk after the samples', plain: wav(1), retagged: wav(1, new Uint8Array(0), riff('id3 ', id3('Serato writes here'))), other: wav(2) },
    { name: 'WAV, a LIST chunk before the samples', plain: wav(1), retagged: wav(1, riff('LIST', cat('INFO', riff('INAM', cat('Title', [0]))))), other: wav(2) },
    { name: 'AIFF, an ID3 chunk', plain: aiff(1), retagged: aiff(1, iff('ID3 ', id3('Tagged'))), other: aiff(2) },
    { name: 'FLAC, a longer Vorbis comment', plain: flac(1, 'TITLE=A'), retagged: flac(1, 'TITLE=A longer one\0SERATO_MARKERS_V2=abcdefgh'), other: flac(2, 'TITLE=A') },
    { name: 'M4A, a longer title in moov', plain: mp4(1, 'A'), retagged: mp4(1, 'A considerably longer title'), other: mp4(2, 'A') },
    { name: 'M4A, moov moved behind the audio', plain: mp4(1, 'A'), retagged: mp4(1, 'A', true), other: mp4(2, 'A', true) },
  ]
  for (const { name, plain, retagged, other } of cases) {
    it(name, async () => {
      const key = await audioKeyOfBytes(plain)
      expect(key).toMatch(/^a1:\d+:[0-9a-f]{40}$/)
      expect(retagged).not.toEqual(plain)
      expect(await audioKeyOfBytes(retagged)).toBe(key)
      expect(await audioKeyOfBytes(other)).not.toBe(key)
    })
  }

  it('does not pretend to know containers it cannot take apart', async () => {
    expect(await audioKeyOfBytes(cat('OggS', new Uint8Array(200)))).toBeNull()
    expect(await audioKeyOfBytes(cat('not audio at all, just some text in a file'))).toBeNull()
    expect(await audioKeyOfBytes(new Uint8Array(0))).toBeNull()
    // Truncated or lying headers end in null, never in a throw or an endless walk.
    expect(await audioKeyOfBytes(cat('RIFF', le32(999_999), 'WAVE', 'fmt ', le32(4_000_000_000)))).toBeNull()
    expect(await audioKeyOfBytes(cat(be32(0xffffffff), 'ftyp', new Uint8Array(40)))).toBeNull()
    expect(await audioKeyOfBytes(cat('fLaC', [0], be24(0xffffff)))).toBeNull()
  })
})
