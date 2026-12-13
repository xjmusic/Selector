import { describe, expect, it } from 'vitest'
import { detectTransients, timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import { toMono } from '@dsp/util'
import type { SelectorRecord } from '@shared/types'
import { LEAD_IN_BEATS, bufferFrameOfBeat, cutForStretch, finishPreparedDeck, prepareDeckBuffer, prepareKey, stretchSpan } from './prepare'

const record = (grid: { bpm: number; firstBeatSec: number }): SelectorRecord => ({
  id: 'r1',
  title: 'Test',
  artists: [],
  sources: [],
  prep: { grid, markers: [], confirmed: true },
  analysisKey: 'v1:x',
  createdAt: '',
  updatedAt: '',
})

describe('stretchSpan', () => {
  it('starts a quarter beat early and maps beats linearly at the target tempo', () => {
    const span = stretchSpan({ bpm: 120, firstBeatSec: 0.5 }, 16, 126, 48000)
    expect(span.ratio).toBeCloseTo(120 / 126, 12)
    expect(span.startFrame).toBe(Math.floor((0.5 + (16 - LEAD_IN_BEATS) * 0.5) * 48000))
    expect(span.beatFrames).toBeCloseTo((60 / 126) * 48000, 9)
    const beat16 = bufferFrameOfBeat(span, 16)
    expect(beat16).toBeCloseTo(LEAD_IN_BEATS * span.beatFrames, 0)
    expect(bufferFrameOfBeat(span, 17) - beat16).toBeCloseTo(span.beatFrames, 9)
  })

  it('never reaches before the start of the file', () => {
    const span = stretchSpan({ bpm: 120, firstBeatSec: 0.01 }, 0, 120, 44100)
    expect(span.startFrame).toBe(0)
    expect(bufferFrameOfBeat(span, 0)).toBeCloseTo(441, 9)
  })
})

describe('prepareDeckBuffer', () => {
  it('puts every kick of the stretched record on its beat at the target tempo', async () => {
    const track = synthesizeDemoTrack({
      bpm: 122,
      bars: 0,
      keyTonic: 9,
      mode: 'minor',
      seed: 3,
      firstBeatSec: 0.137,
      structure: [
        { kind: 'intro', bars: 2 },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 4 },
        { kind: 'outro', bars: 2 },
      ],
    })
    const source = track.channels.map((channel) => channel.slice())
    const prepared = await prepareDeckBuffer({
      record: record(track.grid),
      play: { startRecordBeat: 8 },
      targetBpm: 126,
      audio: track,
      stretch: async (channels, sampleRate, ratio) => timeStretch(channels, sampleRate, ratio),
    })
    // The caller's audio is untouched: only copies go to the stretcher.
    expect(track.channels[0]).toEqual(source[0])
    expect(prepared.sampleRate).toBe(track.sampleRate)
    expect(prepared.channels).toHaveLength(2)
    expect(prepared.beatFrames).toBeCloseTo((60 / 126) * track.sampleRate, 9)

    const mono = toMono(prepared.channels)
    const onsets = Array.from(detectTransients(mono, prepared.sampleRate, Math.round(prepared.beatFrames * 0.4)))
    const toleranceFrames = 0.001 * prepared.sampleRate
    // Beats 16..31 are the drop, 32..39 the outro: a kick on every one of them.
    for (let beat = 16; beat < 40; beat++) {
      const expected = bufferFrameOfBeat(prepared, beat)
      const nearest = onsets.reduce((best, onset) => (Math.abs(onset - expected) < Math.abs(best - expected) ? onset : best), -1e9)
      expect(Math.abs(nearest - expected)).toBeLessThan(toleranceFrames)
    }
  })

  it('refuses a record without a grid or a start past the end', async () => {
    const audio = { channels: [new Float32Array(1000)], sampleRate: 48000 }
    const stretch = async (channels: Float32Array[]): Promise<Float32Array[]> => channels
    const noGrid = { ...record({ bpm: 120, firstBeatSec: 0 }), prep: { markers: [], confirmed: false } }
    await expect(prepareDeckBuffer({ record: noGrid, play: { startRecordBeat: 0 }, targetBpm: 126, audio, stretch })).rejects.toThrow(/no beat grid/)
    await expect(
      prepareDeckBuffer({ record: record({ bpm: 120, firstBeatSec: 0 }), play: { startRecordBeat: 64 }, targetBpm: 126, audio, stretch }),
    ).rejects.toThrow(/past the end/)
  })

  it('keys the cache on record, analysis, audio file, tempo and span', () => {
    const base = record({ bpm: 120, firstBeatSec: 0 })
    const key = prepareKey(base, 16, 126)
    expect(prepareKey(base, 16, 126)).toBe(key)
    expect(prepareKey(base, 32, 126)).not.toBe(key)
    expect(prepareKey(base, 16, 127)).not.toBe(key)
    expect(prepareKey({ ...base, analysisKey: 'v1:y' }, 16, 126)).not.toBe(key)
  })
})

describe('cutForStretch', () => {
  const grid = { bpm: 120, firstBeatSec: 0 }
  const ramp = (frames: number): Float32Array => Float32Array.from({ length: frames }, (_, i) => i)
  const play = { startRecordBeat: 8 }

  it('copies the span out by default, leaving the decoded audio alone', () => {
    const audio = { channels: [ramp(48000 * 6), ramp(48000 * 6)], sampleRate: 48000 }
    const cut = cutForStretch(record(grid), play, 120, audio)
    expect(cut.skipFrames).toBe(0)
    expect(cut.channels[0]).not.toBe(audio.channels[0])
    expect(cut.channels[0].buffer).not.toBe(audio.channels[0].buffer)
    expect(cut.channels[0].length).toBe(audio.channels[0].length - cut.span.startFrame)
    expect(cut.channels[0][0]).toBe(cut.span.startFrame)
    expect(audio.channels[0].length).toBe(48000 * 6)
  })

  it('hands on audio it may take as it is, with the frames to skip, and both ways stretch the same audio', () => {
    const audio = { channels: [ramp(48000 * 6), ramp(48000 * 6), ramp(48000 * 6)], sampleRate: 48000 }
    const copied = cutForStretch(record(grid), play, 126, audio)
    const taken = cutForStretch(record(grid), play, 126, audio, { take: true })
    expect(taken.channels).toHaveLength(2)
    expect(taken.channels[0]).toBe(audio.channels[0])
    expect(taken.skipFrames).toBe(taken.span.startFrame)
    expect(taken.skipFrames).toBeGreaterThan(0)
    expect(taken.span).toEqual(copied.span)
    // What the worker does with `skipFrames`: a view from there on is the copy, sample for sample.
    expect(taken.channels[0].subarray(taken.skipFrames)).toEqual(copied.channels[0])
    const viaCopy = finishPreparedDeck(record(grid), play, 126, copied, timeStretch(copied.channels, 48000, copied.span.ratio))
    const viaView = finishPreparedDeck(record(grid), play, 126, taken, timeStretch(taken.channels.map((c) => c.subarray(taken.skipFrames)), 48000, taken.span.ratio))
    expect(viaView.channels[0]).toEqual(viaCopy.channels[0])
    expect(viaView.beatZeroFrame).toBe(viaCopy.beatZeroFrame)
    expect(viaView.bytes).toBe(viaCopy.bytes)
  })
})
