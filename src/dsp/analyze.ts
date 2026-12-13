/**
 * The post-processing phase of record preparation (README 8e, 9d, 9g):
 * everything the selector and the transition planner need, computed once per
 * record and cached by the main process.
 */
import type { BeatGrid, RecordAnalysis, RecordId, WaveformData } from '@shared/types'
import { ANALYSIS_VERSION } from '@shared/types'
import { gridKey } from '@shared/grid'
import { calibrateBands } from './bands'
import { BeatFeatureBuilder, beatCountOf } from './features'
import { forEachBand } from './filters'
import { estimateKey } from './key'
import { estimateLoudness } from './loudness'
import { detectGrid } from './tempo'
import { toMono } from './util'
import { WaveformBuilder } from './waveform'

export const WAVEFORM_POINTS_PER_SECOND = 100

/** Alias of the shared grid fingerprint, kept for callers that predate `@shared/grid`. */
export const gridKeyOf = gridKey

export type AnalysisStage = 'loudness' | 'grid' | 'key' | 'bands' | 'features' | 'done'

export interface AnalyzeOptions {
  recordId: RecordId
  channels: readonly Float32Array[]
  sampleRate: number
  /** The human-confirmed grid. When absent, beat features use the detected grid. */
  grid?: BeatGrid
  /** The tempo in the file's tags, if any: settles half, double and 2:3 readings of the pulse (`detectGrid`). */
  hintBpm?: number
  onProgress?: (fraction: number, stage: AnalysisStage) => void
}

export interface AnalyzeResult {
  analysis: RecordAnalysis
  waveform: WaveformData
}

export function analyzeRecord(options: AnalyzeOptions): AnalyzeResult {
  const { recordId, channels, sampleRate, onProgress } = options
  if (channels.length === 0) throw new Error('analyzeRecord: no audio channels')
  const length = channels[0].length
  const durationSec = length / sampleRate

  onProgress?.(0, 'loudness')
  const loudness = estimateLoudness(channels, sampleRate)
  const mono = toMono(channels)

  onProgress?.(0.2, 'grid')
  const suggestedGrid = detectGrid(mono, sampleRate, options.hintBpm !== undefined ? { hintBpm: options.hintBpm } : {})

  onProgress?.(0.4, 'key')
  const key = estimateKey(mono, sampleRate)

  onProgress?.(0.55, 'bands')
  const bands = calibrateBands(mono, sampleRate)

  onProgress?.(0.6, 'features')
  const grid: BeatGrid = options.grid ?? { bpm: suggestedGrid.bpm, firstBeatSec: suggestedGrid.firstBeatSec }
  const beatCount = beatCountOf(durationSec, grid)
  const features = new BeatFeatureBuilder(grid, beatCount)
  const waveform = new WaveformBuilder(durationSec, WAVEFORM_POINTS_PER_SECOND)
  let done = 0
  // One pass over the bands feeds both consumers, so the split is paid for once.
  forEachBand(mono, sampleRate, bands, (band, signal, rate) => {
    features.addBand(band, signal, rate)
    waveform.addBand(band, signal, rate)
    onProgress?.(0.6 + (0.4 * ++done) / 3, 'features')
  })
  const { beatEnergy, lowPattern } = features.build()

  onProgress?.(1, 'done')
  return {
    analysis: {
      version: ANALYSIS_VERSION,
      recordId,
      gridKey: gridKeyOf(grid),
      durationSec,
      sampleRate,
      beatCount,
      loudness,
      key,
      bands,
      beatEnergy,
      lowPattern,
      suggestedGrid,
    },
    waveform: waveform.build(),
  }
}

/**
 * Recomputes only what depends on the grid (beat count, per-beat energies,
 * low pattern, gridKey), reusing the band calibration already in `analysis`.
 * This is the cheap path for when the human nudges the grid.
 */
export function refreshBeatFeatures(
  analysis: RecordAnalysis,
  channels: readonly Float32Array[],
  sampleRate: number,
  grid: BeatGrid,
): RecordAnalysis {
  if (channels.length === 0) throw new Error('refreshBeatFeatures: no audio channels')
  const durationSec = channels[0].length / sampleRate
  const beatCount = beatCountOf(durationSec, grid)
  const features = new BeatFeatureBuilder(grid, beatCount)
  const mono = channels.length === 1 ? channels[0] : toMono(channels)
  forEachBand(mono, sampleRate, analysis.bands, (band, signal, rate) => features.addBand(band, signal, rate))
  const { beatEnergy, lowPattern } = features.build()
  return { ...analysis, gridKey: gridKeyOf(grid), durationSec, sampleRate, beatCount, beatEnergy, lowPattern }
}
