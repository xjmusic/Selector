/**
 * Level-of-detail for waveform drawing. The stored overview has 100 columns
 * per second (42 000 for a seven-minute record); drawing the whole record into
 * 1 500 pixels by scanning all of them every frame is wasted work, so each band
 * gets a pyramid of halved peak arrays and a frame only touches about two
 * columns per pixel.
 */
import { INT16_BLOCK_SHIFT } from '@dsp/pcm16'
import type { Band, WaveformData } from '@shared/types'

export interface BandPyramid {
  pointsPerSecond: number
  durationSec: number
  /** levels[k][band] has ceil(n / 2^k) columns; each is the peak of the two below it. */
  levels: Record<Band, Uint8Array>[]
}

const SMALLEST_LEVEL = 256

function halve(source: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(source.length / 2))
  for (let i = 0; i < out.length; i++) {
    const a = source[2 * i]
    const b = 2 * i + 1 < source.length ? source[2 * i + 1] : 0
    out[i] = a > b ? a : b
  }
  return out
}

export function buildPyramid(waveform: WaveformData): BandPyramid {
  const levels: Record<Band, Uint8Array>[] = [{ low: waveform.low, mid: waveform.mid, high: waveform.high }]
  while (levels[levels.length - 1].low.length > SMALLEST_LEVEL) {
    const previous = levels[levels.length - 1]
    levels.push({ low: halve(previous.low), mid: halve(previous.mid), high: halve(previous.high) })
  }
  return { pointsPerSecond: waveform.pointsPerSecond, durationSec: waveform.durationSec, levels }
}

/** The coarsest level that still has at least one column per pixel. */
export function pickLevel(pyramid: BandPyramid, columnsPerPx: number): number {
  if (!(columnsPerPx > 1)) return 0
  return Math.min(pyramid.levels.length - 1, Math.floor(Math.log2(columnsPerPx)))
}

/**
 * Fills `out[x]` (0..1) with the band's peak under each pixel of a view that
 * starts at `startSec` and advances `secPerPx` per pixel. Zoomed in past the
 * data's resolution it interpolates, so the outline stays smooth instead of
 * turning into a staircase.
 */
export function sampleEnvelope(pyramid: BandPyramid, band: Band, startSec: number, secPerPx: number, out: Float32Array): void {
  const columnsPerPx0 = secPerPx * pyramid.pointsPerSecond
  const level = pickLevel(pyramid, columnsPerPx0)
  const data = pyramid.levels[level][band]
  const scale = 1 / (1 << level)
  const columnsPerPx = columnsPerPx0 * scale
  const start = startSec * pyramid.pointsPerSecond * scale
  const n = data.length
  if (columnsPerPx >= 1) {
    for (let x = 0; x < out.length; x++) {
      const from = Math.floor(start + x * columnsPerPx)
      const to = Math.floor(start + (x + 1) * columnsPerPx)
      let peak = 0
      for (let c = Math.max(0, from); c <= to && c < n; c++) if (data[c] > peak) peak = data[c]
      out[x] = peak / 255
    }
    return
  }
  for (let x = 0; x < out.length; x++) {
    // Column c covers [c, c + 1); its value is taken to sit at the middle of that span.
    const position = start + (x + 0.5) * columnsPerPx - 0.5
    const c = Math.floor(position)
    if (c < -1 || c >= n) {
      out[x] = 0
      continue
    }
    const a = c >= 0 ? data[c] : 0
    const b = c + 1 < n ? data[c + 1] : 0
    out[x] = (a + (b - a) * (position - c)) / 255
  }
}

/** The raw samples are only worth drawing once a pixel covers fewer source samples than this. */
export const RAW_MAX_SAMPLES_PER_PX = 400

/**
 * `sampleMinMax` over an Int16 mono record (Prepare's audition, #16 step 6b): sample i is
 * `mono[i] * scales[i >> INT16_BLOCK_SHIFT]`.
 */
export function sampleMinMaxInt16(
  mono: Int16Array,
  scales: Float32Array,
  sampleRate: number,
  startSec: number,
  secPerPx: number,
  outMin: Float32Array,
  outMax: Float32Array,
): void {
  const length = mono.length
  const samplesPerPx = secPerPx * sampleRate
  const start = startSec * sampleRate
  for (let x = 0; x < outMin.length; x++) {
    const from = Math.max(0, Math.floor(start + x * samplesPerPx))
    // One sample of overlap with the next pixel keeps the outline connected when a pixel holds a single sample.
    const to = Math.min(length - 1, Math.floor(start + (x + 1) * samplesPerPx))
    if (to < from || length === 0) {
      outMin[x] = 0
      outMax[x] = 0
      continue
    }
    let lo = Infinity
    let hi = -Infinity
    for (let i = from; i <= to; i++) {
      const v = mono[i] * scales[i >> INT16_BLOCK_SHIFT]
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    outMin[x] = lo
    outMax[x] = hi
  }
}

/**
 * Min and max of the (channel-averaged) samples under each pixel, for the
 * deepest zoom levels where the 10 ms overview is too coarse to place a beat by eye.
 */
export function sampleMinMax(
  channels: readonly Float32Array[],
  sampleRate: number,
  startSec: number,
  secPerPx: number,
  outMin: Float32Array,
  outMax: Float32Array,
): void {
  const length = channels[0]?.length ?? 0
  const samplesPerPx = secPerPx * sampleRate
  const start = startSec * sampleRate
  const left = channels[0]
  const right = channels.length > 1 ? channels[1] : undefined
  for (let x = 0; x < outMin.length; x++) {
    const from = Math.max(0, Math.floor(start + x * samplesPerPx))
    // One sample of overlap with the next pixel keeps the outline connected when a pixel holds a single sample.
    const to = Math.min(length - 1, Math.floor(start + (x + 1) * samplesPerPx))
    if (to < from || length === 0) {
      outMin[x] = 0
      outMax[x] = 0
      continue
    }
    let lo = Infinity
    let hi = -Infinity
    for (let i = from; i <= to; i++) {
      const v = right ? (left[i] + right[i]) * 0.5 : left[i]
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    outMin[x] = lo
    outMax[x] = hi
  }
}

