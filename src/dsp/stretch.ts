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
 *
 * The work is split in two (#16): `planStretch` makes every decision — one
 * read position per frame, 4 bytes per hop (about 110 KB for ten minutes) —
 * and `synthesizeStretch` is the overlap-add, which needs nothing but the plan
 * and the source and can render any output range on its own. So a deck can
 * hold the (smaller) source and the plan instead of the stretched audio and
 * render it as it plays. `timeStretch` is the two run back to back and gives
 * exactly the samples it always has.
 */
import { hannWindow } from './fft'
import { INT16_BLOCK_SHIFT, type Int16Source } from './pcm16'
import { clamp } from './util'

export interface StretchOptions {
  /** Called with 0..1 as the work proceeds. */
  onProgress?: (fraction: number) => void
}

/**
 * Every decision the stretcher makes, for one span of audio at one ratio. Plain data (structured-cloneable; the
 * positions' buffer is transferable), independent of the channel count: all channels share the same splices.
 */
export interface StretchPlan {
  /** Output duration / input duration. Exactly 1 means a verbatim copy (no frames). */
  ratio: number
  /** Samples between frame centres in the output; a frame is 2 * hop samples long. */
  hop: number
  /** Source frames the plan was made for; a source read through it must be exactly this long. */
  inLength: number
  /** Output frames: Math.round(inLength * ratio). */
  outLength: number
  /**
   * Source sample at the centre of frame k, whose centre in the output is k * hop. NOT monotonic: a frame pinned to a
   * transient can sit a little behind the free frame before it, and frames near either end can point outside the
   * source (those reads count as silence).
   */
  positions: Int32Array
}

/**
 * One channel of the source a plan is read from. A Float32Array is read as is (that path is bit-exact with
 * `timeStretch`); an Int16 source is read as `pcm[i] * scales[i >> INT16_BLOCK_SHIFT]` (see pcm16.ts), at half the
 * memory.
 */
export type StretchSource = Float32Array | Int16Source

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
 *
 * `synthesizeStretch ∘ planStretch`, sample for sample what it was before the split.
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
  // Progress keeps its old shape: deciding the splices is 40% of the work, each channel's overlap-add a share of the rest.
  const onProgress = opts.onProgress
  const plan = planStretch(channels, sampleRate, ratio, onProgress ? { onProgress: (f) => onProgress(0.4 * f) } : {})
  const out: Float32Array[] = []
  for (let c = 0; c < channels.length; c++) {
    const output = new Float32Array(outLength)
    synthesizeStretch(plan, channels[c], 0, outLength, output)
    out.push(output)
    onProgress?.(0.4 + (0.6 * (c + 1)) / channels.length)
  }
  return out
}

/** The plan's hop at a sample rate: ~23 ms hop / ~46 ms window at 44.1 kHz; a power of two so the decimation factor divides it. */
function hopFor(sampleRate: number): number {
  let hop = 256
  while (hop * 2 <= 0.0325 * sampleRate && hop < 8192) hop *= 2
  return hop
}

/**
 * Decides where every frame of the stretched output reads the source: transient detection, pinning and the WSOLA
 * search — everything `timeStretch` does before the overlap-add. Holds a mono mix of the input (and a decimated copy)
 * while it runs and lets them go on return; the plan itself is 4 bytes per hop.
 *
 * `onProgress` gets 0..1 (exactly 1 once, at the end).
 */
export function planStretch(
  channels: readonly Float32Array[],
  sampleRate: number,
  ratio: number,
  opts: StretchOptions = {},
): StretchPlan {
  if (!(ratio > 0) || !Number.isFinite(ratio)) throw new Error(`planStretch: invalid ratio ${ratio}`)
  const n = channels.length > 0 ? channels[0].length : 0
  const outLength = Math.round(n * ratio)
  const hop = hopFor(sampleRate)
  if (ratio === 1 || n === 0 || outLength === 0) {
    opts.onProgress?.(1)
    return { ratio, hop, inLength: n, outLength, positions: new Int32Array(0) }
  }

  const frame = 2 * hop
  const dec = hop / 128
  const hopDec = hop / dec
  const frameDec = 2 * hopDec
  const tolerance = Math.round(TOLERANCE_SEC * sampleRate)
  const pre = Math.round(PROTECT_PRE_SEC * sampleRate)
  const post = Math.round(PROTECT_POST_SEC * sampleRate)

  // Mono mix, zero-padded so no similarity read ever needs a bounds check.
  const pad = (Math.ceil((2 * frame + tolerance) / dec) + 2) * dec
  const mono = new Float32Array((Math.ceil(n / dec) + 1) * dec + 2 * pad)
  const scale = 1 / channels.length
  for (const ch of channels) {
    for (let i = 0; i < n; i++) mono[pad + i] += ch[i] * scale
  }
  // Box-decimated copy: the coarse similarity search runs at ~5.5 kHz.
  const monoDec = new Float32Array(Math.floor(mono.length / dec))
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
    if ((k & 2047) === 2047) opts.onProgress?.(k / frames)
  }
  // The mono mix and its decimated copy (half the size of a stereo record: 80 MB for seven minutes) die with this
  // call, before any caller allocates an output on top of them.
  opts.onProgress?.(1)
  return { ratio, hop, inLength: n, outLength, positions }
}

// The last window used, so a per-sample reader does not pay for a Map lookup on every tap.
let cachedHop = 0
let cachedWindow: Float32Array = new Float32Array(0)
function windowFor(hop: number): Float32Array {
  if (hop !== cachedHop) {
    cachedWindow = hannWindow(2 * hop)
    cachedHop = hop
  }
  return cachedWindow
}

function sourceLength(source: StretchSource): number {
  return source instanceof Float32Array ? source.length : source.pcm.length
}

function checkSource(plan: StretchPlan, source: StretchSource): void {
  // A source of another length would be read at the wrong places without any error; the window the plan was made
  // for and the window the deck holds must be the same samples.
  if (sourceLength(source) !== plan.inLength) {
    throw new Error(`synthesizeStretch: the source has ${sourceLength(source)} frames, the plan was made for ${plan.inLength}`)
  }
}

/**
 * Renders output frames [start, start + count) of one channel of `plan` from `source` into
 * out[outOffset .. outOffset + count). Frames outside [0, plan.outLength) are silence. Any range can be rendered in
 * any order: each output sample depends only on the source and the two frames that cover it.
 *
 * Bit-exact with `timeStretch` on a Float32 source, for every range: the frames are added in the same order, each
 * product rounded into the Float32 output the same way. Allocation-free once the Hann window for `plan.hop` is cached
 * (`hannWindow` keeps one per size; the first call for a size allocates it — an audio thread should make one call,
 * even with count 0, before it runs).
 */
export function synthesizeStretch(
  plan: StretchPlan,
  source: StretchSource,
  start: number,
  count: number,
  out: Float32Array,
  outOffset = 0,
): void {
  checkSource(plan, source)
  // A typed array ignores writes past its end and at fractional indices, so a caller's off-by-one (a quantum written
  // past its scratch buffer, a fractional playhead passed as `start`) would otherwise come out as silent garbage.
  // Comparisons only: nothing is allocated unless the call is wrong.
  if (!Number.isInteger(start) || !Number.isInteger(count) || !Number.isInteger(outOffset)) {
    throw new RangeError('synthesizeStretch: start, count and outOffset must be integers')
  }
  if (count > 0 && (outOffset < 0 || outOffset + count > out.length)) {
    throw new RangeError(`synthesizeStretch: ${count} frames at ${outOffset} do not fit an output of ${out.length}`)
  }
  const hop = plan.hop
  const window = windowFor(hop)
  if (count <= 0) return
  out.fill(0, outOffset, outOffset + count)
  const lo = Math.max(start, 0)
  const hi = Math.min(start + count, plan.outLength)
  if (lo >= hi) return
  const shift = outOffset - start
  const n = plan.inLength

  if (plan.ratio === 1) {
    // Verbatim copy, as timeStretch has always done at ratio 1.
    if (source instanceof Float32Array) out.set(source.subarray(lo, hi), lo + shift)
    else for (let j = lo; j < hi; j++) out[j + shift] = source.pcm[j] * source.scales[j >> INT16_BLOCK_SHIFT]
    return
  }

  const frame = 2 * hop
  const positions = plan.positions
  // Frame k covers output [k*hop - hop, k*hop + hop): the frames touching [lo, hi) are floor(lo/hop) .. ceil(hi/hop).
  const firstFrame = Math.floor(lo / hop)
  const lastFrame = Math.min(positions.length - 1, Math.ceil(hi / hop))
  // Ascending k, like the whole-buffer loop, so each sample sums its two frames in the same order.
  for (let k = firstFrame; k <= lastFrame; k++) {
    const outStart = k * hop - hop
    const inStart = positions[k] - hop
    const from = Math.max(0, lo - outStart, -inStart)
    const to = Math.min(frame, hi - outStart, n - inStart)
    if (from >= to) continue
    // One loop per source type, each in its own function, so V8 keeps both monomorphic.
    if (source instanceof Float32Array) addFrameFloat(out, outStart + shift, source, inStart, window, from, to)
    else addFrameInt16(out, outStart + shift, source.pcm, source.scales, inStart, window, from, to)
  }
}

function addFrameFloat(out: Float32Array, at: number, input: Float32Array, inStart: number, window: Float32Array, from: number, to: number): void {
  for (let i = from; i < to; i++) out[at + i] += input[inStart + i] * window[i]
}

function addFrameInt16(
  out: Float32Array,
  at: number,
  pcm: Int16Array,
  scales: Float32Array,
  inStart: number,
  window: Float32Array,
  from: number,
  to: number,
): void {
  // A frame spans at most a few scale blocks: run each stretch under one scale rather than look it up per sample.
  let i = from
  while (i < to) {
    const block = (inStart + i) >> INT16_BLOCK_SHIFT
    const scale = scales[block]
    const end = Math.min(to, ((block + 1) << INT16_BLOCK_SHIFT) - inStart)
    for (; i < end; i++) out[at + i] += pcm[inStart + i] * scale * window[i]
  }
}

/**
 * One output sample of one channel: the same value `synthesizeStretch` writes at frame `j` (bit-exact, including the
 * Float32 rounding after each frame), for readers that need single taps (an interpolator reading at a fractional
 * position). Allocation-free; no checks beyond the range, so check the source once with `synthesizeStretch` (count 0)
 * when it is loaded.
 */
export function stretchedSample(plan: StretchPlan, source: StretchSource, j: number): number {
  if (j < 0 || j >= plan.outLength) return 0
  return source instanceof Float32Array ? sampleFloat(plan, source, j) : sampleInt16(plan, source.pcm, source.scales, j)
}

// Math.fround in both mirrors the Float32Array store in synthesizeStretch: the sum is rounded after each frame.

function sampleFloat(plan: StretchPlan, input: Float32Array, j: number): number {
  if (plan.ratio === 1) return input[j]
  const hop = plan.hop
  const window = windowFor(hop)
  const positions = plan.positions
  const n = plan.inLength
  const first = Math.floor(j / hop)
  const last = Math.min(positions.length - 1, first + 1)
  let acc = 0
  for (let k = first; k <= last; k++) {
    const i = j - k * hop + hop
    const at = positions[k] - hop + i
    if (at >= 0 && at < n) acc = Math.fround(acc + input[at] * window[i])
  }
  return acc
}

function sampleInt16(plan: StretchPlan, pcm: Int16Array, scales: Float32Array, j: number): number {
  if (plan.ratio === 1) return pcm[j] * scales[j >> INT16_BLOCK_SHIFT]
  const hop = plan.hop
  const window = windowFor(hop)
  const positions = plan.positions
  const n = plan.inLength
  const first = Math.floor(j / hop)
  const last = Math.min(positions.length - 1, first + 1)
  let acc = 0
  for (let k = first; k <= last; k++) {
    const i = j - k * hop + hop
    const at = positions[k] - hop + i
    if (at >= 0 && at < n) acc = Math.fround(acc + pcm[at] * scales[at >> INT16_BLOCK_SHIFT] * window[i])
  }
  return acc
}
