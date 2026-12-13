import { describe, expect, it } from 'vitest'
import { AUDIO_EXTENSIONS } from '@shared/types'
import { audioFormatOf, contentTypeOf, guessTagsFromFileName, isAudioFileName, sanitiseFileName } from './audioFiles'
import { normaliseIsrc, normaliseText, sameArtistAndTitle } from './trackMatching'
import { decodeWaveform, encodeWaveform } from './waveformCodec'

describe('audio file names', () => {
  it('maps every supported extension to a format and a content type', () => {
    for (const extension of AUDIO_EXTENSIONS) {
      expect(() => audioFormatOf(`x.${extension}`)).not.toThrow()
      expect(contentTypeOf(`x.${extension}`)).toMatch(/^audio\//)
      expect(isAudioFileName(`X.${extension.toUpperCase()}`)).toBe(true)
    }
    expect(audioFormatOf('a.AIF')).toBe('aiff')
    expect(audioFormatOf('a.aac')).toBe('m4a')
    expect(() => audioFormatOf('a.exe')).toThrow(/not a supported audio file/)
    expect(() => audioFormatOf('mp3')).toThrow(/not a supported audio file/)
    expect(contentTypeOf('a.txt')).toBe('application/octet-stream')
  })

  it('sanitises names for every OS while keeping the extension', () => {
    expect(sanitiseFileName('C:\\Music\\AC/DC: "Back" <In> Black?.MP3')).toBe('DC_ _Back_ _In_ Black_.mp3')
    expect(sanitiseFileName('/home/u/..hidden .flac')).toBe('hidden.flac')
    expect(sanitiseFileName('CON.wav')).toBe('audio-CON.wav')
    expect(sanitiseFileName('???.ogg')).toBe('___.ogg')
    expect(sanitiseFileName(' .mp3')).toBe('audio.mp3')
    const long = sanitiseFileName(`${'x'.repeat(400)}.m4a`)
    expect(long.length).toBeLessThanOrEqual(124)
    expect(long.endsWith('.m4a')).toBe(true)
    expect(sanitiseFileName('a\u0000b\tc.wav')).toBe('a_b_c.wav')
  })

  it('guesses artist and title from "Artist - Title" names', () => {
    expect(guessTagsFromFileName('/x/Daft Punk - Around the World.mp3')).toEqual({ title: 'Around the World', artists: ['Daft Punk'] })
    expect(guessTagsFromFileName('03. Bicep, Hammer - Dahlia (Original Mix).wav')).toEqual({
      title: 'Dahlia (Original Mix)',
      artists: ['Bicep', 'Hammer'],
    })
    expect(guessTagsFromFileName('Above & Beyond feat. Zoë Johnston – Good For Me.flac')).toEqual({
      title: 'Good For Me',
      artists: ['Above & Beyond', 'Zoë Johnston'],
    })
    expect(guessTagsFromFileName('Artist_-_Some_Title.aiff')).toEqual({ title: 'Some Title', artists: ['Artist'] })
    expect(guessTagsFromFileName('Jay-Z - 99 Problems.mp3')).toEqual({ title: '99 Problems', artists: ['Jay-Z'] })
    expect(guessTagsFromFileName('just a title.mp3')).toEqual({ title: 'just a title', artists: [] })
    expect(guessTagsFromFileName('.mp3')).toEqual({ title: '.mp3', artists: [] })
  })

  it('looks past what stores and rippers put in front of the name', () => {
    // The commonest DJ pattern of all: the track number used to be taken for the artist.
    expect(guessTagsFromFileName('01 - Dj Fixture - Night Drive (Extended Mix).mp3')).toEqual({ title: 'Night Drive (Extended Mix)', artists: ['Dj Fixture'] })
    expect(guessTagsFromFileName('7) Artist - Title.mp3')).toEqual({ title: 'Title', artists: ['Artist'] })
    expect(guessTagsFromFileName('03 Artist - Title.mp3')).toEqual({ title: 'Title', artists: ['Artist'] })
    // A Beatport download: numeric id, underscores, no artist in the name.
    expect(guessTagsFromFileName('12345678_Lossless_Purchase_(Extended_Mix).aiff')).toEqual({ title: 'Lossless Purchase (Extended Mix)', artists: [] })
    expect(guessTagsFromFileName('12345678_Some_Artist_-_A_Title.wav')).toEqual({ title: 'A Title', artists: ['Some Artist'] })
    // Numbers that are names stay.
    expect(guessTagsFromFileName('808 State - Pacific State.mp3')).toEqual({ title: 'Pacific State', artists: ['808 State'] })
    expect(guessTagsFromFileName('50 Cent - In Da Club.mp3')).toEqual({ title: 'In Da Club', artists: ['50 Cent'] })
    expect(guessTagsFromFileName('1999.mp3')).toEqual({ title: '1999', artists: [] })
    expect(guessTagsFromFileName('01 Intro.mp3')).toEqual({ title: '01 Intro', artists: [] })
    // "Artist_Title" cannot be told from a two-word title.
    expect(guessTagsFromFileName('Slowpoke_Sundown.wav')).toEqual({ title: 'Slowpoke Sundown', artists: [] })
    // What the file is, not what the track is called.
    expect(guessTagsFromFileName('Hi Res Harry - Ninety Six [24-96].flac')).toEqual({ title: 'Ninety Six', artists: ['Hi Res Harry'] })
    expect(guessTagsFromFileName('Artist - Title [Label Name].flac')).toEqual({ title: 'Title [Label Name]', artists: ['Artist'] })
  })
})

describe('track matching', () => {
  it('normalises case, accents and punctuation', () => {
    expect(normaliseText('  Beyoncé – Déjà Vu!! ')).toBe('beyonce deja vu')
    expect(normaliseText('Above & Beyond')).toBe(normaliseText('above and beyond'))
    expect(normaliseIsrc('gb-bpw-99-00001')).toBe('GBBPW9900001')
    expect(normaliseIsrc('  ')).toBeUndefined()
  })

  it('needs the same title and a shared artist', () => {
    expect(sameArtistAndTitle({ title: 'One', artists: ['A', 'B'] }, { title: 'ONE', artists: ['b'] })).toBe(true)
    expect(sameArtistAndTitle({ title: 'One', artists: ['A'] }, { title: 'One', artists: ['C'] })).toBe(false)
    expect(sameArtistAndTitle({ title: 'One', artists: [] }, { title: 'One', artists: [] })).toBe(false)
    expect(sameArtistAndTitle({ title: '', artists: ['A'] }, { title: '', artists: ['A'] })).toBe(false)
    expect(sameArtistAndTitle({ title: 'One', artists: ['A'] }, { title: 'One (Remix)', artists: ['A'] })).toBe(false)
  })
})

describe('waveform codec', () => {
  it('round-trips, including an empty waveform', () => {
    const waveform = {
      pointsPerSecond: 100,
      durationSec: 0.04,
      low: Uint8Array.of(0, 1, 2, 255),
      mid: Uint8Array.of(9, 8, 7, 6),
      high: Uint8Array.of(100, 0, 100, 0),
    }
    expect(decodeWaveform(encodeWaveform(waveform))).toEqual(waveform)
    const empty = { pointsPerSecond: 100, durationSec: 0, low: new Uint8Array(0), mid: new Uint8Array(0), high: new Uint8Array(0) }
    expect(decodeWaveform(encodeWaveform(empty))).toEqual(empty)
  })

  it('decodes from a view into a larger buffer and returns independent copies', () => {
    const encoded = encodeWaveform({
      pointsPerSecond: 10,
      durationSec: 0.2,
      low: Uint8Array.of(1, 2),
      mid: Uint8Array.of(3, 4),
      high: Uint8Array.of(5, 6),
    })
    const padded = new Uint8Array(encoded.length + 10)
    padded.set(encoded, 5)
    const view = padded.subarray(5, 5 + encoded.length)
    const decoded = decodeWaveform(view)
    padded.fill(0)
    expect([...decoded.low, ...decoded.mid, ...decoded.high]).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('rejects mismatched bands and damaged files', () => {
    expect(() =>
      encodeWaveform({ pointsPerSecond: 1, durationSec: 1, low: new Uint8Array(2), mid: new Uint8Array(1), high: new Uint8Array(2) }),
    ).toThrow(/same length/)
    const good = encodeWaveform({
      pointsPerSecond: 1,
      durationSec: 1,
      low: new Uint8Array(4),
      mid: new Uint8Array(4),
      high: new Uint8Array(4),
    })
    expect(() => decodeWaveform(good.subarray(0, good.length - 1))).toThrow(/corrupt/)
    expect(() => decodeWaveform(good.subarray(0, 6))).toThrow(/Not a waveform/)
    const wrongMagic = good.slice()
    wrongMagic[0] = 0
    expect(() => decodeWaveform(wrongMagic)).toThrow(/Not a waveform/)
  })
})
