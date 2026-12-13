/**
 * Loudness estimation (ITU-R BS.1770 style): K-weighted, gated mean square.
 * The resulting gain brings every record to the same perceived level so the
 * automatic mix never jumps in volume.
 */
import type { LoudnessEstimate } from '@shared/types'
import { processBiquad, type BiquadCoeffs } from './filters'
import { gainToDb, peakOfChannels } from './util'

/** Integrated loudness every record is brought to. Low enough to leave headroom for two records overlapping. */
export const TARGET_LUFS = -14
/** No record's sample peak may exceed this after gain. */
export const PEAK_CEILING_DB = -1

const BLOCK_SEC = 0.4
const BLOCK_OVERLAP = 0.75
const ABSOLUTE_GATE_LUFS = -70
const RELATIVE_GATE_LU = -10
/** Reported for digital silence; finite so the estimate survives JSON. */
export const SILENCE_DB = -120

/** BS.1770 pre-filter (high shelf modelling the head), re-derived for any sample rate. */
export function kShelfCoeffs(sampleRate: number): BiquadCoeffs {
  const f0 = 1681.974450955533
  const gainDb = 3.999843853973347
  const q = 0.7071752369554196
  const k = Math.tan((Math.PI * f0) / sampleRate)
  const vh = Math.pow(10, gainDb / 20)
  const vb = Math.pow(vh, 0.4996667741545416)
  const a0 = 1 + k / q + k * k
  return {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  }
}

/** BS.1770 RLB high-pass, re-derived for any sample rate. */
export function kHighpassCoeffs(sampleRate: number): BiquadCoeffs {
  const f0 = 38.13547087602444
  const q = 0.5003270373238773
  const k = Math.tan((Math.PI * f0) / sampleRate)
  const a0 = 1 + k / q + k * k
  return { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 }
}

export interface LoudnessDetail extends LoudnessEstimate {
  /** Integrated K-weighted loudness, LUFS (-Infinity for silence). */
  lufs: number
}

/** Full measurement, including the LUFS figure the gain is derived from. */
export function measureLoudness(channels: readonly Float32Array[], sampleRate: number): LoudnessDetail {
  const n = channels.length > 0 ? channels[0].length : 0
  const peakDb = gainToDb(peakOfChannels(channels))
  if (n === 0 || peakDb === -Infinity) return { rmsDb: SILENCE_DB, peakDb: SILENCE_DB, gainDb: 0, lufs: -Infinity }

  const block = Math.max(1, Math.min(n, Math.round(BLOCK_SEC * sampleRate)))
  const hop = Math.max(1, Math.round(block * (1 - BLOCK_OVERLAP)))
  const blocks = Math.floor((n - block) / hop) + 1
  // Per-hop sums let overlapping blocks be assembled without re-reading samples.
  const hops = Math.ceil(n / hop)
  const weighted = new Float64Array(hops)
  const plain = new Float64Array(hops)
  const scratch = new Float32Array(n)
  const shelf = kShelfCoeffs(sampleRate)
  const highpass = kHighpassCoeffs(sampleRate)
  for (const ch of channels) {
    processBiquad(ch, shelf, scratch)
    processBiquad(scratch, highpass, scratch)
    for (let h = 0, p = 0; h < hops; h++) {
      const end = Math.min(n, p + hop)
      let sw = 0
      let sp = 0
      for (; p < end; p++) {
        sw += scratch[p] * scratch[p]
        sp += ch[p] * ch[p]
      }
      weighted[h] += sw
      plain[h] += sp
    }
  }

  const hopsPerBlock = Math.round(block / hop)
  const blockWeighted = new Float64Array(blocks)
  const blockPlain = new Float64Array(blocks)
  for (let b = 0; b < blocks; b++) {
    let sw = 0
    let sp = 0
    for (let h = b; h < b + hopsPerBlock && h < hops; h++) {
      sw += weighted[h]
      sp += plain[h]
    }
    blockWeighted[b] = sw / block
    blockPlain[b] = sp / (block * channels.length)
  }

  const toLufs = (meanSquare: number): number => (meanSquare > 0 ? -0.691 + 10 * Math.log10(meanSquare) : -Infinity)
  const gatedMean = (gateLufs: number): { weighted: number; plain: number; count: number } => {
    let sw = 0
    let sp = 0
    let count = 0
    for (let b = 0; b < blocks; b++) {
      if (toLufs(blockWeighted[b]) > gateLufs) {
        sw += blockWeighted[b]
        sp += blockPlain[b]
        count++
      }
    }
    return count > 0 ? { weighted: sw / count, plain: sp / count, count } : { weighted: 0, plain: 0, count: 0 }
  }
  const absolute = gatedMean(ABSOLUTE_GATE_LUFS)
  const gated = absolute.count > 0 ? gatedMean(toLufs(absolute.weighted) + RELATIVE_GATE_LU) : absolute
  const lufs = toLufs(gated.weighted)
  const rmsDb = gated.plain > 0 ? Math.max(SILENCE_DB, 10 * Math.log10(gated.plain)) : SILENCE_DB

  // Too quiet to measure: leave it alone instead of applying an enormous gain.
  let gainDb = lufs === -Infinity ? 0 : TARGET_LUFS - lufs
  gainDb = Math.min(gainDb, PEAK_CEILING_DB - peakDb)
  const round = (v: number): number => (Number.isFinite(v) ? Math.round(v * 100) / 100 : v)
  // Round the gain down so rounding can never lift the peak over the ceiling.
  return { rmsDb: round(rmsDb), peakDb: round(peakDb), gainDb: Math.floor(gainDb * 100) / 100, lufs: round(lufs) }
}

/** The storable estimate: `lufs` is left out for silence, where it is -Infinity and would not survive JSON. */
export function estimateLoudness(channels: readonly Float32Array[], sampleRate: number): LoudnessEstimate {
  const { rmsDb, peakDb, gainDb, lufs } = measureLoudness(channels, sampleRate)
  return Number.isFinite(lufs) ? { rmsDb, peakDb, gainDb, lufs } : { rmsDb, peakDb, gainDb }
}
