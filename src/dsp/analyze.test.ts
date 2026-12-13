import { describe, expect, it } from 'vitest'
import { gridKey } from '@shared/grid'
import { ANALYSIS_VERSION, PATTERN_STEPS_PER_BEAT } from '@shared/types'
import { WAVEFORM_POINTS_PER_SECOND, analyzeRecord, gridKeyOf, refreshBeatFeatures, type AnalysisStage } from './analyze'
import { LOW_MID_RANGE, MID_HIGH_RANGE } from './bands'
import { measureLoudness } from './loudness'
import { timeStretch } from './stretch'
import { synthesizeDemoTrack } from './synth'

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)

describe('gridKeyOf', () => {
  it('is the shared fingerprint that main and core compare against', () => {
    expect(gridKeyOf).toBe(gridKey)
  })

  it('uses the agreed fingerprint format', () => {
    expect(gridKeyOf({ bpm: 126, firstBeatSec: 0.1 })).toBe('126.0000@0.10000')
    expect(gridKeyOf({ bpm: 133.5, firstBeatSec: 0 })).toBe('133.5000@0.00000')
    expect(gridKeyOf({ bpm: 120 + 1e-9, firstBeatSec: 0.25 - 1e-9 })).toBe(gridKeyOf({ bpm: 120, firstBeatSec: 0.25 }))
    expect(gridKeyOf({ bpm: 120.01, firstBeatSec: 0.25 })).not.toBe(gridKeyOf({ bpm: 120, firstBeatSec: 0.25 }))
  })
})

describe('analyzeRecord', () => {
  const bpm = 126
  const firstBeatSec = 0.1
  const track = synthesizeDemoTrack({ bpm, bars: 48, keyTonic: 9, mode: 'minor', seed: 12, firstBeatSec })
  const progress: { fraction: number; stage: AnalysisStage }[] = []
  const { analysis, waveform } = analyzeRecord({
    recordId: 'rec-1',
    channels: track.channels,
    sampleRate: track.sampleRate,
    onProgress: (fraction, stage) => progress.push({ fraction, stage }),
  })
  const durationSec = track.channels[0].length / track.sampleRate

  it('suggests the right grid and fingerprints the grid it used', () => {
    expect(analysis.suggestedGrid).toBeDefined()
    expect(analysis.suggestedGrid!.bpm).toBe(bpm)
    expect(Math.abs(analysis.suggestedGrid!.firstBeatSec - firstBeatSec)).toBeLessThan(0.005)
    expect(analysis.suggestedGrid!.confidence).toBeGreaterThan(0.3)
    expect(analysis.gridKey).toBe(
      gridKeyOf({ bpm: analysis.suggestedGrid!.bpm, firstBeatSec: analysis.suggestedGrid!.firstBeatSec }),
    )
  })

  it('fills in identity, duration and consistent lengths', () => {
    expect(analysis.version).toBe(ANALYSIS_VERSION)
    expect(analysis.recordId).toBe('rec-1')
    expect(analysis.sampleRate).toBe(44100)
    expect(analysis.durationSec).toBeCloseTo(durationSec, 9)
    // 48 bars of 4/4; detection error of a millisecond must not lose the last beat.
    expect(analysis.beatCount).toBeGreaterThanOrEqual(48 * 4 - 1)
    expect(analysis.beatCount).toBeLessThanOrEqual(48 * 4)
    for (const band of ['low', 'mid', 'high'] as const) expect(analysis.beatEnergy[band]).toHaveLength(analysis.beatCount)
    expect(analysis.lowPattern).toHaveLength(analysis.beatCount * PATTERN_STEPS_PER_BEAT)
    expect(waveform.pointsPerSecond).toBe(WAVEFORM_POINTS_PER_SECOND)
    expect(waveform.durationSec).toBeCloseTo(durationSec, 9)
    expect(waveform.low).toHaveLength(Math.ceil(durationSec * 100))
    expect(waveform.mid).toHaveLength(waveform.low.length)
    expect(waveform.high).toHaveLength(waveform.low.length)
  })

  it('stores the measured integrated loudness', () => {
    expect(analysis.loudness.lufs).toBe(measureLoudness(track.channels, track.sampleRate).lufs)
    expect(Number.isFinite(analysis.loudness.lufs)).toBe(true)
    expect(analysis.loudness.lufs as number).toBeLessThan(0)
  })

  it('finds the key, a sane band calibration and a safe gain', () => {
    expect(analysis.key.camelot).toBe('8A')
    expect(analysis.key.tonic).toBe(9)
    expect(analysis.key.mode).toBe('minor')
    expect(analysis.bands.lowMidHz).toBeGreaterThanOrEqual(LOW_MID_RANGE[0])
    expect(analysis.bands.lowMidHz).toBeLessThanOrEqual(LOW_MID_RANGE[1])
    expect(analysis.bands.midHighHz).toBeGreaterThanOrEqual(MID_HIGH_RANGE[0])
    expect(analysis.bands.midHighHz).toBeLessThanOrEqual(MID_HIGH_RANGE[1])
    expect(analysis.loudness.peakDb).toBeCloseTo(-1, 1)
    expect(analysis.loudness.peakDb + analysis.loudness.gainDb).toBeLessThanOrEqual(-1 + 1e-9)
  })

  it('shows low-band energy high in drops and low in breaks, in features and waveform', () => {
    const drops = track.sections.filter((s) => s.kind === 'drop')
    const breaks = track.sections.filter((s) => s.kind === 'break')
    expect(drops).toHaveLength(2)
    expect(breaks).toHaveLength(2)
    for (const s of drops) expect(mean(analysis.beatEnergy.low.slice(s.startBeat, s.endBeat))).toBeGreaterThan(0.6)
    for (const s of breaks) expect(mean(analysis.beatEnergy.low.slice(s.startBeat, s.endBeat))).toBeLessThan(0.2)
    const columns = (s: { startBeat: number; endBeat: number }): number[] => {
      const from = Math.round((firstBeatSec + (s.startBeat * 60) / bpm) * 100)
      const to = Math.round((firstBeatSec + (s.endBeat * 60) / bpm) * 100)
      return Array.from(waveform.low.subarray(from, to))
    }
    expect(mean(columns(drops[0]))).toBeGreaterThan(3 * mean(columns(breaks[0])))
    // Hats run through the drops, so the high band is alive there too.
    expect(mean(analysis.beatEnergy.high.slice(drops[0].startBeat, drops[0].endBeat))).toBeGreaterThan(0.3)
  })

  it('reports monotonic progress through every stage', () => {
    expect(progress[0]).toEqual({ fraction: 0, stage: 'loudness' })
    expect(progress[progress.length - 1]).toEqual({ fraction: 1, stage: 'done' })
    for (let i = 1; i < progress.length; i++) expect(progress[i].fraction).toBeGreaterThanOrEqual(progress[i - 1].fraction)
    expect(new Set(progress.map((p) => p.stage))).toEqual(new Set(['loudness', 'grid', 'key', 'bands', 'features', 'done']))
  })

  it('survives JSON (what the main process stores) without losing anything', () => {
    const copy = JSON.parse(JSON.stringify(analysis))
    expect(copy).toEqual(analysis)
    const walk = (value: unknown): void => {
      if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true)
      else if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object') Object.values(value).forEach(walk)
    }
    walk(analysis)
  })

  it('uses the human grid when one is given, and still suggests its own', () => {
    const grid = { bpm: 126, firstBeatSec: 0.1 + 60 / 126 }
    const withGrid = analyzeRecord({ recordId: 'rec-2', channels: track.channels, sampleRate: track.sampleRate, grid })
    expect(withGrid.analysis.gridKey).toBe(gridKeyOf(grid))
    expect(withGrid.analysis.beatCount).toBe(48 * 4 - 1)
    expect(withGrid.analysis.beatEnergy.low).toHaveLength(48 * 4 - 1)
    expect(withGrid.analysis.suggestedGrid!.bpm).toBe(126)
    // Shifted by exactly one beat: the same energies, one beat earlier.
    for (let b = 0; b < 100; b++) {
      expect(Math.abs(withGrid.analysis.beatEnergy.low[b] - analysis.beatEnergy.low[b + 1])).toBeLessThan(0.05)
    }
  })

  it('accepts mono input and rejects no input', () => {
    const mono = analyzeRecord({ recordId: 'm', channels: [track.channels[0].subarray(0, 44100 * 20)], sampleRate: 44100 })
    expect(mono.analysis.durationSec).toBeCloseTo(20, 6)
    expect(mono.analysis.suggestedGrid!.bpm).toBe(126)
    expect(() => analyzeRecord({ recordId: 'x', channels: [], sampleRate: 44100 })).toThrow()
  })

  it('degrades gracefully on silence', () => {
    const silent = analyzeRecord({ recordId: 's', channels: [new Float32Array(44100 * 5)], sampleRate: 44100 })
    expect(silent.analysis.suggestedGrid!.confidence).toBe(0)
    expect(silent.analysis.loudness.gainDb).toBe(0)
    expect(silent.analysis.key.confidence).toBe(0)
    expect(silent.analysis.beatEnergy.low).toHaveLength(silent.analysis.beatCount)
    expect(Math.max(0, ...silent.waveform.low)).toBe(0)
    expect(JSON.parse(JSON.stringify(silent.analysis))).toEqual(silent.analysis)
  })

  describe('refreshBeatFeatures', () => {
    it('recomputes only the grid-dependent parts', () => {
      const grid = { bpm: 126, firstBeatSec: 0.1 + 30 / 126 }
      const refreshed = refreshBeatFeatures(analysis, track.channels, track.sampleRate, grid)
      expect(refreshed.gridKey).toBe(gridKeyOf(grid))
      expect(refreshed.gridKey).not.toBe(analysis.gridKey)
      expect(refreshed.beatCount).toBe(48 * 4 - 1)
      expect(refreshed.beatEnergy.low).toHaveLength(refreshed.beatCount)
      expect(refreshed.lowPattern).toHaveLength(refreshed.beatCount * PATTERN_STEPS_PER_BEAT)
      expect(refreshed.key).toEqual(analysis.key)
      expect(refreshed.bands).toEqual(analysis.bands)
      expect(refreshed.loudness).toEqual(analysis.loudness)
      expect(refreshed.suggestedGrid).toEqual(analysis.suggestedGrid)
      expect(refreshed.recordId).toBe('rec-1')
      // The input analysis is not mutated.
      expect(analysis.beatCount).toBeGreaterThanOrEqual(48 * 4 - 1)
      // Half a beat late: kicks now sit in the second half of each beat.
      const drop = track.sections.find((s) => s.kind === 'drop')!
      const stepMean = (step: number): number => {
        const values: number[] = []
        for (let b = drop.startBeat; b < drop.endBeat - 1; b++) values.push(refreshed.lowPattern[b * PATTERN_STEPS_PER_BEAT + step])
        return mean(values)
      }
      expect(stepMean(2)).toBeGreaterThan(stepMean(0))
    })

    it('matches a full analysis run with the same grid', () => {
      const grid = { bpm: 126, firstBeatSec: 0.1 }
      const full = analyzeRecord({ recordId: 'rec-1', channels: track.channels, sampleRate: track.sampleRate, grid }).analysis
      const refreshed = refreshBeatFeatures(analysis, track.channels, track.sampleRate, grid)
      expect(refreshed).toEqual(full)
    })
  })
})

describe('performance guard', () => {
  it('stretches and analyses a 3-minute stereo record well within 30 s', () => {
    const track = synthesizeDemoTrack({ bpm: 128, bars: 96, keyTonic: 5, mode: 'minor', seed: 77 })
    expect(track.channels[0].length / track.sampleRate).toBeCloseTo(180, 0)
    const started = performance.now()
    const stretched = timeStretch(track.channels, track.sampleRate, 128 / 126)
    const stretchMs = performance.now() - started
    const { analysis } = analyzeRecord({ recordId: 'perf', channels: stretched, sampleRate: track.sampleRate })
    const totalMs = performance.now() - started
    // The stretched record is a 126 BPM record: the whole pipeline agrees with itself.
    expect(analysis.suggestedGrid!.bpm).toBe(126)
    expect(analysis.key.camelot).toBe('4A')
    console.info(`3-minute stereo record: stretch ${stretchMs.toFixed(0)} ms, stretch + analysis ${totalMs.toFixed(0)} ms`)
    expect(totalMs).toBeLessThan(30000)
  })
})
