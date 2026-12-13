/**
 * Pitch-preserving time-stretch (README 9a): transient-locked WSOLA.
 *
 * The output is an overlap-add of Hann-windowed input frames. Frame k is
 * centred at output sample k * hop and *should* read the input around
 * k * hop / ratio; WSOLA lets it read a few ms either side of that, wherever
 * the waveform best continues the previous frame, so sustained sounds are
 * spliced in phase. Because every frame is aimed at its own absolute target
 * there is no cumulative drift.
 *
 * The twist: detected transients (kicks, claps, hats) are never searched.
 * Every frame that touches a transient is pinned so the transient lands on
 * exactly round(n * ratio), and consecutive pinned frames are verbatim copies
 * of the input, so the attack is neither smeared nor doubled. Frames in
 * between may not reach into a transient at all, which keeps splices off the
 * kicks. All channels share one set of splice decisions, so the stereo image
 * is untouched.
 */
import { hannWindow } from './fft'
import { clamp } from './util'

export interface StretchOptions {
  /** Called with 0..1 as the work proceeds. */
  onProgress?: (fraction: number) => void
}

/** How far a free frame may stray from its ideal read position, seconds. */
const TOLERANCE_SEC = 0.012
/** Verbatim zone kept around each transient, seconds before / after its onset. */
const PROTECT_PRE_SEC = 0.004
const PROTECT_POST_SEC = 0.012
/** Extra room between two protected transients so the frames between them can still search. */
const SPACING_SLACK_SEC = 0.006

/**
 * Finds attack positions (samples) in a mono signal: places where short-term
 * energy, either full-band or of the differentiated signal (which favours
 * hats and clicks over bass), jumps well above the preceding 20 ms. Transients
 * closer than `minSpacing` samples to a stronger one are dropped.
 */
export function detectTransients(mono: Float32Array, sampleRate: number, minSpacing: number): Int32Array {
  const hop = Math.max(8, Math.round(sampleRate * 0.0015))
  const blocks = Math.floor(mono.length / hop)
  if (blocks < 4) return new Int32Array(0)
  const plain = new Float64Array(blocks)
  const diff = new Float64Array(blocks)
  let plainTotal = 0
  let diffTotal = 0
  let prev = 0
  for (let b = 0, p = 0; b < blocks; b++) {
    let sp = 0
    let sd = 0
    for (let i = 0; i < hop; i++, p++) {
      const x = mono[p]
      const d = x - prev
      prev = x
      sp += x * x
      sd += d * d
    }
    plain[b] = sp
    diff[b] = sd
    plainTotal += sp
    diffTotal += sd
  }
  if (plainTotal <= 0) return new Int32Array(0)
  const plainMean = plainTotal / blocks
  const diffMean = diffTotal / blocks || 1

  const trail = Math.max(2, Math.round((0.02 * sampleRate) / hop))
  const strength = new Float32Array(blocks)
  const RISE = 3
  let plainTrail = 0
  let diffTrail = 0
  for (let b = 0; b < blocks - 1; b++) {
    // Trailing sums cover blocks [b - trail, b).
    if (b > 0) {
      plainTrail += plain[b - 1]
      diffTrail += diff[b - 1]
    }
    if (b > trail) {
      plainTrail -= plain[b - 1 - trail]
      diffTrail -= diff[b - 1 - trail]
    }
    const span = Math.min(b, trail) || 1
    const pBefore = plainTrail / span
    const dBefore = diffTrail / span
    const pNow = 0.5 * (plain[b] + plain[b + 1])
    const dNow = 0.5 * (diff[b] + diff[b + 1])
    let s = 0
    // The absolute floor stops a whisper after silence from counting as a hit.
    if (pNow > RISE * pBefore + 0.02 * plainMean) s = (pNow - pBefore) / plainMean
    if (dNow > RISE * dBefore + 0.02 * diffMean) s = Math.max(s, (dNow - dBefore) / diffMean)
    strength[b] = s
  }

  // Strongest first, so a kick always wins over a ghost note next to it.
  const candidates: number[] = []
  for (let b = 0; b < blocks; b++) if (strength[b] > 0) candidates.push(b)
  candidates.sort((a, b) => strength[b] - strength[a] || a - b)
  const reach = Math.max(1, Math.ceil(minSpacing / hop))
  const taken = new Uint8Array(blocks)
  const chosen: number[] = []
  for (const b of candidates) {
    if (taken[b]) continue
    chosen.push(b)
    const lo = Math.max(0, b - reach)
    const hi = Math.min(blocks - 1, b + reach)
    for (let i = lo; i <= hi; i++) taken[i] = 1
  }
  chosen.sort((a, b) => a - b)

  const out = new Int32Array(chosen.length)
  for (let c = 0; c < chosen.length; c++) {
    // `strength` peaks while the attack is anywhere in blocks b..b+1 (it looks one
    // block ahead), so pin down the first loud sample in that neighbourhood.
    const b = chosen[c]
    const from = Math.max(0, (b - 1) * hop)
    const to = Math.min(mono.length, (b + 2) * hop)
    let top = 0
    for (let i = from; i < to; i++) {
      const a = mono[i] < 0 ? -mono[i] : mono[i]
      if (a > top) top = a
    }
    let at = b * hop
    const threshold = top * 0.5
    for (let i = from; i < to; i++) {
      const a = mono[i] < 0 ? -mono[i] : mono[i]
      if (a >= threshold) {
        at = i
        break
      }
    }
    out[c] = at
  }
  return out
}

/**
 * Time-stretches `channels` by `ratio` = output duration / input duration
 * (= source BPM / target BPM) without changing pitch.
 * Output length is exactly Math.round(inputLength * ratio).
 */
export function timeStretch(
  channels: readonly Float32Array[],
  sampleRate: number,
  ratio: number,
  opts: StretchOptions = {},
): Float32Array[] {
  if (!(ratio > 0) || !Number.isFinite(ratio)) throw new Error(`timeStretch: invalid ratio ${ratio}`)
  const n = channels.length > 0 ? channels[0].length : 0
  const outLength = Math.round(n * ratio)
  if (ratio === 1 || n === 0 || outLength === 0) {
    opts.onProgress?.(1)
    return channels.map((ch) => (ratio === 1 ? ch.slice() : new Float32Array(outLength)))
  }

  // ~23 ms hop / ~46 ms window at 44.1 kHz; power of two so the decimation factor divides it.
  let hop = 256
  while (hop * 2 <= 0.0325 * sampleRate && hop < 8192) hop *= 2
  const frame = 2 * hop
  const dec = hop / 128
  const hopDec = hop / dec
  const frameDec = 2 * hopDec
  const tolerance = Math.round(TOLERANCE_SEC * sampleRate)
  const pre = Math.round(PROTECT_PRE_SEC * sampleRate)
  const post = Math.round(PROTECT_POST_SEC * sampleRate)

  // Mono mix, zero-padded so no similarity read ever needs a bounds check.
  const pad = (Math.ceil((2 * frame + tolerance) / dec) + 2) * dec
  // `let`, not `const`: both working copies are let go before the overlap-add (see there).
  let mono = new Float32Array((Math.ceil(n / dec) + 1) * dec + 2 * pad)
  const scale = 1 / channels.length
  for (const ch of channels) {
    for (let i = 0; i < n; i++) mono[pad + i] += ch[i] * scale
  }
  // Box-decimated copy: the coarse similarity search runs at ~5.5 kHz.
  let monoDec = new Float32Array(Math.floor(mono.length / dec))
  for (let j = 0, p = 0; j < monoDec.length; j++) {
    let s = 0
    for (let d = 0; d < dec; d++) s += mono[p++]
    monoDec[j] = s
  }

  // --- transients and the frames pinned to them ---------------------------
  const frames = Math.ceil(outLength / hop) + 1
  // Spacing is set so two protected zones, each widened by a full frame, cannot
  // collide in the output even when compressing.
  const minSpacing = Math.ceil((pre + post + frame + SPACING_SLACK_SEC * sampleRate) / Math.min(1, ratio))
  const transients = detectTransients(mono.subarray(pad, pad + n), sampleRate, minSpacing)
  const transientOut = new Int32Array(transients.length)
  const NOT_PINNED = -0x40000000
  const pinned = new Int32Array(frames).fill(NOT_PINNED)
  for (let t = 0; t < transients.length; t++) {
    const target = Math.round(transients[t] * ratio)
    transientOut[t] = target
    const first = Math.max(0, Math.ceil((target - pre - hop + 1) / hop))
    const last = Math.min(frames - 1, Math.floor((target + post + hop - 1) / hop))
    for (let k = first; k <= last; k++) {
      // Read position that puts the transient exactly on its target.
      if (pinned[k] === NOT_PINNED) pinned[k] = k * hop - target + transients[t]
    }
  }

  // --- choose a read position per frame ------------------------------------
  const template = new Float32Array(frameDec)
  const positions = new Int32Array(frames)
  let nextTransient = 0
  let previous = 0
  const maxCentre = n + hop
  const minCentre = -hop

  /** Loads the decimated template: what the frame would be if it continued its neighbours verbatim. */
  const loadTemplate = (natural: number, beforePinned: number): number => {
    const a = Math.floor((natural - hop + pad) / dec)
    const b = beforePinned === NOT_PINNED ? a : Math.floor((beforePinned - hop + pad) / dec)
    let energy = 0
    for (let i = 0; i < hopDec; i++) {
      const v = monoDec[a + i]
      template[i] = v
      energy += v * v
    }
    for (let i = hopDec; i < frameDec; i++) {
      const v = monoDec[b + i]
      template[i] = v
      energy += v * v
    }
    return energy
  }

  /** Full-rate normalised correlation of a candidate frame with its neighbours' continuation. */
  const fineScore = (centre: number, natural: number, beforePinned: number): number => {
    const c = centre - hop + pad
    const a = natural - hop + pad
    const b = (beforePinned === NOT_PINNED ? natural : beforePinned) - hop + pad
    let dot = 0
    let energy = 0
    let reference = 0
    for (let i = 0; i < hop; i += 2) {
      const x = mono[c + i]
      const y = mono[a + i]
      dot += x * y
      energy += x * x
      reference += y * y
    }
    for (let i = hop; i < frame; i += 2) {
      const x = mono[c + i]
      const y = mono[b + i]
      dot += x * y
      energy += x * x
      reference += y * y
    }
    const den = Math.sqrt(energy * reference)
    return den > 1e-12 ? dot / den : 0
  }

  for (let k = 0; k < frames; k++) {
    const outCentre = k * hop
    let centre: number
    if (pinned[k] !== NOT_PINNED) {
      centre = pinned[k]
    } else {
      const ideal = Math.round(outCentre / ratio)
      while (nextTransient < transients.length && transientOut[nextTransient] <= outCentre) nextTransient++
      // The frame must not reach into the protected zone of the transients on either side.
      const gapLo = nextTransient > 0 ? transients[nextTransient - 1] + post + hop : minCentre
      const gapHi = nextTransient < transients.length ? transients[nextTransient] - pre - hop : maxCentre
      const lo = Math.max(ideal - tolerance, gapLo, minCentre)
      const hi = Math.min(ideal + tolerance, gapHi, maxCentre)
      const natural = previous + hop
      // If the next frame is pinned, this frame's second half must lead into it:
      // `beforePinned` is where this frame would sit to be that frame's verbatim predecessor.
      const beforePinned = k + 1 < frames && pinned[k + 1] !== NOT_PINNED ? pinned[k + 1] - hop : NOT_PINNED
      if (lo > hi) {
        // No room to search: sit as close to the ideal as the neighbours allow.
        centre = gapLo <= gapHi ? clamp(ideal, gapLo, gapHi) : Math.round((gapLo + gapHi) / 2)
        centre = clamp(centre, minCentre, maxCentre)
      } else if (k === 0) {
        centre = clamp(ideal, lo, hi)
      } else if (beforePinned === NOT_PINNED && natural >= lo && natural <= hi) {
        // Verbatim continuation is a perfect match; nothing can beat it.
        centre = natural
      } else {
        const templateEnergy = loadTemplate(natural, beforePinned)
        let best = clamp(natural, lo, hi)
        if (templateEnergy > 1e-9) {
          const first = Math.floor((lo - hop + pad) / dec)
          const count = Math.floor((hi - lo) / dec) + 1
          let bestScore = -Infinity
          let energy = 0
          for (let i = 0; i < frameDec; i++) energy += monoDec[first + i] * monoDec[first + i]
          for (let c = 0; c < count; c++) {
            const start = first + c
            if (c > 0) {
              const gone = monoDec[start - 1]
              const come = monoDec[start + frameDec - 1]
              energy += come * come - gone * gone
            }
            let dot = 0
            for (let i = 0; i < frameDec; i++) dot += monoDec[start + i] * template[i]
            const candidate = start * dec + hop - pad
            // Mild pull towards the ideal position breaks ties and limits wander.
            const score =
              dot / Math.sqrt((energy > 1e-12 ? energy : 1e-12) * templateEnergy) -
              (0.03 * Math.abs(candidate - ideal)) / tolerance
            if (score > bestScore) {
              bestScore = score
              best = candidate
            }
          }
          best = clamp(best, lo, hi)
          // The coarse search is only accurate to one decimated sample; finish at full rate.
          let fineBest = best
          let fineBestScore = -Infinity
          for (let c = Math.max(lo, best - dec + 1); c <= Math.min(hi, best + dec - 1); c++) {
            const s = fineScore(c, natural, beforePinned)
            if (s > fineBestScore) {
              fineBestScore = s
              fineBest = c
            }
          }
          best = fineBest
        }
        centre = best
      }
    }
    positions[k] = centre
    previous = centre
    if ((k & 2047) === 2047) opts.onProgress?.((0.4 * k) / frames)
  }
  opts.onProgress?.(0.4)

  // The read positions are chosen; the mono mix (half the size of a stereo record: 80 MB for seven minutes) is
  // not read again. The closures above keep it reachable until this function returns, so it is dropped by hand
  // before the outputs are allocated on top of it.
  mono = new Float32Array(0)
  monoDec = mono

  // --- overlap-add, identical splice positions for every channel ----------
  const window = hannWindow(frame)
  const out: Float32Array[] = []
  for (let c = 0; c < channels.length; c++) {
    const input = channels[c]
    const output = new Float32Array(outLength)
    for (let k = 0; k < frames; k++) {
      const outStart = k * hop - hop
      const inStart = positions[k] - hop
      const from = Math.max(0, -outStart, -inStart)
      const to = Math.min(frame, outLength - outStart, n - inStart)
      for (let i = from; i < to; i++) output[outStart + i] += input[inStart + i] * window[i]
    }
    out.push(output)
    opts.onProgress?.(0.4 + (0.6 * (c + 1)) / channels.length)
  }
  return out
}
