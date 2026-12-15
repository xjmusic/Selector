import { describe, expect, it } from 'vitest'
import { decodeWav, encodeWav } from '@dsp/decode'
import { takeSpan } from '@dsp/span'
import { timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import type { DecoderJob, DecoderStage } from '@shared/decoder'
import type { PrimeStructure, SelectorRecord } from '@shared/types'
import { decodeAudioBytes, decodePcmInline } from '../src/audio/decode'
import { cutForStretch, prepareKey } from '../src/engine/prepare'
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
    const job: DecoderJob = { kind: 'prepare', priority: 'deck', ...base, record, play, targetBpm: 126 }
    const { message, transfer } = await runDecoderJob(job, { load, progress: (stage) => stages.push(stage) })
    // The path MixEngine took before step 4b: decode, cutForStretch (taking the decoded record), the deck worker's
    // takeSpan and timeStretch.
    const cut = cutForStretch(record, play, 126, await load(), { take: true })
    const expected = timeStretch(takeSpan(cut.channels, cut.skipFrames, cut.frames), cut.sampleRate, cut.span.ratio)
    expect(message.type).toBe('prepared')
    if (message.type !== 'prepared') return
    expect(message.span).toEqual({ startFrame: cut.span.startFrame, endFrame: cut.span.endFrame, ratio: cut.span.ratio, beatFrames: cut.span.beatFrames, beatZeroFrame: cut.span.beatZeroFrame })
    expect(message.sampleRate).toBe(cut.sampleRate)
    expect(message.decodedFrames).toBe(decodeWav(wav.slice(0)).channels[0].length)
    expect(message.channels).toHaveLength(2)
    for (let c = 0; c < 2; c++) {
      expect(message.channels[c].length).toBe(expected[c].length)
      // Bit for bit: the bytes, not the values (which would let -0 equal 0 and miss a NaN).
      expect(new Uint8Array(message.channels[c].buffer, message.channels[c].byteOffset, message.channels[c].byteLength)).toEqual(
        new Uint8Array(expected[c].buffer, expected[c].byteOffset, expected[c].byteLength),
      )
    }
    expect(transfer).toHaveLength(2)
    expect(stages[0]).toBe('decoding')
    expect(stages.at(-1)).toBe('stretching')
    // The window end of step 3 is kept: the play's key is the same as for a deck prepared in the app window.
    expect(prepareKey(record, play, 126)).toContain('|16|')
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
})
