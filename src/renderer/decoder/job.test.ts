import { describe, expect, it } from 'vitest'
import { decodeWav, encodeWav } from '@dsp/decode'
import { decodePcmWindow, memoryRangeReader } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import { takeSpan } from '@dsp/span'
import { timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import { compareSnr } from '@dsp/audioCompare'
import { deckSourceBytes, renderDeckSource } from '@dsp/deckSource'
import { INT16_BLOCK_SHIFT } from '@dsp/pcm16'
import type { DecoderJob, DecoderStage } from '@shared/decoder'
import type { PrimeStructure, SelectorRecord } from '@shared/types'
import { decodeAudioBytes, decodePcmInline } from '../src/audio/decode'
import { atDeckRate, cutForStretch, decodeWindowFor, playSpanSeconds, prepareKey, windowForConversion } from '../src/engine/prepare'
import type { DecodeWindow, LoadedAudio, SecondsWindow } from '../src/audio/decode'
import { runDecoderJob } from './job'

const track = synthesizeDemoTrack({ bpm: 124, bars: 24, keyTonic: 2, mode: 'minor', seed: 5 })
const wav = encodeWav(track.channels, track.sampleRate, 24)
const prime: PrimeStructure = { preprimeBreakBeat: 16, primeDropBeat: 32, postprimeBreakBeat: 64, mixInBeats: 16, primeBeats: 32, mixOutBeats: 32, postprimeBreakBeats: 16 }
const record: SelectorRecord = {
  id: 'r1',
  title: 'Low Tide',
  artists: [],
  sources: [],
  prep: { grid: track.grid, markers: [], confirmed: true },
  analysisKey: 'v1:x',
  createdAt: '',
  updatedAt: '',
}
const play = { startRecordBeat: 16, prime }
const load = (): ReturnType<typeof decodeAudioBytes> => decodeAudioBytes(wav.slice(0), 'audio of "Low Tide"', decodePcmInline)
const base = { recordId: 'r1', title: 'Low Tide', contextRate: 48000 } as const

describe('runDecoderJob (what the decode helper does with a job)', () => {
  it('decodes a whole record exactly as the app window does, and transfers its buffers', async () => {
    const { message, transfer } = await runDecoderJob({ kind: 'decode', priority: 'audition', ...base }, { load })
    const expected = decodeWav(wav.slice(0))
    expect(message.type).toBe('decoded')
    if (message.type !== 'decoded') return
    expect(message.sampleRate).toBe(expected.sampleRate)
    expect(message.durationSec).toBeCloseTo(expected.channels[0].length / expected.sampleRate, 9)
    expect(message.channels.map((channel) => Array.from(channel))).toEqual(expected.channels.map((channel) => Array.from(channel)))
    expect(transfer).toHaveLength(2)
    expect(transfer).toContain(message.channels[0].buffer)
  })

  it("prepares a deck that is the app window's own, sample for sample: same cut, same span, same stretch", async () => {
    const stages: DecoderStage[] = []
    // The Float32 source: rendered through its plan it must be the app window's stretched deck to the bit.
    const job: DecoderJob = { kind: 'prepare', priority: 'deck', ...base, record, play, targetBpm: 126, format: 'float32' }
    const { message, transfer } = await runDecoderJob(job, { load, progress: (stage) => stages.push(stage) })
    // The path MixEngine takes without a helper: decode, convert to the deck's rate (0.1.3), cutForStretch (taking the
    // decoded record), the deck worker's takeSpan and timeStretch.
    const cut = cutForStretch(record, play, 126, atDeckRate(await load(), 48000), { take: true })
    const expected = timeStretch(takeSpan(cut.channels, cut.skipFrames, cut.frames), cut.sampleRate, cut.span.ratio)
    expect(message.type).toBe('prepared')
    if (message.type !== 'prepared') return
    expect(message.span).toEqual({ startFrame: cut.span.startFrame, endFrame: cut.span.endFrame, ratio: cut.span.ratio, beatFrames: cut.span.beatFrames, beatZeroFrame: cut.span.beatZeroFrame })
    expect(message.sampleRate).toBe(cut.sampleRate)
    expect(message.decodedFrames).toBe(decodeWav(wav.slice(0)).channels[0].length)
    expect(message.source.pcm).toHaveLength(2)
    expect(message.source.format).toBe('float32')
    const rendered = renderDeckSource(message.source)
    for (let c = 0; c < 2; c++) {
      expect(rendered[c].length).toBe(expected[c].length)
      // Bit for bit: the bytes, not the values (which would let -0 equal 0 and miss a NaN).
      expect(new Uint8Array(rendered[c].buffer, rendered[c].byteOffset, rendered[c].byteLength)).toEqual(
        new Uint8Array(expected[c].buffer, expected[c].byteOffset, expected[c].byteLength),
      )
    }
    // Both channels and the plan's positions.
    expect(transfer).toHaveLength(3)
    expect(transfer).toContain(message.source.plan.positions.buffer)
    expect(stages[0]).toBe('decoding')
    expect(stages.at(-1)).toBe('stretching')
    // The window end of step 3 is kept: the play's key is the same as for a deck prepared in the app window.
    expect(prepareKey(record, play, 126)).toContain('|16|')
  })

  it('prepares an Int16 source by default: the same plan, the window quantised, about half the bytes', async () => {
    const float = await runDecoderJob({ kind: 'prepare', priority: 'deck', ...base, record, play, targetBpm: 126, format: 'float32' }, { load })
    const { message, transfer } = await runDecoderJob({ kind: 'prepare', priority: 'deck', ...base, record, play, targetBpm: 126 }, { load })
    if (message.type !== 'prepared' || float.message.type !== 'prepared') throw new Error('not prepared')
    expect(message.source.format).toBe('int16')
    expect(Array.from(message.source.plan.positions)).toEqual(Array.from(float.message.source.plan.positions))
    expect(deckSourceBytes(message.source)).toBeLessThan(0.55 * deckSourceBytes(float.message.source))
    // Two channels, their shared scales and the plan.
    expect(transfer).toHaveLength(4)
    const snr = compareSnr(renderDeckSource(float.message.source), renderDeckSource(message.source), message.sampleRate)
    expect(snr.overall).toBeGreaterThanOrEqual(88)
  })

  it('decodes as Int16 for the audition when asked: half the bytes, the peak measured before rounding', async () => {
    const { message, transfer } = await runDecoderJob({ kind: 'decode', priority: 'audition', ...base, as: 'int16' }, { load })
    const expected = await load()
    if (message.type !== 'decodedInt16') throw new Error('not Int16')
    expect(message.audio.pcm).toHaveLength(2)
    expect(message.audio.pcm[0].length).toBe(expected.channels[0].length)
    let peak = 0
    for (const channel of expected.channels) for (const v of channel) peak = Math.max(peak, Math.abs(v))
    expect(message.peak).toBe(peak)
    expect(transfer).toHaveLength(3)
    const back = message.audio.pcm.map((pcm) => Float32Array.from(pcm, (v, i) => v * message.audio.scales[i >> INT16_BLOCK_SHIFT]))
    expect(compareSnr(expected.channels, back, message.sampleRate).overall).toBeGreaterThanOrEqual(88)
  })

  it("passes the decoder's and the cut's errors on, in their own words", async () => {
    const broken = async (): Promise<never> => {
      throw new Error('Could not decode the audio of "Low Tide" (mp3): the decoder rejected the file.')
    }
    await expect(runDecoderJob({ kind: 'decode', priority: 'analysis', ...base }, { load: broken })).rejects.toThrow('Could not decode the audio of "Low Tide" (mp3)')
    const late = { startRecordBeat: 10_000, prime }
    await expect(runDecoderJob({ kind: 'prepare', priority: 'deck', ...base, record, play: late, targetBpm: 126 }, { load })).rejects.toThrow(
      '"Low Tide" starts at beat 10000, which is past the end of its audio.',
    )
    const noGrid = { ...record, prep: { markers: [], confirmed: true } }
    await expect(runDecoderJob({ kind: 'prepare', priority: 'deck', ...base, record: noGrid, play, targetBpm: 126 }, { load })).rejects.toThrow('has no beat grid')
  })

  describe('a WAV or AIFF deck decodes only its window (step 4), the same deck to the bit', () => {
    const wavRecord: SelectorRecord = {
      ...record,
      audio: { fileName: 'a.wav', format: 'wav', sizeBytes: wav.byteLength, importedAt: 't', origin: 'manual' },
    }
    const job: DecoderJob = { kind: 'prepare', priority: 'deck', ...base, record: wavRecord, play, targetBpm: 126 }
    // What `loadRecordWindow` does over `selector-media://`, over the file's bytes in memory.
    const windows: SecondsWindow[] = []
    const loadWindow = async (_job: unknown, window: SecondsWindow): Promise<LoadedAudio> => {
      windows.push(window)
      const decoded = await decodePcmWindow(memoryRangeReader(wav.slice(0)), (layout) => frameSpan(window.fromSec, window.toSec, layout.sampleRate, layout.frames), { maxChannels: 2 })
      return { channels: decoded.channels, sampleRate: decoded.sampleRate, durationSec: decoded.totalFrames / decoded.sampleRate, owned: true, startFrame: decoded.startFrame, totalFrames: decoded.totalFrames }
    }
    const bytesOf = (channel: ArrayBufferView): Uint8Array => new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength)

    it('reads the play\'s window, not the file, and prepares the deck the whole decode would', async () => {
      let wholeLoads = 0
      const counted = (): ReturnType<typeof load> => {
        wholeLoads++
        return load()
      }
      const windowed = await runDecoderJob(job, { load: counted, loadWindow })
      const whole = await runDecoderJob(job, { load, loadWindow: null })
      expect(wholeLoads).toBe(0)
      // The span and the converter's margin on both sides (`windowForConversion`).
      expect(windows).toEqual([windowForConversion(playSpanSeconds(wavRecord, play) as SecondsWindow)])
      if (windowed.message.type !== 'prepared' || whole.message.type !== 'prepared') throw new Error('not prepared')
      expect(windowed.message.span).toEqual(whole.message.span)
      expect(windowed.message.sampleRate).toBe(whole.message.sampleRate)
      // Only the window was decoded.
      expect(windowed.message.decodedFrames).toBeLessThan(whole.message.decodedFrames)
      const a = windowed.message.source
      const b = whole.message.source
      if (a.format !== 'int16' || b.format !== 'int16') throw new Error('not Int16')
      expect(Array.from(a.plan.positions)).toEqual(Array.from(b.plan.positions))
      expect(Array.from(a.scales)).toEqual(Array.from(b.scales))
      for (let c = 0; c < 2; c++) expect(bytesOf(a.pcm[c])).toEqual(bytesOf(b.pcm[c]))
    })

    it('falls back to the whole decode, and says so, when the window cannot be read', async () => {
      const warnings: string[] = []
      const refused = async (): Promise<never> => {
        throw new Error('compressed WAV')
      }
      const { message } = await runDecoderJob(job, { load, loadWindow: refused, warn: (text) => warnings.push(text) })
      expect(message.type).toBe('prepared')
      expect(warnings).toEqual(['[decoder] "Low Tide" reads the whole file: compressed WAV'])
    })

    it('never windows a compressed format, nor a whole-record decode', async () => {
      const calls: string[] = []
      const spy = async (): Promise<never> => {
        calls.push('window')
        throw new Error('unexpected')
      }
      const mp3 = { ...wavRecord, audio: { ...wavRecord.audio!, format: 'mp3' as const } }
      await runDecoderJob({ ...job, record: mp3 }, { load, loadWindow: spy, warn: () => undefined })
      await runDecoderJob({ kind: 'decode', priority: 'audition', ...base }, { load, loadWindow: spy })
      expect(calls).toEqual([])
    })
  })

  describe('an MP3 deck is streamed for its window alone (#16, step 5)', () => {
    const mp3Record: SelectorRecord = { ...record, audio: { fileName: 'a.mp3', format: 'mp3', sizeBytes: 1, importedAt: 't', origin: 'manual' } }
    const job: DecoderJob = { kind: 'prepare', priority: 'deck', ...base, record: mp3Record, play, targetBpm: 126 }

    it("asks the loader for the play's window and says which decoder read the file", async () => {
      const asked: (DecodeWindow | undefined)[] = []
      const streamed = async (_job: DecoderJob, window?: DecodeWindow): Promise<LoadedAudio> => {
        asked.push(window)
        return { ...(await load()), decoder: 'stream' }
      }
      const { message } = await runDecoderJob(job, { load: streamed })
      expect(asked).toEqual([decodeWindowFor(mp3Record, play)])
      expect(message.type === 'prepared' && message.decoder).toBe('stream')
      expect(message.type === 'prepared' && message.fallback).toBeUndefined()
      // A whole-record decode of an MP3 (audition, analysis) has no window.
      await runDecoderJob({ kind: 'decode', priority: 'audition', ...base }, { load: streamed })
      expect(asked[1]).toBeUndefined()
    })

    it("honours a decode job's window (the app window's fallback preparation) and says where it starts", async () => {
      const asked: (DecodeWindow | undefined)[] = []
      const windowed = async (_job: DecoderJob, window?: DecodeWindow): Promise<LoadedAudio> => {
        asked.push(window)
        const whole = await load()
        return { ...whole, channels: whole.channels.map((c) => c.slice(1000, 5000)), startFrame: 1000, totalFrames: whole.channels[0].length, decoder: 'stream' }
      }
      const { message } = await runDecoderJob({ kind: 'decode', priority: 'deck', ...base, window: { fromSec: 1, toSec: 2 } }, { load: windowed })
      expect(asked).toEqual([{ fromSec: 1, toSec: 2 }])
      expect(message.type === 'decoded' && [message.startFrame, message.channels[0].length]).toEqual([1000, 4000])
      // The audition's Int16 copy is always the whole record.
      await runDecoderJob({ kind: 'decode', priority: 'audition', ...base, as: 'int16', window: { fromSec: 1 } }, { load: windowed })
      expect(asked[1]).toBeUndefined()
    })

    it('passes on why a refused file went to Chromium\'s decoder', async () => {
      const refused = async (): Promise<LoadedAudio> => ({ ...(await load()), decoder: 'platform', fallback: 'free-format stream' })
      const { message } = await runDecoderJob(job, { load: refused })
      expect(message.type === 'prepared' && [message.decoder, message.fallback]).toEqual(['platform', 'free-format stream'])
      const decoded = await runDecoderJob({ kind: 'decode', priority: 'analysis', ...base }, { load: refused })
      expect(decoded.message.type === 'decoded' && decoded.message.fallback).toBe('free-format stream')
      // Prepare's audition decodes as Int16 (#16 step 6b): the refusal still reaches the app window, which remembers it.
      const int16 = await runDecoderJob({ kind: 'decode', priority: 'audition', ...base, as: 'int16' }, { load: refused })
      expect(int16.message.type === 'decodedInt16' && [int16.message.decoder, int16.message.fallback]).toEqual(['platform', 'free-format stream'])
    })
  })
})
