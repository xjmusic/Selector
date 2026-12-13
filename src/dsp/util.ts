/** Small numeric helpers shared by every DSP module. */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

export function nextPow2(n: number): number {
  let p = 1
  while (p < n) p *= 2
  return p
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20)

/** Amplitude ratio to dB; silence maps to -Infinity. */
export const gainToDb = (gain: number): number => (gain > 0 ? 20 * Math.log10(gain) : -Infinity)

/** Equal-weight downmix. Always returns a fresh array, even for mono input. */
export function toMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0)
  const n = channels[0].length
  const out = new Float32Array(n)
  if (channels.length === 1) {
    out.set(channels[0])
    return out
  }
  if (channels.length === 2) {
    const l = channels[0]
    const r = channels[1]
    for (let i = 0; i < n; i++) out[i] = 0.5 * (l[i] + r[i])
    return out
  }
  const scale = 1 / channels.length
  for (const ch of channels) {
    for (let i = 0; i < n; i++) out[i] += ch[i] * scale
  }
  return out
}

/** Largest absolute sample value. */
export function peak(x: Float32Array): number {
  let p = 0
  for (let i = 0; i < x.length; i++) {
    const a = x[i] < 0 ? -x[i] : x[i]
    if (a > p) p = a
  }
  return p
}

export function peakOfChannels(channels: readonly Float32Array[]): number {
  let p = 0
  for (const ch of channels) p = Math.max(p, peak(ch))
  return p
}

export function rms(x: Float32Array, start = 0, end = x.length): number {
  const a = Math.max(0, start)
  const b = Math.min(x.length, end)
  if (b <= a) return 0
  let sum = 0
  for (let i = a; i < b; i++) sum += x[i] * x[i]
  return Math.sqrt(sum / (b - a))
}

/**
 * Integer-factor decimation with a box (moving-average) anti-alias filter.
 * Cheap and good enough for envelope / similarity work; not for audio output.
 */
export function decimate(x: Float32Array, factor: number): Float32Array {
  const f = Math.max(1, Math.floor(factor))
  if (f === 1) return x.slice()
  const n = Math.floor(x.length / f)
  const out = new Float32Array(n)
  const scale = 1 / f
  for (let i = 0, p = 0; i < n; i++) {
    let s = 0
    for (let j = 0; j < f; j++) s += x[p++]
    out[i] = s * scale
  }
  return out
}

/** Linear-interpolation resampler. Output length = round(length * toRate / fromRate). */
export function resampleLinear(x: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return x.slice()
  const n = Math.round((x.length * toRate) / fromRate)
  const out = new Float32Array(n)
  const step = fromRate / toRate
  const last = x.length - 1
  for (let i = 0; i < n; i++) {
    const pos = i * step
    const i0 = Math.floor(pos)
    if (i0 >= last) {
      out[i] = last >= 0 ? x[last] : 0
    } else {
      const frac = pos - i0
      out[i] = x[i0] + (x[i0 + 1] - x[i0]) * frac
    }
  }
  return out
}

/** Deterministic 32-bit PRNG (mulberry32); returns floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
