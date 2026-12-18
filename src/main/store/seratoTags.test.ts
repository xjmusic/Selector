import { describe, expect, it } from 'vitest'
import { parseId3v2, readAudioTagsOfBytes } from './audioTags'
import { SeratoCollector, parseSeratoAutotags, parseSeratoBeatGrid, parseSeratoMarkers2, seratoObjectOf } from './seratoTags'
import { bytesOf, seratoAutotags, seratoBeatGrid, seratoEncoded, seratoGeob, seratoMarkers2 } from '@shared/testing/seratoFixtures'

const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const be24 = (n: number): number[] => [(n >> 16) & 255, (n >> 8) & 255, n & 255]
const syncsafe = (n: number): number[] => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]
const latin = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

const CUES = [
  { index: 0, ms: 370, name: 'intro' },
  { index: 1, ms: 61_325, name: 'Drop' },
  { index: 3, ms: 122_280 },
  { index: 2, ms: 91_802, name: 'brëak' },
]
const LOOPS = [{ index: 0, startMs: 30_847, endMs: 38_467, name: 'vox' }]
const GRID = seratoBeatGrid({ sec: 0.37, bpm: 126 })

const frame23 = (id: string, body: Uint8Array): Uint8Array => bytesOf(latin(id), be32(body.length), [0, 0], body)
const MP3_FRAMES = bytesOf(...[0, 1, 2].map(() => bytesOf([0xff, 0xfb, 0x90, 0x00], new Uint8Array(413))))

function mp3WithSerato(): Uint8Array {
  const frames = bytesOf(
    frame23('TIT2', bytesOf([0], 'Tagged By Serato')),
    frame23('TBPM', bytesOf([0], '126')),
    frame23('GEOB', seratoGeob('Serato Overview', new Uint8Array(300).fill(7))),
    frame23('GEOB', seratoGeob('Serato Autotags', seratoAutotags(125.98))),
    frame23('GEOB', seratoGeob('Serato Markers2', seratoMarkers2(CUES, LOOPS))),
    frame23('GEOB', seratoGeob('Serato BeatGrid', GRID)),
  )
  return bytesOf(latin('ID3'), [3, 0, 0], syncsafe(frames.length + 32), frames, new Uint8Array(32), MP3_FRAMES)
}

const expected = {
  bpm: 126,
  beatSec: 0.37,
  gridMarkers: 1,
  cues: [
    { index: 0, sec: 0.37, name: 'intro' },
    { index: 1, sec: 61.325, name: 'Drop' },
    { index: 2, sec: 91.802, name: 'brëak' },
    { index: 3, sec: 122.28 },
  ],
  loops: [{ index: 0, startSec: 30.847, endSec: 38.467, name: 'vox' }],
}

describe('Serato objects', () => {
  it('names the object behind a GEOB description, a Vorbis comment and an MP4 field', () => {
    expect(seratoObjectOf('Serato BeatGrid')).toBe('beatgrid')
    expect(seratoObjectOf('SERATO_MARKERS_V2')).toBe('markers2')
    expect(seratoObjectOf('markersv2')).toBe('markers2')
    expect(seratoObjectOf('Serato Autotags')).toBe('autotags')
    expect(seratoObjectOf('Serato Overview')).toBeUndefined()
    expect(seratoObjectOf('Serato Markers_')).toBeUndefined()
  })

  it('reads the tempo and position of the last grid marker', () => {
    expect(parseSeratoBeatGrid(GRID)).toEqual({ bpm: 126, beatSec: expect.closeTo(0.37, 6), markers: 1 })
    const twoTempos = seratoBeatGrid({ sec: 30.5, bpm: 87.5 }, [{ sec: 0.25, beats: 64 }])
    expect(parseSeratoBeatGrid(twoTempos)).toEqual({ bpm: 87.5, beatSec: 30.5, markers: 2 })
  })

  it('refuses a grid that is cut short, empty or absurd', () => {
    expect(parseSeratoBeatGrid(GRID.subarray(0, 10))).toBeUndefined()
    expect(parseSeratoBeatGrid(bytesOf([1, 0], be32(0), new Uint8Array(9)))).toBeUndefined()
    expect(parseSeratoBeatGrid(bytesOf([1, 0], be32(0xffffffff), new Uint8Array(9)))).toBeUndefined()
    expect(parseSeratoBeatGrid(seratoBeatGrid({ sec: 0, bpm: 0 }))).toBeUndefined()
    expect(parseSeratoBeatGrid(seratoBeatGrid({ sec: 0, bpm: Number.NaN }))).toBeUndefined()
  })

  it('reads cues and loops in slot order, with names, skipping the entries it does not use', () => {
    expect(parseSeratoMarkers2(seratoMarkers2(CUES, LOOPS))).toEqual({ cues: expected.cues, loops: expected.loops })
  })

  it('reads markers whatever the length of the base64 text (Serato leaves the padding out)', () => {
    for (const name of ['', 'a', 'ab', 'abc', 'abcd']) {
      const parsed = parseSeratoMarkers2(seratoMarkers2([{ index: 0, ms: 1000, name }, { index: 1, ms: 2000 }], [], 0))
      expect(parsed?.cues.map((c) => c.sec)).toEqual([1, 2])
    }
  })

  it('keeps what precedes damage and never throws', () => {
    const whole = seratoMarkers2(CUES, LOOPS, 0)
    for (let cut = 0; cut <= whole.length; cut += 7) {
      const parsed = parseSeratoMarkers2(whole.subarray(0, cut))
      for (const cue of parsed?.cues ?? []) expect(expected.cues).toContainEqual(cue)
    }
    const noise = Uint8Array.from({ length: 600 }, (_, i) => (i * 7919 + 13) & 255)
    expect(() => parseSeratoMarkers2(noise)).not.toThrow()
    expect(() => parseSeratoBeatGrid(noise)).not.toThrow()
    expect(parseSeratoAutotags(noise)).toBeUndefined()
  })

  it('takes the tempo of the analysis when there is no grid', () => {
    const collector = new SeratoCollector()
    collector.add('autotags', seratoAutotags(125.98))
    expect(collector.result()).toEqual({ bpm: 125.98, cues: [], loops: [] })
    expect(new SeratoCollector().result()).toBeUndefined()
  })
})

describe('Serato objects in files', () => {
  it('MP3: GEOB frames of an ID3v2.3 tag', async () => {
    const tags = await readAudioTagsOfBytes(mp3WithSerato())
    expect(tags.title).toBe('Tagged By Serato')
    expect(tags.bpm).toBe(126)
    expect(tags.serato).toEqual(expected)
  })

  it('ID3v2.4 with syncsafe frame sizes, and a description in UTF-16', () => {
    const utf16 = (text: string): Uint8Array => bytesOf([0xff, 0xfe], new Uint8Array(Buffer.from(text, 'utf16le')))
    const geob = bytesOf([1], 'application/octet-stream', [0], utf16(''), [0, 0], utf16('Serato BeatGrid'), [0, 0], GRID)
    const frames = bytesOf(latin('GEOB'), syncsafe(geob.length), [0, 0], geob)
    const parsed = parseId3v2(bytesOf(latin('ID3'), [4, 0, 0], syncsafe(frames.length), frames))
    expect(parsed?.tags.serato).toEqual({ bpm: 126, beatSec: 0.37, gridMarkers: 1, cues: [], loops: [] })
  })

  it('AIFF: the same frames inside the ID3 chunk', async () => {
    const chunk = (id: string, body: Uint8Array): Uint8Array => bytesOf(latin(id), be32(body.length), body, body.length & 1 ? [0] : [])
    const frames = bytesOf(frame23('GEOB', seratoGeob('Serato Markers2', seratoMarkers2(CUES, LOOPS))), frame23('GEOB', seratoGeob('Serato BeatGrid', GRID)))
    const id3 = bytesOf(latin('ID3'), [3, 0, 0], syncsafe(frames.length), frames)
    const comm = chunk('COMM', bytesOf([0, 2], be32(16), [0, 16], [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0]))
    const body = bytesOf(latin('AIFF'), comm, chunk('SSND', new Uint8Array(72)), chunk('ID3 ', id3))
    const tags = await readAudioTagsOfBytes(bytesOf(latin('FORM'), be32(body.length), body))
    expect(tags.serato).toEqual(expected)
  })

  it('FLAC: base64 Vorbis comments, longer than an ordinary comment may be', async () => {
    const markers = `SERATO_MARKERS_V2=${seratoEncoded('Serato Markers2', seratoMarkers2(CUES, LOOPS, 12_000))}`
    expect(markers.length).toBeGreaterThan(8192)
    const entries = ['TITLE=Lossless', markers, `SERATO_BEATGRID=${seratoEncoded('Serato BeatGrid', GRID)}`]
    const comment = bytesOf(le32(4), 'test', le32(entries.length), ...entries.map((e) => bytesOf(le32(e.length), e)))
    const block = (type: number, data: Uint8Array, last = false): Uint8Array => bytesOf([(last ? 0x80 : 0) | type], be24(data.length), data)
    const tags = await readAudioTagsOfBytes(bytesOf(latin('fLaC'), block(0, new Uint8Array(34)), block(4, comment, true), new Uint8Array(32)))
    expect(tags.title).toBe('Lossless')
    expect(tags.serato).toEqual(expected)
  })

  it('MP4: free-form atoms of com.serato.dj', async () => {
    const atom = (type: string, ...body: (Uint8Array | number[] | string)[]): Uint8Array => {
      const content = bytesOf(...body)
      return bytesOf(be32(content.length + 8), latin(type), content)
    }
    const data = (text: string): Uint8Array => atom('data', be32(1), be32(0), text)
    const serato = (name: string, text: string): Uint8Array => atom('----', atom('mean', be32(0), 'com.serato.dj'), atom('name', be32(0), name), data(text))
    const ilst = atom(
      'ilst',
      atom('\u00a9nam', data('Bought On iTunes')),
      serato('markersv2', seratoEncoded('Serato Markers2', seratoMarkers2(CUES, LOOPS))),
      serato('beatgrid', seratoEncoded('Serato BeatGrid', GRID)),
      atom('----', atom('mean', be32(0), 'com.apple.iTunes'), atom('name', be32(0), 'initialkey'), data('5A')),
    )
    const moov = atom('moov', atom('udta', atom('meta', be32(0), ilst)))
    const tags = await readAudioTagsOfBytes(bytesOf(atom('ftyp', 'M4A ', be32(0), 'M4A mp42isom'), moov, atom('mdat', new Uint8Array(64))))
    expect(tags.title).toBe('Bought On iTunes')
    expect(tags.key).toBe('5A')
    expect(tags.serato).toEqual(expected)
  })

  it('a file without Serato objects has no Serato hints', async () => {
    const frames = frame23('TIT2', bytesOf([0], 'Plain'))
    const tags = await readAudioTagsOfBytes(bytesOf(latin('ID3'), [3, 0, 0], syncsafe(frames.length), frames, MP3_FRAMES))
    expect(tags.serato).toBeUndefined()
  })
})
