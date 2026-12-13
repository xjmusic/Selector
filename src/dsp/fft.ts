/**
 * In-place radix-2 FFT with cached twiddle / bit-reversal tables, plus the
 * windowed real-signal spectrum helper every analysis module builds on.
 */

export type FloatArray = Float32Array | Float64Array

interface FftTables {
  cos: Float64Array
  sin: Float64Array
  rev: Uint32Array
}

const tableCache = new Map<number, FftTables>()
const hannCache = new Map<number, Float32Array>()

function tablesFor(n: number): FftTables {
  let t = tableCache.get(n)
  if (t) return t
  if (n < 2 || (n & (n - 1)) !== 0) throw new Error(`FFT size must be a power of two >= 2, got ${n}`)
  const half = n >> 1
  const cos = new Float64Array(half)
  const sin = new Float64Array(half)
  for (let i = 0; i < half; i++) {
    const a = (2 * Math.PI * i) / n
    cos[i] = Math.cos(a)
    sin[i] = Math.sin(a)
  }
  const rev = new Uint32Array(n)
  const bits = Math.round(Math.log2(n))
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >>> b) & 1) << (bits - 1 - b)
    rev[i] = r >>> 0
  }
  t = { cos, sin, rev }
  tableCache.set(n, t)
  return t
}

/** The one hot loop. Float64-only on purpose: a single array type keeps V8's code monomorphic. */
function transform(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length
  const { cos, sin, rev } = tablesFor(n)
  for (let i = 0; i < n; i++) {
    const j = rev[i]
    if (j > i) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  // First stage has a trivial twiddle (1), so do it without multiplies.
  for (let a = 0; a < n; a += 2) {
    const xr = re[a + 1]
    const xi = im[a + 1]
    re[a + 1] = re[a] - xr
    im[a + 1] = im[a] - xi
    re[a] += xr
    im[a] += xi
  }
  const sign = inverse ? 1 : -1
  for (let size = 4; size <= n; size <<= 1) {
    const half = size >> 1
    const step = (n / size) | 0
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const wr = cos[t]
        const wi = sign * sin[t]
        const a = start + k
        const b = a + half
        const xr = re[b] * wr - im[b] * wi
        const xi = re[b] * wi + im[b] * wr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }
  if (inverse) {
    const s = 1 / n
    for (let i = 0; i < n; i++) {
      re[i] *= s
      im[i] *= s
    }
  }
}

function run(re: FloatArray, im: FloatArray, inverse: boolean): void {
  if (im.length !== re.length) throw new Error('FFT: re and im must have the same length')
  if (re instanceof Float64Array && im instanceof Float64Array) {
    transform(re, im, inverse)
    return
  }
  const r = Float64Array.from(re)
  const i = Float64Array.from(im)
  transform(r, i, inverse)
  re.set(r)
  im.set(i)
}

/** Forward DFT, in place: X[k] = sum x[n] e^{-j 2 pi k n / N}. Float64Array inputs are fastest. */
export function fftInPlace(re: FloatArray, im: FloatArray): void {
  run(re, im, false)
}

/** Inverse DFT, in place, scaled by 1/N so that ifft(fft(x)) == x. */
export function ifftInPlace(re: FloatArray, im: FloatArray): void {
  run(re, im, true)
}

/** Periodic Hann window (sums to a constant at 50 % overlap). Cached; do not mutate. */
export function hannWindow(n: number): Float32Array {
  let w = hannCache.get(n)
  if (!w) {
    w = new Float32Array(n)
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
    hannCache.set(n, w)
  }
  return w
}

/** |X[k]| for k = 0..N/2 into `out` (length >= N/2 + 1). */
export function magnitudes(re: FloatArray, im: FloatArray, out: FloatArray): void {
  const bins = (re.length >> 1) + 1
  for (let k = 0; k < bins; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k])
}

/** |X[k]|^2 for k = 0..N/2 into `out` (length >= N/2 + 1). */
export function powers(re: FloatArray, im: FloatArray, out: FloatArray): void {
  const bins = (re.length >> 1) + 1
  for (let k = 0; k < bins; k++) out[k] = re[k] * re[k] + im[k] * im[k]
}

export const binToHz = (bin: number, fftSize: number, sampleRate: number): number => (bin * sampleRate) / fftSize
export const hzToBin = (hz: number, fftSize: number, sampleRate: number): number => (hz * fftSize) / sampleRate

/**
 * Reusable real-input spectrum analyser. Uses the half-size trick (an N-point
 * real FFT from one N/2-point complex FFT) and owns its scratch buffers, so a
 * long analysis loop costs half the butterflies and allocates nothing per frame.
 */
export class Spectrum {
  readonly size: number
  /** Number of output bins, size / 2 + 1. */
  readonly bins: number
  private readonly zr: Float64Array
  private readonly zi: Float64Array
  private readonly window: Float32Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array

  constructor(size: number) {
    if (size < 4) throw new Error('Spectrum size must be a power of two >= 4')
    const tables = tablesFor(size)
    tablesFor(size >> 1)
    this.size = size
    this.bins = (size >> 1) + 1
    this.zr = new Float64Array(size >> 1)
    this.zi = new Float64Array(size >> 1)
    this.window = hannWindow(size)
    this.cos = tables.cos
    this.sin = tables.sin
  }

  /** Windows signal[offset .. offset+size) and transforms it as z[n] = x[2n] + j x[2n+1]. */
  private load(signal: Float32Array, offset: number): void {
    const { zr, zi, window, size } = this
    const half = size >> 1
    if (offset >= 0 && offset + size <= signal.length) {
      for (let i = 0, p = offset; i < half; i++, p += 2) {
        zr[i] = signal[p] * window[2 * i]
        zi[i] = signal[p + 1] * window[2 * i + 1]
      }
    } else {
      // Frames may hang over either end of the signal; treat the outside as silence.
      for (let i = 0; i < half; i++) {
        const p = offset + 2 * i
        zr[i] = p >= 0 && p < signal.length ? signal[p] * window[2 * i] : 0
        zi[i] = p + 1 >= 0 && p + 1 < signal.length ? signal[p + 1] * window[2 * i + 1] : 0
      }
    }
    transform(zr, zi, false)
  }

  /**
   * Untangles the packed transform: with E/O the spectra of the even/odd
   * samples, Z = E + jO and X[k] = E[k] + e^{-j 2 pi k / N} O[k].
   */
  private unpack(out: FloatArray, squared: boolean): void {
    const { zr, zi, cos, sin } = this
    const half = this.size >> 1
    for (let k = 0; k <= half; k++) {
      const k1 = k === half ? 0 : k
      const k2 = k === 0 || k === half ? 0 : half - k
      const er = 0.5 * (zr[k1] + zr[k2])
      const ei = 0.5 * (zi[k1] - zi[k2])
      const or = 0.5 * (zi[k1] + zi[k2])
      const oi = -0.5 * (zr[k1] - zr[k2])
      const c = k === half ? -1 : cos[k]
      const s = k === half ? 0 : sin[k]
      const xr = er + c * or + s * oi
      const xi = ei + c * oi - s * or
      const p = xr * xr + xi * xi
      out[k] = squared ? p : Math.sqrt(p)
    }
  }

  /** Hann-windowed magnitude spectrum of signal[offset .. offset+size). */
  magnitude(signal: Float32Array, offset: number, out: FloatArray): void {
    this.load(signal, offset)
    this.unpack(out, false)
  }

  /** Hann-windowed power spectrum of signal[offset .. offset+size). */
  power(signal: Float32Array, offset: number, out: FloatArray): void {
    this.load(signal, offset)
    this.unpack(out, true)
  }
}
