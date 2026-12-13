/**
 * Grid-aligned band features (README 8e, 9d, 9i): per-beat level of each band
 * and the sixteenth-note low-band pattern used to match bass lines.
 */
import type { Band, BeatGrid } from '@shared/types'
import { PATTERN_STEPS_PER_BEAT } from '@shared/types'
import { DEFAULT_CROSSOVER, forEachBand, type BandSignals, type Crossover } from './filters'

export interface BeatFeatures {
  /** RMS level of each grid beat per band, normalised to that band's loudest beat. */
  beatEnergy: Record<Band, number[]>
  /** Low-band RMS per sixteenth step, normalised 0..1. */
  lowPattern: number[]
}

/** Number of whole grid beats that fit between the first beat and the end of the audio. */
export function beatCountOf(durationSec: number, grid: BeatGrid): number {
  if (!(grid.bpm > 0)) return 0
  // The epsilon absorbs float error when the audio ends exactly on a beat boundary.
  return Math.max(0, Math.floor(((durationSec - grid.firstBeatSec) * grid.bpm) / 60 + 1e-6))
}

/** Mean square of `signal` over each of `beatCount * stepsPerBeat` equal grid steps. */
export function stepMeanSquares(
  signal: Float32Array,
  sampleRate: number,
  grid: BeatGrid,
  beatCount: number,
  stepsPerBeat: number,
): Float64Array {
  const steps = Math.max(0, beatCount * stepsPerBeat)
  const out = new Float64Array(steps)
  const stepSamples = ((60 / grid.bpm) * sampleRate) / stepsPerBeat
  const origin = grid.firstBeatSec * sampleRate
  let start = Math.round(origin)
  for (let s = 0; s < steps; s++) {
    const end = Math.round(origin + (s + 1) * stepSamples)
    const a = Math.max(0, start)
    const b = Math.min(signal.length, end)
    let sum = 0
    for (let i = a; i < b; i++) sum += signal[i] * signal[i]
    out[s] = b > a ? sum / (b - a) : 0
    start = end
  }
  return out
}

function normalisedRms(meanSquares: Float64Array, group: number): number[] {
  const n = Math.floor(meanSquares.length / group)
  const out = new Array<number>(n)
  let max = 0
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let j = 0; j < group; j++) sum += meanSquares[i * group + j]
    const v = Math.sqrt(sum / group)
    out[i] = v
    if (v > max) max = v
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] = Math.round((out[i] / max) * 1e4) / 1e4
  return out
}

/** Folds one band's step energies into the feature set. Exposed so callers can stream bands. */
export class BeatFeatureBuilder {
  private readonly energy: Partial<Record<Band, number[]>> = {}
  private pattern: number[] = []

  constructor(
    private readonly grid: BeatGrid,
    private readonly beatCount: number,
  ) {}

  /** `sampleRate` is the rate of this band's signal; bands may arrive at different rates. */
  addBand(band: Band, signal: Float32Array, sampleRate: number): void {
    const steps = stepMeanSquares(signal, sampleRate, this.grid, this.beatCount, PATTERN_STEPS_PER_BEAT)
    this.energy[band] = normalisedRms(steps, PATTERN_STEPS_PER_BEAT)
    if (band === 'low') this.pattern = normalisedRms(steps, 1)
  }

  build(): BeatFeatures {
    const empty = (): number[] => new Array<number>(this.beatCount).fill(0)
    return {
      beatEnergy: {
        low: this.energy.low ?? empty(),
        mid: this.energy.mid ?? empty(),
        high: this.energy.high ?? empty(),
      },
      lowPattern: this.pattern.length ? this.pattern : new Array<number>(this.beatCount * PATTERN_STEPS_PER_BEAT).fill(0),
    }
  }
}

/**
 * Beat features from a mono signal (split with `crossover`) or from bands that
 * are already split.
 */
export function beatFeatures(
  input: Float32Array | BandSignals,
  sampleRate: number,
  grid: BeatGrid,
  beatCount: number,
  crossover: Crossover = DEFAULT_CROSSOVER,
): BeatFeatures {
  const builder = new BeatFeatureBuilder(grid, beatCount)
  forEachBand(input, sampleRate, crossover, (band, signal, rate) => builder.addBand(band, signal, rate))
  return builder.build()
}
