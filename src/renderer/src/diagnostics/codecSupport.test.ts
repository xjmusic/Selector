import { describe, expect, it } from 'vitest'
import { CODEC_FIXTURES, TONE_HZ, TONE_SECONDS } from './codecFixtures'
import { WEBCODECS_AUDIO_CODECS, bytesFromBase64, toneFacts, toneProblems } from './codecSupport'
import { decodeAiff, decodeWav, sniffAudioFormat } from '@dsp/decode'

const sine = (hz: number, seconds: number, rate: number, amplitude = 0.125): Float32Array => {
  const out = new Float32Array(Math.round(seconds * rate))
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return out
}

describe('toneFacts / toneProblems', () => {
  it('measures a clean tone and finds nothing wrong with it', () => {
    const facts = toneFacts(sine(440, 0.25, 48000), 48000)
    expect(facts.durationSec).toBeCloseTo(0.25, 6)
    expect(facts.rms).toBeCloseTo(0.125 / Math.SQRT2, 3)
    expect(facts.frequencyHz).toBeCloseTo(440, 0)
    expect(toneProblems(facts, { hz: 440, seconds: 0.25 })).toEqual([])
  })

  it('catches a decode at the wrong rate (pitch), a truncated decode (length) and silence (level)', () => {
    // Samples made at 44.1 kHz read as 48 kHz: 9% sharp.
    expect(toneProblems(toneFacts(sine(440, 0.25, 44100), 48000), { hz: 440, seconds: 0.25 }).join()).toMatch(/pitch/)
    expect(toneProblems(toneFacts(sine(440, 0.1, 48000), 48000), { hz: 440, seconds: 0.25 }).join()).toMatch(/long/)
    const silence = toneProblems(toneFacts(new Float32Array(12000), 48000), { hz: 440, seconds: 0.25 })
    expect(silence.join()).toMatch(/level/)
    expect(silence.join()).toMatch(/pitch/)
  })

  it('allows the priming and padding of lossy codecs (up to 60 ms) and a 3 dB level change', () => {
    const padded = new Float32Array(Math.round(0.3 * 48000))
    padded.set(sine(440, 0.25, 48000, 0.09), 1105)
    expect(toneProblems(toneFacts(padded, 48000), { hz: 440, seconds: 0.25 })).toEqual([])
  })

  it('copes with an empty channel', () => {
    expect(toneFacts(new Float32Array(0), 48000)).toEqual({ durationSec: 0, rms: 0, frequencyHz: 0 })
  })
})

describe('the codec fixtures', () => {
  it('cover every format of the reference crate, each sniffed as what it is', () => {
    expect(CODEC_FIXTURES.map((fixture) => fixture.format).sort()).toEqual(['aiff', 'flac', 'm4a', 'mp3', 'ogg-opus', 'ogg-vorbis', 'wav'])
    const sniffed = Object.fromEntries(CODEC_FIXTURES.map((fixture) => [fixture.format, sniffAudioFormat(bytesFromBase64(fixture.base64))]))
    expect(sniffed).toEqual({ wav: 'wav', aiff: 'aiff', mp3: 'mp3', m4a: 'm4a', flac: 'flac', 'ogg-vorbis': 'ogg', 'ogg-opus': 'ogg' })
  })

  it('hold the tone the smoke check expects (the PCM ones, decoded here by the app\'s own decoders)', () => {
    for (const format of ['wav', 'aiff'] as const) {
      const fixture = CODEC_FIXTURES.find((candidate) => candidate.format === format)!
      const decoded = format === 'wav' ? decodeWav(bytesFromBase64(fixture.base64)) : decodeAiff(bytesFromBase64(fixture.base64))
      expect(toneProblems(toneFacts(decoded.channels[0], decoded.sampleRate), { hz: TONE_HZ, seconds: TONE_SECONDS })).toEqual([])
    }
  })

  it('ask WebCodecs for the five codec strings of the issue', () => {
    expect(WEBCODECS_AUDIO_CODECS.map((entry) => entry.codec)).toEqual(['mp3', 'mp4a.40.2', 'flac', 'vorbis', 'opus'])
  })
})
