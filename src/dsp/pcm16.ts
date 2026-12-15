/**
 * Int16 copies of decoded audio (#16): half the memory of Float32, read back as
 * `pcm[i] * scales[i >> INT16_BLOCK_SHIFT]`.
 *
 * Each block of 256 frames has its own scale, from the peak of all channels in that block. A single scale for the
 * whole record would put the 16-bit noise floor ~101 dB under the record's loudest peak everywhere, so the SNR would
 * be 101 dB less the crest factor — measured 85–86 dB on the synthetic records, whose crest is 15–16 dB, below the
 * 88 dB gate of #16. Per-block scales follow the music's envelope: the floor drops with the level in breaks and
 * between hits, and the same records measure ~94 dB (stretchPlan.test.ts; the benchmark compares the two). The cost
 * is 4 bytes per 256 frames (0.4% of a stereo Int16 window) and one more multiply per read.
 *
 * 256 rather than 1,024 frames (#16 step 6b): the reference crate (benchmarks/stretch/) measured 94.1–94.6 dB overall
 * with 1,024-frame blocks but 85.4–87.4 dB in its worst second, under the gate; with 256-frame blocks the envelope is
 * followed closely enough that every record measures 95.7–96.2 dB overall and 88.4–89.9 dB in its worst second, for
 * 0.4 MB more per ten-minute deck.
 *
 * Channels share the scales, so the stereo image is kept exactly up to the rounding. A block's peak maps to ±32767,
 * so a decoder's overshoot past 1.0 is not clipped. Rounding to nearest, no dither: dither adds noise, and the
 * rounding error is already far below the signal in every block.
 */

/** log2 of the frames per scale block. */
export const INT16_BLOCK_SHIFT = 8
export const INT16_BLOCK = 1 << INT16_BLOCK_SHIFT

/** One channel of an Int16 copy, as a reader sees it: sample i is `pcm[i] * scales[i >> INT16_BLOCK_SHIFT]`. */
export interface Int16Source {
  pcm: Int16Array
  /** Shared with the other channels of the same copy. */
  scales: Float32Array
}

export interface Int16Pcm {
  pcm: Int16Array[]
  /** One multiplier per block of INT16_BLOCK frames, shared by every channel. */
  scales: Float32Array
}

const FULL_SCALE = 32767

/** Quantises `channels` (all the same length) to Int16 with one scale per block shared across channels. */
export function quantizeToInt16(channels: readonly Float32Array[]): Int16Pcm {
  const length = channels.length > 0 ? channels[0].length : 0
  for (const channel of channels) {
    if (channel.length !== length) throw new Error('quantizeToInt16: the channels differ in length')
  }
  const blocks = Math.ceil(length / INT16_BLOCK)
  const scales = new Float32Array(blocks)
  const pcm = channels.map(() => new Int16Array(length))
  for (let b = 0; b < blocks; b++) {
    const from = b * INT16_BLOCK
    const to = Math.min(length, from + INT16_BLOCK)
    let peak = 0
    for (const channel of channels) {
      for (let i = from; i < to; i++) {
        const a = channel[i] < 0 ? -channel[i] : channel[i]
        // `a > peak` is false for NaN, so a stray NaN cannot poison the scale (it is stored as 0 below).
        if (a > peak) peak = a
      }
    }
    if (!Number.isFinite(peak)) throw new Error('quantizeToInt16: the audio holds an infinite sample')
    // Rounded to Float32 first: the reader multiplies by the stored value, so the quantiser divides by that same value.
    // A silent block reads back as zeros with any scale; 1 / 32767 keeps the value meaningful.
    // A block whose peak is a Float32 subnormal would round its scale to 0 (gain Infinity, every sample clamped to
    // ±32767 and read back as 0): the `||` gives it the silent block's scale instead, which rounds it to the zeros it
    // nearly is.
    const scale = Math.fround(peak > 0 ? peak / FULL_SCALE : 1 / FULL_SCALE) || Math.fround(1 / FULL_SCALE)
    scales[b] = scale
    const gain = 1 / scale
    channels.forEach((channel, c) => {
      const out = pcm[c]
      for (let i = from; i < to; i++) {
        const v = Math.round(channel[i] * gain)
        // The peak maps to ±32767 up to the rounding of `scale`; clamp so that never wraps.
        out[i] = v > FULL_SCALE ? FULL_SCALE : v < -FULL_SCALE ? -FULL_SCALE : v
      }
    })
  }
  return { pcm, scales }
}

/** One `StretchSource` per channel, for `synthesizeStretch` / `stretchedSample`. */
export function int16Sources(quantized: Int16Pcm): Int16Source[] {
  return quantized.pcm.map((pcm) => ({ pcm, scales: quantized.scales }))
}

/** Bytes an Int16 copy of `frames` × `channels` takes, scales included. */
export function int16PcmBytes(frames: number, channels: number): number {
  return frames * channels * 2 + Math.ceil(frames / INT16_BLOCK) * 4
}
