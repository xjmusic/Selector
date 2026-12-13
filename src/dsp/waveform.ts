/** Three-band peak-envelope overview for drawing (README 10). */
import type { Band, WaveformData } from '@shared/types'
import { DEFAULT_CROSSOVER, forEachBand, type BandSignals, type Crossover } from './filters'

/** Peak absolute value of each display column; `columns` defaults to covering the whole signal. */
export function peakColumns(
  signal: Float32Array,
  sampleRate: number,
  pointsPerSecond: number,
  columns = Math.max(0, Math.ceil((signal.length / sampleRate) * pointsPerSecond)),
): Float32Array {
  const out = new Float32Array(columns)
  const samplesPerColumn = sampleRate / pointsPerSecond
  let start = 0
  for (let c = 0; c < columns; c++) {
    const end = Math.min(signal.length, Math.round((c + 1) * samplesPerColumn))
    let p = 0
    for (let i = start; i < end; i++) {
      const a = signal[i] < 0 ? -signal[i] : signal[i]
      if (a > p) p = a
    }
    out[c] = p
    start = end
  }
  return out
}

/** Collects one band's columns at a time so callers can stream bands through scratch buffers. */
export class WaveformBuilder {
  private readonly peaks: Partial<Record<Band, Float32Array>> = {}
  private readonly columns: number

  constructor(
    private readonly durationSec: number,
    private readonly pointsPerSecond: number,
  ) {
    this.columns = Math.max(0, Math.ceil(durationSec * pointsPerSecond - 1e-9))
  }

  /** `sampleRate` is the rate of this band's signal; bands may arrive at different rates. */
  addBand(band: Band, signal: Float32Array, sampleRate: number): void {
    this.peaks[band] = peakColumns(signal, sampleRate, this.pointsPerSecond, this.columns)
  }

  build(): WaveformData {
    const columns = this.columns
    let max = 0
    for (const p of Object.values(this.peaks)) {
      if (!p) continue
      for (let i = 0; i < p.length; i++) if (p[i] > max) max = p[i]
    }
    // One scale for all three bands: the drawing shows their true relative weight.
    const scale = max > 0 ? 255 / max : 0
    const quantise = (p: Float32Array | undefined): Uint8Array => {
      const out = new Uint8Array(columns)
      if (p) for (let i = 0; i < columns; i++) out[i] = Math.min(255, Math.round(p[i] * scale))
      return out
    }
    return {
      pointsPerSecond: this.pointsPerSecond,
      durationSec: this.durationSec,
      low: quantise(this.peaks.low),
      mid: quantise(this.peaks.mid),
      high: quantise(this.peaks.high),
    }
  }
}

/**
 * Builds the overview from a mono signal (split with `crossover`) or from
 * bands that are already split.
 */
export function buildWaveform(
  input: Float32Array | BandSignals,
  sampleRate: number,
  pointsPerSecond = 100,
  crossover: Crossover = DEFAULT_CROSSOVER,
): WaveformData {
  const length = input instanceof Float32Array ? input.length : input.low.length
  const builder = new WaveformBuilder(length / sampleRate, pointsPerSecond)
  forEachBand(input, sampleRate, crossover, (band, signal, rate) => builder.addBand(band, signal, rate))
  return builder.build()
}
