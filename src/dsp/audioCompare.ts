/**
 * Objective comparisons of two renders of the same audio, for judging a change to the audio path without listening
 * (#16 step 6b: nobody on the team can hear the difference, so these are the gates). Used by unit tests and by the
 * app's smoke checks on real renders through the deck worklet.
 *
 * - `countMismatches`: samples whose bits differ (the null test: must be 0 where two paths claim to be identical).
 * - `compareSnr`: signal-to-error ratio overall and for the worst 1-second window that has music in it.
 * - `bestLag`: the shift (in samples) at which the test best lines up with the reference (must be 0: a deck that is
 *   late or early by even one sample against the old path would have shifted the whole mix).
 * - `countDiscontinuities`: frames where the test jumps much more than the reference does from one sample to the next
 *   (a block, page or index error in the reader shows up as a step the reference does not have).
 */

/** Samples (over all channels) whose Float32 bits differ, plus any difference in length. */
export function countMismatches(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  let count = Math.abs(a.length - b.length)
  for (let c = 0; c < Math.min(a.length, b.length); c++) {
    const x = a[c]
    const y = b[c]
    count += Math.abs(x.length - y.length)
    const n = Math.min(x.length, y.length)
    for (let i = 0; i < n; i++) if (!Object.is(x[i], y[i])) count++
  }
  return count
}

export interface SnrResult {
  /** 10·log10(signal energy / error energy) over everything; Infinity when the two are identical. */
  overall: number
  /** The same for the worst 1-second window whose mean power is above -40 dBFS (silence is not judged). */
  worstSecond: number
  /** Start (seconds) of that window; NaN when no window has music in it. */
  worstSecondAt: number
}

/** SNR of `test` against `reference`, over all channels (the shorter length of each pair). */
export function compareSnr(reference: readonly Float32Array[], test: readonly Float32Array[], sampleRate: number): SnrResult {
  const window = Math.max(1, Math.round(sampleRate))
  let signal = 0
  let error = 0
  let worst = Number.POSITIVE_INFINITY
  let worstAt = Number.NaN
  const length = Math.min(...reference.map((r, c) => Math.min(r.length, test[c]?.length ?? 0)))
  for (let from = 0; from < length; from += window) {
    const to = Math.min(length, from + window)
    let s = 0
    let e = 0
    for (let c = 0; c < reference.length; c++) {
      const r = reference[c]
      const t = test[c]
      for (let i = from; i < to; i++) {
        s += r[i] * r[i]
        const d = t[i] - r[i]
        e += d * d
      }
    }
    signal += s
    error += e
    if (s / ((to - from) * reference.length) > 1e-4) {
      const db = e > 0 ? 10 * Math.log10(s / e) : Number.POSITIVE_INFINITY
      if (db < worst || Number.isNaN(worstAt)) {
        worst = db
        worstAt = from / sampleRate
      }
    }
  }
  return { overall: error > 0 ? 10 * Math.log10(signal / error) : Number.POSITIVE_INFINITY, worstSecond: worst, worstSecondAt: worstAt }
}

/**
 * The lag (test relative to reference, samples, within ±`maxLag`) that maximises their normalised cross-correlation
 * over [from, to) of channel 0; 0 means aligned. Positive: the test is late.
 */
export function bestLag(reference: Float32Array, test: Float32Array, maxLag = 64, from = 0, to = Math.min(reference.length, test.length)): number {
  let best = 0
  let bestScore = Number.NEGATIVE_INFINITY
  const lo = Math.max(from, maxLag)
  const hi = Math.min(to, reference.length - maxLag, test.length - maxLag)
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0
    let tt = 0
    for (let i = lo; i < hi; i++) {
      const t = test[i + lag]
      dot += reference[i] * t
      tt += t * t
    }
    const score = tt > 0 ? dot / Math.sqrt(tt) : Number.NEGATIVE_INFINITY
    // Strictly greater: ties go to the smaller |lag| visited first only if it scores higher, so 0 must win outright.
    if (score > bestScore || (score === bestScore && Math.abs(lag) < Math.abs(best))) {
      bestScore = score
      best = lag
    }
  }
  return best
}

/**
 * Frames where the test's sample-to-sample step exceeds the reference's step at the same frame by more than
 * `threshold` (default 1e-3, -60 dBFS: about 30 times the step an Int16 rounding error can add, and far below the
 * step a misplaced block of music makes). Counted over all channels.
 */
export function countDiscontinuities(reference: readonly Float32Array[], test: readonly Float32Array[], threshold = 1e-3): { count: number; first: number } {
  let count = 0
  let first = -1
  for (let c = 0; c < reference.length; c++) {
    const r = reference[c]
    const t = test[c]
    const n = Math.min(r.length, t.length)
    for (let i = 1; i < n; i++) {
      const dt = Math.abs(t[i] - t[i - 1])
      const dr = Math.abs(r[i] - r[i - 1])
      if (dt > dr + threshold) {
        count++
        if (first < 0 || i < first) first = i
      }
    }
  }
  return { count, first }
}
