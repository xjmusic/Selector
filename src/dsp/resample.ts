/**
 * Sample-rate conversion of a deck's audio to the device rate, at the quality of Chromium's own decoder (#23, owner's
 * decision for 0.1.3).
 *
 * Until 0.1.3 every MP3 deck was decoded by Chromium's `decodeAudioData` at the device rate, which converts with
 * Blink's SincResampler. WAV and AIFF decks, and MP3 decks once they are streamed at the file's own rate, were
 * converted while playing by the deck's 4-point interpolator instead, which on a 44.1 kHz file at a 48 kHz device
 * loses 0.4 dB at 10 kHz, 2 dB at 16 kHz and 3 dB at 18 kHz, with distortion only 8–11 dB below the signal up there.
 * This converts once, while the deck is prepared, with the same kind of filter as Chromium: a 32-tap windowed sinc
 * (Blackman), its cutoff at 0.9 of the lower of the two Nyquist frequencies: an exact kernel for each phase when the
 * rates have few (44.1 → 48 kHz: 160), else kernels for 512 fractions of a sample interpolated linearly.
 *
 * Output frame k of the record is the input read at k × inRate / outRate: the timeline in seconds does not move
 * (Chromium's converter has no delay either, measured by scripts/verify-decode.mjs). Each output frame depends only on
 * the 32 input frames around it, computed the same way wherever a window starts, so converting a window gives
 * exactly the frames of converting the whole record that it holds.
 */

/** Taps of the filter: input frames each output frame is made of. */
export const RESAMPLE_TAPS = 32
const HALF = RESAMPLE_TAPS / 2
/** Kernels tabulated per input frame; a fraction between two is interpolated. */
const FRACTIONS = 512
/** Chromium's SincResampler: the cutoff a little below Nyquist, against aliasing at the very top. */
const CUTOFF = 0.9

const kernels = new Map<number, Float32Array>()
/** At most this many exact kernels, one per phase (44.1 → 48 kHz has 160); more phases interpolate the table. */
const MAX_PHASES = 4096

/** The filter's tap at distance `d` (input frames) from the output's position, for a cutoff `scale`. */
function tap(d: number, scale: number): number {
  const x = (d + HALF) / RESAMPLE_TAPS
  const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x)
  return window * (d === 0 ? scale : Math.sin(Math.PI * scale * d) / (Math.PI * d))
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))

/**
 * Exact kernels for every phase of a conversion whose rates are whole numbers with few phases (outRate / gcd): row p
 * for the output at fraction p / phases past an input frame. Null when there are too many phases.
 */
function phaseKernels(inRate: number, outRate: number, scale: number): { table: Float32Array; phases: number } | null {
  if (!Number.isInteger(inRate) || !Number.isInteger(outRate)) return null
  const phases = outRate / gcd(inRate, outRate)
  if (phases > MAX_PHASES) return null
  const table = new Float32Array(phases * RESAMPLE_TAPS)
  for (let p = 0; p < phases; p++) for (let t = 0; t < RESAMPLE_TAPS; t++) table[p * RESAMPLE_TAPS + t] = tap(t - HALF + 1 - p / phases, scale)
  return { table, phases }
}

/**
 * Kernels for one cutoff (a fraction of the input's Nyquist): FRACTIONS + 1 rows of RESAMPLE_TAPS, row f for the
 * output at fraction f / FRACTIONS past input frame i, tap t applied to input frame i − HALF + 1 + t.
 */
function kernelsFor(scale: number): Float32Array {
  const cached = kernels.get(scale)
  if (cached) return cached
  const table = new Float32Array((FRACTIONS + 1) * RESAMPLE_TAPS)
  for (let f = 0; f <= FRACTIONS; f++) {
    const fraction = f / FRACTIONS
    // Distance of the tap's input frame from the output's position, in input frames: from −15 − fraction to 16 − fraction.
    for (let t = 0; t < RESAMPLE_TAPS; t++) table[f * RESAMPLE_TAPS + t] = tap(t - HALF + 1 - fraction, scale)
  }
  kernels.set(scale, table)
  return table
}

export interface RateWindow {
  /** One or two channels: record frames [startFrame, startFrame + length). */
  channels: Float32Array[]
  sampleRate: number
  /** Record frame of the first frame held (0 for a whole record). */
  startFrame: number
  /** Frames in the whole record. */
  totalFrames: number
}

/** Frames of a record of `frames` frames at `inRate` once converted to `outRate`. */
export function convertedFrames(frames: number, inRate: number, outRate: number): number {
  return Math.floor((frames * outRate) / inRate)
}

/**
 * Converts `audio` to `outRate`. The input is not changed; the output is new arrays. Frames past either end of the
 * record are silence; frames past the ends of a window that is not the whole record are not known, so the output
 * holds only the frames whose 32 taps all fall inside the window or outside the record.
 */
export function resampleWindow(audio: RateWindow, outRate: number): RateWindow {
  const inRate = audio.sampleRate
  if (inRate === outRate) return audio
  if (!(inRate > 0 && outRate > 0)) throw new Error(`resampleWindow: invalid rates ${inRate} → ${outRate}`)
  const held = audio.channels.length > 0 ? Math.min(...audio.channels.map((c) => c.length)) : 0
  const first = audio.startFrame
  const last = first + held // one past
  const total = audio.totalFrames
  const outTotal = convertedFrames(total, inRate, outRate)
  // Input frame and fraction of output frame k, in exact integer arithmetic (k × inRate stays far below 2^53).
  const base = (k: number): number => Math.floor((k * inRate) / outRate)
  // The taps of output k read input frames base(k) − HALF + 1 … base(k) + HALF.
  const knownFrom = (k: number): boolean => first === 0 || base(k) - HALF + 1 >= first
  const knownTo = (k: number): boolean => last >= total || base(k) + HALF < last
  let kStart = Math.max(0, Math.floor((first * outRate) / inRate) - 1)
  while (kStart < outTotal && !knownFrom(kStart)) kStart++
  let kEnd = Math.min(outTotal, Math.ceil((last * outRate) / inRate) + 1)
  while (kEnd > kStart && !knownTo(kEnd - 1)) kEnd--
  const frames = Math.max(0, kEnd - kStart)
  const scale = CUTOFF * Math.min(1, outRate / inRate)
  // The usual rates (44.1 ↔ 48 kHz and their multiples) have few phases: an exact kernel each, nothing to blend.
  const exact = phaseKernels(inRate, outRate, scale)
  const table = exact ? exact.table : kernelsFor(scale)
  let kernel: Float32Array = new Float32Array(RESAMPLE_TAPS)
  let at = 0
  const out = audio.channels.slice(0, 2).map(() => new Float32Array(frames))
  const left = audio.channels[0]
  const right = audio.channels.length > 1 ? audio.channels[1] : null
  const outLeft = out[0]
  const outRight = out.length > 1 ? out[1] : null
  // Input frame i and remainder (k × inRate − i × outRate) of output frame k. With whole-number rates they are stepped
  // exactly, without a division per frame (which cost about 40% of the time); otherwise computed for each frame.
  let i = Math.floor((kStart * inRate) / outRate)
  let remainder = kStart * inRate - i * outRate
  const unit = exact ? outRate / exact.phases : 1
  for (let j = 0; j < frames; j++) {
    if (j > 0) {
      if (exact) {
        remainder += inRate
        while (remainder >= outRate) {
          remainder -= outRate
          i++
        }
      } else {
        const scaled = (kStart + j) * inRate
        i = Math.floor(scaled / outRate)
        remainder = scaled - i * outRate
      }
    }
    if (exact) {
      kernel = table
      // The phase: the remainder is a whole multiple of `unit` (the rates' greatest common divisor).
      at = (remainder / unit) * RESAMPLE_TAPS
    } else {
      const position = (remainder / outRate) * FRACTIONS
      const f = Math.floor(position)
      const w = position - f
      const a = f * RESAMPLE_TAPS
      const b = a + RESAMPLE_TAPS
      for (let t = 0; t < RESAMPLE_TAPS; t++) kernel[t] = table[a + t] + w * (table[b + t] - table[a + t])
      at = 0
    }
    const from = i - HALF + 1
    // Taps outside the window are outside the record (silence): `knownFrom` and `knownTo` saw to that.
    const lo = Math.max(0, first - from)
    const hi = Math.min(RESAMPLE_TAPS, last - from)
    const offset = from - first
    if (lo === 0 && hi === RESAMPLE_TAPS) {
      // Every tap inside: unrolled by four, both channels per tap (the kernel is read once). The same sums, in the
      // same order, for a frame whatever window it is converted in.
      let l0 = 0
      let l1 = 0
      let r0 = 0
      let r1 = 0
      for (let t = 0; t < RESAMPLE_TAPS; t += 4) {
        const k0 = kernel[at + t]
        const k1 = kernel[at + t + 1]
        const k2 = kernel[at + t + 2]
        const k3 = kernel[at + t + 3]
        const p = offset + t
        l0 += k0 * left[p] + k2 * left[p + 2]
        l1 += k1 * left[p + 1] + k3 * left[p + 3]
        if (right) {
          r0 += k0 * right[p] + k2 * right[p + 2]
          r1 += k1 * right[p + 1] + k3 * right[p + 3]
        }
      }
      outLeft[j] = l0 + l1
      if (outRight) outRight[j] = r0 + r1
      continue
    }
    let l = 0
    let r = 0
    for (let t = lo; t < hi; t++) {
      l += kernel[at + t] * left[offset + t]
      if (right) r += kernel[at + t] * right[offset + t]
    }
    outLeft[j] = l
    if (outRight) outRight[j] = r
  }
  return { channels: out, sampleRate: outRate, startFrame: kStart, totalFrames: outTotal }
}
