import { describe, expect, it } from 'vitest'
import { detectTransients, timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import { buildDeckSource, renderDeckSource, stretchedDeckSource, type DeckSource } from '@dsp/deckSource'
import { toMono } from '@dsp/util'
import { takeSpan } from '@dsp/span'
import { mixOutEndRecordBeat, playableEndRecordBeat } from '@core/timeline'
import type { PrimeStructure, SelectorRecord } from '@shared/types'
import {
  LATE_RUNWAY_BEATS,
  LEAD_IN_BEATS,
  LEAD_OUT_BEATS,
  bufferFrameOfBeat,
  cutForStretch,
  decodeWindowFor,
  finishPreparedDeck,
  prepareDeckBuffer,
  playSpanSeconds,
  prepareKey,
  stretchSpan,
  windowEndRecordBeat,
} from './prepare'
import { decodeAiff, decodeWav, encodeWav } from '@dsp/decode'
import { decodePcmWindow, memoryRangeReader } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import { buildPcmFile } from '@dsp/testing/pcmFiles'
import { expectSameChannels } from '@dsp/testing/sameChannels'

/**
 * A prime structure with the Preprime Break at 32, the Prime Drop at 64 and the Postprime Break at 128, and
 * `audioBeats` of audio. With `nextDropBeats` a Drop is labelled that many beats after the Postprime Break.
 */
const primeOf = (audioBeats: number, nextDropBeats?: number): PrimeStructure => ({
  preprimeBreakBeat: 32,
  primeDropBeat: 64,
  postprimeBreakBeat: 128,
  mixInBeats: 32,
  primeBeats: 64,
  mixOutBeats: audioBeats - 128,
  ...(nextDropBeats !== undefined ? { postprimeBreakBeats: nextDropBeats } : {}),
})
/** Long enough that nothing is cut: the span runs to the end of the audio, as it always did. */
const WHOLE = primeOf(100_000)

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
      play: { startRecordBeat: 8, prime: WHOLE },
      targetBpm: 126,
      audio: track,
      // The Float32 source: what the deck plays is then exactly `timeStretch` of the span.
      build: async (channels, sampleRate, ratio) => buildDeckSource(channels, sampleRate, ratio, 'float32'),
    })
    // The caller's audio is untouched: only copies go to the stretcher.
    expect(track.channels[0]).toEqual(source[0])
    expect(prepared.sampleRate).toBe(track.sampleRate)
    expect(prepared.source.pcm).toHaveLength(2)
    expect(prepared.beatFrames).toBeCloseTo((60 / 126) * track.sampleRate, 9)

    const mono = toMono(renderDeckSource(prepared.source))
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
    const build = async (channels: Float32Array[]): Promise<DeckSource> => stretchedDeckSource(channels)
    const noGrid = { ...record({ bpm: 120, firstBeatSec: 0 }), prep: { markers: [], confirmed: false } }
    await expect(prepareDeckBuffer({ record: noGrid, play: { startRecordBeat: 0, prime: WHOLE }, targetBpm: 126, audio, build })).rejects.toThrow(/no beat grid/)
    await expect(
      prepareDeckBuffer({ record: record({ bpm: 120, firstBeatSec: 0 }), play: { startRecordBeat: 64, prime: WHOLE }, targetBpm: 126, audio, build }),
    ).rejects.toThrow(/past the end/)
  })

  it('keys the cache on record, analysis, audio file, tempo and span', () => {
    const base = record({ bpm: 120, firstBeatSec: 0 })
    const at = (startRecordBeat: number, prime = WHOLE): { startRecordBeat: number; prime: PrimeStructure } => ({ startRecordBeat, prime })
    const key = prepareKey(base, at(16), 126)
    expect(prepareKey(base, at(16), 126)).toBe(key)
    expect(prepareKey(base, at(32), 126)).not.toBe(key)
    expect(prepareKey(base, at(16), 127)).not.toBe(key)
    expect(prepareKey({ ...base, analysisKey: 'v1:y' }, at(16), 126)).not.toBe(key)
    // The window end is part of the span: a deck cut short is not the deck that runs to the end.
    const windowed = prepareKey(base, at(16, primeOf(600, 32)), 126)
    expect(windowed).not.toBe(key)
    expect(prepareKey(base, at(16, primeOf(600, 64)), 126)).not.toBe(windowed)
    // A structure that cuts nothing keys like the whole record, whatever its length.
    expect(prepareKey(base, at(16, primeOf(200, 32)), 126)).toBe(key)
  })

  it('keeps the key when the plan moves the end of the play (it depends on the prime structure alone)', () => {
    const base = record({ bpm: 120, firstBeatSec: 0 })
    const play = { startRecordBeat: 32, prime: primeOf(600, 32), endRecordBeat: 170 }
    const key = prepareKey(base, play, 126)
    // What setPlayEnd changes: the transition was re-timed, edited, or withheld (the record plays on into its runway).
    for (const endRecordBeat of [140, 160, 288, 600]) {
      const moved: typeof play = { ...play, endRecordBeat }
      expect(prepareKey(base, moved, 126)).toBe(key)
    }
  })
})

describe('cutForStretch', () => {
  const grid = { bpm: 120, firstBeatSec: 0 }
  const ramp = (frames: number): Float32Array => Float32Array.from({ length: frames }, (_, i) => i)
  const play = { startRecordBeat: 8, prime: WHOLE }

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
    const viaCopy = finishPreparedDeck(record(grid), play, 126, copied, buildDeckSource(copied.channels, 48000, copied.span.ratio))
    const viaView = finishPreparedDeck(record(grid), play, 126, taken, buildDeckSource(taken.channels.map((c) => c.subarray(taken.skipFrames)), 48000, taken.span.ratio))
    expect(renderDeckSource(viaView.source)[0]).toEqual(renderDeckSource(viaCopy.source)[0])
    expect(viaView.beatZeroFrame).toBe(viaCopy.beatZeroFrame)
    expect(viaView.bytes).toBe(viaCopy.bytes)
  })
})

describe('a decoded window (#16, step 5: the streaming decoder decodes only what can play)', () => {
  const grid = { bpm: 120, firstBeatSec: 0.25 }
  const rate = 8000
  const ramp = (from: number, frames: number): Float32Array => Float32Array.from({ length: frames }, (_, i) => from + i)
  /** The whole record: `beats` beats of the grid and a little more, as a ramp of record frame numbers. */
  const recordFrames = (beats: number): number => Math.ceil((grid.firstBeatSec + (beats * 60) / grid.bpm) * rate) + 100

  for (const prime of [WHOLE, primeOf(600, 32)]) {
    it(`cuts the same span, sample for sample, from the window as from the whole record (${prime === WHOLE ? 'to the end' : 'window end'})`, () => {
      const play = { startRecordBeat: 32, prime }
      const total = prime === WHOLE ? recordFrames(400) : recordFrames(600)
      const whole = { channels: [ramp(0, total), ramp(0, total)], sampleRate: rate }
      const window = decodeWindowFor(record(grid), play)
      expect(window).not.toBeNull()
      // What the worker decodes for that window: floor and ceil at the file's rate, as dsp.worker.ts does.
      const from = Math.floor((window?.fromSec ?? 0) * rate)
      const to = window?.toSec === undefined ? total : Math.min(total, Math.ceil(window.toSec * rate))
      const part = { channels: [ramp(from, to - from), ramp(from, to - from)], sampleRate: rate, startFrame: from }
      const a = cutForStretch(record(grid), play, 126, whole)
      const b = cutForStretch(record(grid), play, 126, part)
      expect(b.span).toEqual(a.span)
      expect(b.channels[0]).toEqual(a.channels[0])
      const taken = cutForStretch(record(grid), play, 126, part, { take: true })
      expect(taken.channels[0].subarray(taken.skipFrames, taken.skipFrames + taken.frames)).toEqual(a.channels[0])
      // Little more than the span is decoded.
      expect(to - from - a.channels[0].length).toBeLessThanOrEqual(Math.ceil(0.1 * rate) + 2)
    })
  }

  it('refuses a window that starts after the span', () => {
    const play = { startRecordBeat: 32, prime: WHOLE }
    const late = { channels: [ramp(130_000, 1000)], sampleRate: rate, startFrame: 130_000 }
    expect(() => cutForStretch(record(grid), play, 126, late)).toThrow(/does not hold its span/)
  })

  it('has no window without a grid', () => {
    expect(decodeWindowFor({ prep: { ...record(grid).prep, grid: undefined } }, { startRecordBeat: 0, prime: WHOLE })).toBeNull()
  })
})

describe('the window end (#16, step 3)', () => {
  const grid = { bpm: 120, firstBeatSec: 0.25 }
  const rate = 8000
  const ramp = (frames: number): Float32Array => Float32Array.from({ length: frames }, (_, i) => i)
  /** Audio for `beats` beats of the grid, plus a little. */
  const audioOf = (beats: number, channels = 2): { channels: Float32Array[]; sampleRate: number } => {
    const frames = Math.ceil((grid.firstBeatSec + (beats * 60) / grid.bpm) * rate) + 100
    return { channels: Array.from({ length: channels }, () => ramp(frames)), sampleRate: rate }
  }

  it('ends at the planned mix-out plus the late runway, when the record has a labelled Drop after its Postprime Break', () => {
    const prime = primeOf(600, 32)
    expect(LATE_RUNWAY_BEATS).toBe(128)
    expect(mixOutEndRecordBeat({ prime })).toBe(160)
    expect(windowEndRecordBeat({ prime })).toBe(160 + LATE_RUNWAY_BEATS)
    expect(playableEndRecordBeat({ prime })).toBe(288)
  })

  it('is the end of the audio for a record without a labelled Drop after its Postprime Break, or one whose outro is shorter than the runway', () => {
    expect(windowEndRecordBeat({ prime: primeOf(600) })).toBeUndefined()
    expect(playableEndRecordBeat({ prime: primeOf(600) })).toBe(600)
    // The Drop is labelled, but less than the runway of audio follows it.
    expect(windowEndRecordBeat({ prime: primeOf(288, 32) })).toBeUndefined()
    expect(windowEndRecordBeat({ prime: primeOf(250, 32) })).toBeUndefined()
    expect(playableEndRecordBeat({ prime: primeOf(250, 32) })).toBe(250)
    expect(windowEndRecordBeat({ prime: primeOf(289, 32) })).toBe(288)
    // A labelled runway longer than the audio (a label past the end) is the end of the audio.
    expect(windowEndRecordBeat({ prime: primeOf(300, 400) })).toBeUndefined()
  })

  it('cuts the source a beat after the window end, clamped to the audio, without moving the start or the beat mapping', () => {
    const frames = 10_000_000
    const whole = stretchSpan(grid, 32, 126, rate, undefined, frames)
    const cut = stretchSpan(grid, 32, 126, rate, 288, frames)
    expect(whole.endFrame).toBe(frames)
    expect(cut.endFrame).toBe(Math.ceil((grid.firstBeatSec + ((288 + LEAD_OUT_BEATS) * 60) / grid.bpm) * rate))
    expect({ ...cut, endFrame: 0 }).toEqual({ ...whole, endFrame: 0 })
    // Clamped to the audio, and never before the start.
    expect(stretchSpan(grid, 32, 126, rate, 288, 200_000).endFrame).toBe(200_000)
    expect(stretchSpan(grid, 32, 126, rate, 10, frames).endFrame).toBe(cut.startFrame)
    // Without the audio's length the span is open-ended, as it was.
    expect(stretchSpan(grid, 32, 126, rate).endFrame).toBe(Number.POSITIVE_INFINITY)
  })

  it('copies only the window, and hands on the whole decoded record with the frames to keep when it may take it', () => {
    const prime = primeOf(600, 32)
    const play = { startRecordBeat: 32, prime }
    const audio = audioOf(600, 3)
    const length = audio.channels[0].length
    const copied = cutForStretch(record(grid), play, 126, audio)
    expect(copied.span.endFrame).toBeLessThan(length)
    expect(copied.frames).toBe(copied.span.endFrame - copied.span.startFrame)
    expect(copied.channels.map((channel) => channel.length)).toEqual([copied.frames, copied.frames])
    expect(copied.channels[0][0]).toBe(copied.span.startFrame)
    expect(copied.channels[0][copied.frames - 1]).toBe(copied.span.endFrame - 1)
    // The beat after the window end is the last one held.
    const endSec = grid.firstBeatSec + ((288 + LEAD_OUT_BEATS) * 60) / grid.bpm
    expect(copied.span.endFrame / rate).toBeCloseTo(endSec, 3)

    const taken = cutForStretch(record(grid), play, 126, audio, { take: true })
    expect(taken.channels[0]).toBe(audio.channels[0])
    expect(taken.channels).toHaveLength(2)
    expect(taken.skipFrames).toBe(copied.span.startFrame)
    expect(taken.frames).toBe(copied.frames)
    // What the worker makes of it is the copy, sample for sample.
    const owned = taken.channels.map((channel) => channel.slice())
    expect(takeSpan(owned, taken.skipFrames, taken.frames)).toEqual(copied.channels)
  })

  it('cuts nothing off a record without a labelled Drop after its Postprime Break', () => {
    const audio = audioOf(600)
    const cut = cutForStretch(record(grid), { startRecordBeat: 32, prime: primeOf(600) }, 126, audio)
    expect(cut.span.endFrame).toBe(audio.channels[0].length)
    expect(cut.channels[0].length).toBe(audio.channels[0].length - cut.span.startFrame)
  })

  it('gives the opener, which starts before its Preprime Break, the same window end', () => {
    const prime = primeOf(600, 32)
    const audio = audioOf(600)
    const opener = cutForStretch(record(grid), { startRecordBeat: 16, prime }, 126, audio)
    const later = cutForStretch(record(grid), { startRecordBeat: 32, prime }, 126, audio)
    expect(opener.span.startFrame).toBeLessThan(later.span.startFrame)
    expect(opener.span.endFrame).toBe(later.span.endFrame)
    expect(opener.span.beatZeroFrame).toBeGreaterThan(later.span.beatZeroFrame)
  })

  it('stretches to exactly what the whole record gives, every beat up to the window end, and holds less', async () => {
    // 8 bars in, the Preprime Break at 8, the Prime Drop at 16, the Postprime Break at 32, a Drop at 40, then a long outro.
    const track = synthesizeDemoTrack({
      bpm: 122,
      bars: 0,
      keyTonic: 2,
      mode: 'minor',
      seed: 11,
      firstBeatSec: 0.09,
      structure: [
        { kind: 'intro', bars: 2 },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 4 },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 36 },
        { kind: 'outro', bars: 8 },
      ],
    })
    const beats = 54 * 4
    const prime: PrimeStructure = { preprimeBreakBeat: 8, primeDropBeat: 16, postprimeBreakBeat: 32, mixInBeats: 8, primeBeats: 16, mixOutBeats: beats - 32, postprimeBreakBeats: 8 }
    const windowEnd = windowEndRecordBeat({ prime })
    expect(windowEnd).toBe(40 + LATE_RUNWAY_BEATS)
    const build = async (channels: Float32Array[], sampleRate: number, ratio: number): Promise<DeckSource> => buildDeckSource(channels, sampleRate, ratio, 'float32')
    const rec = record(track.grid)
    const windowed = await prepareDeckBuffer({ record: rec, play: { startRecordBeat: 8, prime }, targetBpm: 126, audio: track, build })
    const whole = await prepareDeckBuffer({ record: rec, play: { startRecordBeat: 8, prime: { ...prime, postprimeBreakBeats: undefined } }, targetBpm: 126, audio: track, build })
    expect(windowed.key).not.toBe(whole.key)
    expect(windowed.beatZeroFrame).toBe(whole.beatZeroFrame)
    expect(windowed.beatFrames).toBe(whole.beatFrames)
    expect(windowed.bytes).toBeLessThan(whole.bytes)
    // The deck holds the window end and the lead-out beat after it, and no more.
    const last = bufferFrameOfBeat(windowed, (windowEnd as number) + LEAD_OUT_BEATS)
    expect(Math.abs(windowed.source.plan.outLength - last)).toBeLessThan(2)
    const windowedAudio = renderDeckSource(windowed.source)
    const wholeAudio = renderDeckSource(whole.source)
    // Every frame up to the window end is the same as the whole record's.
    const heard = Math.ceil(bufferFrameOfBeat(windowed, windowEnd as number))
    let worst = 0
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < heard; i++) worst = Math.max(worst, Math.abs(windowedAudio[c][i] - wholeAudio[c][i]))
    }
    expect(worst).toBeLessThan(1e-6)
  }, 30_000)
})

describe('a window decoded on its own (#16, step 4)', () => {
  const grid = { bpm: 124, firstBeatSec: 0.137 }
  const rate = 44100
  /** 600 beats at 124 BPM: almost five minutes, the Preprime Break at 32, a Drop labelled 32 beats after the Postprime Break. */
  const prime = primeOf(600, 32)
  const fileFrames = Math.ceil((grid.firstBeatSec + (600 * 60) / grid.bpm) * rate) + 500

  /** The stretcher's input both ways: from the whole decoded record, and from the window decoded on its own. */
  async function bothWays(file: Uint8Array, decode: typeof decodeWav, play: { startRecordBeat: number; prime: PrimeStructure }): Promise<{ whole: Float32Array[]; windowed: Float32Array[]; cut: ReturnType<typeof cutForStretch> }> {
    const rec = record(grid)
    const full = decode(file)
    const wholeCut = cutForStretch(rec, play, 126, full, { take: true })
    const whole = takeSpan(wholeCut.channels, wholeCut.skipFrames, wholeCut.frames, () => undefined)
    const seconds = playSpanSeconds(rec, play)
    expect(seconds).not.toBeNull()
    const window = await decodePcmWindow(memoryRangeReader(file, 65536), (layout) => frameSpan(seconds!.fromSec, seconds!.toSec, layout.sampleRate, layout.frames), { maxChannels: 2 })
    const cut = cutForStretch(rec, play, 126, window, { take: true })
    // The window is the span to the frame: nothing to skip, nothing left over, so the worker copies nothing.
    expect(cut.skipFrames).toBe(0)
    expect(cut.frames).toBe(window.channels[0].length)
    expect(cut.span).toEqual(wholeCut.span)
    const released: ArrayBuffer[] = []
    const windowed = takeSpan(cut.channels, cut.skipFrames, cut.frames, (buffers) => released.push(...buffers))
    expect(released).toEqual([])
    expect(windowed[0]).toBe(window.channels[0])
    return { whole, windowed, cut }
  }

  it.each([
    ['WAV 16-bit stereo', () => buildPcmFile({ container: 'wav', bytes: 2, channels: 2, frames: fileFrames, sampleRate: rate, chunksBefore: [11] }), decodeWav],
    ['WAV 24-bit mono', () => buildPcmFile({ container: 'wav', bytes: 3, channels: 1, frames: fileFrames, sampleRate: rate }), decodeWav],
    ['WAV 32-bit float, 4 channels', () => buildPcmFile({ container: 'wav', bytes: 4, float: true, channels: 4, frames: fileFrames, sampleRate: rate, extensible: true }), decodeWav],
    ['AIFF 16-bit, sound before COMM', () => buildPcmFile({ container: 'aiff', bytes: 2, channels: 2, frames: fileFrames, sampleRate: rate, soundFirst: true }), decodeAiff],
    ["AIFC 'sowt' 24-bit", () => buildPcmFile({ container: 'aiff', compression: 'sowt', bytes: 3, channels: 2, frames: fileFrames, sampleRate: rate, ssndOffset: 8 }), decodeAiff],
  ] as const)('%s: the stretcher gets exactly what the whole decode gave it, for a window end and for none', async (_name, file, decode) => {
    const bytes = file()
    for (const play of [
      { startRecordBeat: 32, prime },
      { startRecordBeat: 16, prime },
      { startRecordBeat: 32, prime: primeOf(600) },
    ]) {
      const { whole, windowed, cut } = await bothWays(bytes, decode, play)
      expectSameChannels(windowed, whole)
      if (windowEndRecordBeat(play) === undefined) expect(cut.span.endFrame).toBe(decode(bytes).channels[0].length)
    }
  })

  it('prepares the same deck from the window as from the whole record, sample for sample', async () => {
    const track = synthesizeDemoTrack({ bpm: 124, bars: 0, keyTonic: 2, mode: 'minor', seed: 5, firstBeatSec: grid.firstBeatSec, structure: [{ kind: 'drop', bars: 40 }] })
    const file = new Uint8Array(encodeWav(track.channels, track.sampleRate, 24))
    const short = primeOf(160, 8)
    const play = { startRecordBeat: 32, prime: { ...short, mixOutBeats: 32 } }
    const rec = record(track.grid)
    const build = async (channels: Float32Array[], sampleRate: number, ratio: number): Promise<DeckSource> => buildDeckSource(channels, sampleRate, ratio, 'float32')
    const whole = await prepareDeckBuffer({ record: rec, play, targetBpm: 126, audio: decodeWav(file), build })
    const seconds = playSpanSeconds(rec, play)!
    const window = await decodePcmWindow(memoryRangeReader(file, 4093), (layout) => frameSpan(seconds.fromSec, seconds.toSec, layout.sampleRate, layout.frames), { maxChannels: 2 })
    const windowed = await prepareDeckBuffer({ record: rec, play, targetBpm: 126, audio: window, build })
    expect(windowed.key).toBe(whole.key)
    expect(windowed.beatZeroFrame).toBe(whole.beatZeroFrame)
    expect(windowed.beatFrames).toBe(whole.beatFrames)
    expectSameChannels(renderDeckSource(windowed.source), renderDeckSource(whole.source))
  }, 30_000)

  it('refuses a window that does not hold its span rather than stretch from the wrong place', () => {
    const play = { startRecordBeat: 32, prime }
    const rec = record(grid)
    const span = stretchSpan(grid, 32, 126, rate, windowEndRecordBeat(play), fileFrames)
    const frames = span.endFrame - span.startFrame
    const channels = [new Float32Array(frames), new Float32Array(frames)]
    expect(() => cutForStretch(rec, play, 126, { channels, sampleRate: rate, startFrame: span.startFrame, totalFrames: fileFrames })).not.toThrow()
    expect(() => cutForStretch(rec, play, 126, { channels, sampleRate: rate, startFrame: span.startFrame + 1, totalFrames: fileFrames })).toThrow(/does not hold its span/)
    expect(() => cutForStretch(rec, play, 126, { channels: channels.map((c) => c.subarray(1)), sampleRate: rate, startFrame: span.startFrame, totalFrames: fileFrames })).toThrow(/does not hold its span/)
    // The same seconds give the same frames as the span: one arithmetic for both.
    const seconds = playSpanSeconds(rec, play)!
    expect(frameSpan(seconds.fromSec, seconds.toSec, rate, fileFrames)).toEqual({ start: span.startFrame, end: span.endFrame })
    expect(playSpanSeconds({ ...rec, prep: { ...rec.prep, grid: undefined } }, play)).toBeNull()
  })
})

describe('takeSpan', () => {
  const ramp = (frames: number, from = 0): Float32Array => Float32Array.from({ length: frames }, (_, i) => from + i)

  it('hands the arrays on as they are when the span is all of them', () => {
    const channels = [ramp(1000), ramp(1000)]
    const span = takeSpan(channels, 0, 1000)
    expect(span[0]).toBe(channels[0])
    expect(span[1]).toBe(channels[1])
    expect(takeSpan(channels, 0)[0]).toBe(channels[0])
    expect(channels[0].length).toBe(1000)
  })

  it('takes a view, not a copy, of a window that is the span and a little more (#16, step 5)', () => {
    const channels = [ramp(200_000), ramp(200_000, 5)]
    const released: ArrayBuffer[][] = []
    const span = takeSpan(channels, 400, 200_000 - 800, (buffers) => released.push(buffers))
    expect(span[0].buffer).toBe(channels[0].buffer)
    expect(span[0].length).toBe(200_000 - 800)
    expect(span[1][0]).toBe(405)
    expect(released).toEqual([])
  })

  it('copies the span out and frees what it came from at once', () => {
    const channels = [ramp(100_000), ramp(100_000, 5000)]
    const span = takeSpan(channels, 100, 300)
    expect(span.map((channel) => channel.length)).toEqual([300, 300])
    expect(span[0][0]).toBe(100)
    expect(span[1][299]).toBe(5399)
    // Detached: its memory went back with no wait for the collector (Node 22 and Chromium have ArrayBuffer.transfer).
    expect(channels[0].length).toBe(0)
    expect(channels[1].byteLength).toBe(0)
    // Only the skip, or only the end, is also a cut.
    expect(takeSpan([ramp(10)], 4)[0]).toEqual(Float32Array.from([4, 5, 6, 7, 8, 9]))
    expect(takeSpan([ramp(10)], 0, 3)[0]).toEqual(Float32Array.from([0, 1, 2]))
  })

  it('hands what it cut away to the given release, each buffer once', () => {
    const shared = new Float32Array(2000)
    shared.set(ramp(2000))
    const channels = [shared.subarray(0, 1000), shared.subarray(1000)]
    const released: ArrayBuffer[][] = []
    const span = takeSpan(channels, 10, 5, (buffers) => released.push(buffers))
    expect(released).toEqual([[shared.buffer]])
    expect(span[1]).toEqual(Float32Array.from([1010, 1011, 1012, 1013, 1014]))
    // Nothing is released when there is nothing to cut.
    const whole = [ramp(10)]
    takeSpan(whole, 0, 10, () => released.push([]))
    expect(released).toHaveLength(1)
  })

  it('copies every channel before freeing a buffer two of them share', () => {
    const shared = new Float32Array(2000)
    shared.set(ramp(2000))
    const channels = [shared.subarray(0, 1000), shared.subarray(1000)]
    const span = takeSpan(channels, 10, 5)
    expect(span[0]).toEqual(Float32Array.from([10, 11, 12, 13, 14]))
    expect(span[1]).toEqual(Float32Array.from([1010, 1011, 1012, 1013, 1014]))
    expect(shared.length).toBe(0)
  })

  it('clamps a skip or a length that reaches past the audio instead of reading outside it', () => {
    expect(takeSpan([ramp(10)], 8, 100)[0]).toEqual(Float32Array.from([8, 9]))
    expect(takeSpan([ramp(10)], 50, 5)[0]).toHaveLength(0)
    expect(takeSpan([ramp(10)], -3, 2)[0]).toEqual(Float32Array.from([0, 1]))
    expect(takeSpan([ramp(10)], 2, -1)[0]).toHaveLength(0)
    // Channels of unequal length are cut to the shorter one.
    const uneven = takeSpan([ramp(10), ramp(6)], 0)
    expect(uneven.map((channel) => channel.length)).toEqual([6, 6])
    expect(takeSpan([], 3, 2)).toEqual([])
  })

  it('reads a skip or a length that is not a number as no skip or to the end, and rounds fractions down', () => {
    expect(takeSpan([ramp(10)], Number.NaN, 3)[0]).toEqual(Float32Array.from([0, 1, 2]))
    expect(takeSpan([ramp(10)], Number.POSITIVE_INFINITY, 3)[0]).toHaveLength(0)
    expect(takeSpan([ramp(10)], 7, Number.NaN)[0]).toEqual(Float32Array.from([7, 8, 9]))
    expect(takeSpan([ramp(10)], 7, Number.POSITIVE_INFINITY)[0]).toEqual(Float32Array.from([7, 8, 9]))
    expect(takeSpan([ramp(10)], 2.7, 2.9)[0]).toEqual(Float32Array.from([2, 3]))
  })

  it('leaves a buffer that is already gone alone', () => {
    const channel = ramp(10)
    ;(channel.buffer as ArrayBuffer & { transfer(length: number): ArrayBuffer }).transfer(0)
    expect(takeSpan([channel], 2, 3)[0]).toHaveLength(0)
  })
})
