/**
 * What a deck holds (#16, step 6b): the record's playable window as it was decoded (the *source*, Int16 by default)
 * and the stretch plan that turns it into the session tempo — not the stretched audio itself. The stretched record
 * exists only virtually: frame j of it is `synthesizeStretch(plan, source, j, 1)`, and its length is
 * `plan.outLength`, exactly the length `timeStretch` gave the stretched buffer before, so every piece of scheduling
 * arithmetic (`start`, the nominal position, slip, loops) is unchanged.
 *
 * Why: a ten-minute window was 135–199 MB of stretched Float32. As Int16 source plus a plan it is half that
 * (int16PcmBytes) plus ~4 bytes per hop for the plan (about 110 KB for ten minutes).
 *
 * Two formats behind one interface:
 * - 'int16': `pcm[c][i] * scales[i >> INT16_BLOCK_SHIFT]` (pcm16.ts). What the app plays.
 * - 'float32': the decoded Float32 window. Bit-exact with the stretched buffer the deck used to hold (the null-test
 *   reference, and a fallback); with an identity plan (`stretchedDeckSource`) it *is* that old buffer.
 *
 * Plain data: structured-cloneable, every array transferable (`deckSourceBuffers`), so it crosses from the decode
 * helper to the app window to the deck worklet without a copy.
 */
import { INT16_BLOCK_SHIFT, int16PcmBytes, quantizeToInt16, type Int16Source } from './pcm16'
import { planStretch, synthesizeStretch, type StretchOptions, type StretchPlan, type StretchSource } from './stretch'

export type DeckSourceFormat = 'int16' | 'float32'

export type DeckSource =
  | {
      format: 'int16'
      /** One or two channels of the source window, all `plan.inLength` long. */
      pcm: Int16Array[]
      /** One scale per INT16_BLOCK frames, shared by the channels (pcm16.ts). */
      scales: Float32Array
      plan: StretchPlan
    }
  | {
      format: 'float32'
      pcm: Float32Array[]
      plan: StretchPlan
    }

/** Frames of the stretched record the source stands for: what a deck's timeline is as long as. */
export function deckSourceFrames(source: DeckSource): number {
  return source.plan.outLength
}

/** Bytes the source holds: its samples, its scales and its plan. */
export function deckSourceBytes(source: DeckSource): number {
  let bytes = source.plan.positions.byteLength
  for (const channel of source.pcm) bytes += channel.byteLength
  if (source.format === 'int16') bytes += source.scales.byteLength
  return bytes
}

/** Distinct, non-empty buffers behind the source, for a transfer list (two channels may share one buffer). */
export function deckSourceBuffers(source: DeckSource): ArrayBuffer[] {
  const views: ArrayBufferView[] = [...source.pcm, source.plan.positions]
  if (source.format === 'int16') views.push(source.scales)
  return [...new Set(views.map((view) => view.buffer))].filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer && buffer.byteLength > 0)
}

/** The typed arrays of a source, for freeing them (discard.ts takes views). */
export function deckSourceArrays(source: DeckSource): ArrayBufferView[] {
  const views: ArrayBufferView[] = [...source.pcm, source.plan.positions]
  if (source.format === 'int16') views.push(source.scales)
  return views
}

/** True when an array of the source has been transferred away (it reads as empty). */
export function isDeckSourceDetached(source: DeckSource): boolean {
  if (source.pcm.length === 0) return true
  if (source.pcm.some((channel) => channel.length !== source.plan.inLength)) return true
  // A plan that stretches has a position per hop; none left means its buffer went elsewhere.
  if (source.plan.ratio !== 1 && source.plan.outLength > 0 && source.plan.positions.length === 0) return true
  return source.format === 'int16' && source.scales.length === 0 && source.plan.inLength > 0
}

/** A copy of its own (for a second play of the same record, which must not detach the first one's arrays). */
export function cloneDeckSource(source: DeckSource): DeckSource {
  const plan: StretchPlan = { ...source.plan, positions: source.plan.positions.slice() }
  if (source.format === 'int16') return { format: 'int16', pcm: source.pcm.map((c) => c.slice()), scales: source.scales.slice(), plan }
  return { format: 'float32', pcm: source.pcm.map((c) => c.slice()), plan }
}

/**
 * A deck source for a window about to be stretched by `ratio`: the plan (made from the Float32 window, exactly as
 * `timeStretch` makes it) and the window itself, quantised to Int16 unless `format` is 'float32'. The Float32
 * `channels` are only read: a caller that owns them can free them afterwards (the Int16 source is a copy; the
 * Float32 one is `channels` themselves).
 */
export function buildDeckSource(
  channels: readonly Float32Array[],
  sampleRate: number,
  ratio: number,
  format: DeckSourceFormat = 'int16',
  opts: StretchOptions = {},
): DeckSource {
  if (channels.length === 0) throw new Error('buildDeckSource: no channels')
  const kept = channels.slice(0, 2)
  const plan = planStretch(kept, sampleRate, ratio, opts)
  if (format === 'float32') return { format: 'float32', pcm: [...kept], plan }
  const { pcm, scales } = quantizeToInt16(kept)
  return { format: 'int16', pcm, scales, plan }
}

/** The plan of a verbatim read: output frame j is source frame j. */
export function identityPlan(frames: number, hop = 1024): StretchPlan {
  return { ratio: 1, hop, inLength: frames, outLength: frames, positions: new Int32Array(0) }
}

/**
 * The deck source of audio that is already at the session tempo (a stretched buffer, the way decks were before
 * step 6b; or a record auditioned as it is). Read through it, a deck plays exactly what it played from the buffer.
 */
export function stretchedDeckSource(channels: readonly Float32Array[]): DeckSource {
  if (channels.length === 0) throw new Error('stretchedDeckSource: no channels')
  const kept = channels.slice(0, 2)
  const frames = Math.min(...kept.map((c) => c.length))
  return { format: 'float32', pcm: kept.map((c) => (c.length === frames ? c : c.subarray(0, frames))), plan: identityPlan(frames) }
}

/** Int16 audio played as it is (ratio 1): the audition's copy of a record. */
export function int16DeckSource(pcm: Int16Array[], scales: Float32Array): DeckSource {
  if (pcm.length === 0) throw new Error('int16DeckSource: no channels')
  return { format: 'int16', pcm: pcm.slice(0, 2), scales, plan: identityPlan(pcm[0].length) }
}

/** The `StretchSource` of each channel, as `synthesizeStretch` reads it. */
export function stretchSources(source: DeckSource): StretchSource[] {
  if (source.format === 'float32') return [...source.pcm]
  return source.pcm.map((pcm): Int16Source => ({ pcm, scales: source.scales }))
}

/** The whole stretched record, one Float32Array per channel: what the deck plays. For tests, checks and tools. */
export function renderDeckSource(source: DeckSource, start = 0, count = source.plan.outLength - start): Float32Array[] {
  return stretchSources(source).map((channel) => {
    const out = new Float32Array(Math.max(0, count))
    synthesizeStretch(source.plan, channel, start, Math.max(0, count), out)
    return out
  })
}

/** log2 of the frames in one cached block of the stretched record. */
const BLOCK_SHIFT = 8
const BLOCK = 1 << BLOCK_SHIFT
const BLOCK_MASK = BLOCK - 1
/**
 * Blocks cached. A deck reads with at most two heads at once (the main one, and the tail of a jump fading out), and
 * a 4-point read near a block edge needs two blocks per head; two more keep a head that wanders back and forth
 * (a scratch) from evicting the block it is about to need again.
 */
const SLOTS = 6
const EMPTY = -0x7fffffff

/**
 * Random access to the stretched record of a `DeckSource`, for the deck's 4-point interpolator, allocation-free once
 * constructed: frames are synthesised a block of 256 at a time (`synthesizeStretch`) into a small cache, never one
 * tap at a time (a single tap costs as much as a hundred cached reads).
 *
 * Every value it returns is the value `synthesizeStretch` gives that frame, so reading a Float32 source through it is
 * bit-exact with reading the stretched buffer `timeStretch` made.
 */
export class StretchedReader {
  /** Frames of the stretched record; reads outside [0, length) are silence. */
  length = 0
  private plan: StretchPlan = identityPlan(0)
  private sources: StretchSource[] = []
  private mono = true
  // Verbatim sources (ratio 1) are read straight from the arrays: no cache needed.
  private directF: Float32Array[] = []
  private directI: Int16Array[] = []
  private directScales: Float32Array = new Float32Array(0)
  private direct: 'no' | 'float' | 'int16' = 'no'
  private readonly cacheL = new Float32Array(SLOTS * BLOCK)
  private readonly cacheR = new Float32Array(SLOTS * BLOCK)
  private readonly keys = new Int32Array(SLOTS).fill(EMPTY)
  private readonly used = new Float64Array(SLOTS)
  private clock = 0
  private hint = 0
  /** Left and right of the last `readHermite`. */
  l = 0
  r = 0

  /** Holds `source` (not a copy). Not for the audio thread's `process`: it may allocate the Hann window once. */
  load(source: DeckSource | null): void {
    this.keys.fill(EMPTY)
    this.used.fill(0)
    this.clock = 0
    this.hint = 0
    if (!source || source.pcm.length === 0) {
      this.length = 0
      this.sources = []
      this.direct = 'no'
      this.directF = []
      this.directI = []
      return
    }
    this.plan = source.plan
    this.sources = stretchSources(source)
    this.mono = this.sources.length < 2
    // Check the source against its plan, and cache the Hann window, here rather than on the audio thread's first read.
    for (const channel of this.sources) synthesizeStretch(this.plan, channel, 0, 0, this.cacheL)
    this.length = this.plan.outLength
    if (this.plan.ratio !== 1) this.direct = 'no'
    else if (source.format === 'float32') {
      this.direct = 'float'
      this.directF = source.pcm
    } else {
      this.direct = 'int16'
      this.directI = source.pcm
      this.directScales = source.scales
    }
  }

  /** Index into the caches of stretched frame `j` (0 <= j < length), synthesising its block if it is not there. */
  private locate(j: number): number {
    const block = j >> BLOCK_SHIFT
    let slot = this.hint
    if (this.keys[slot] !== block) {
      slot = -1
      for (let s = 0; s < SLOTS; s++) {
        if (this.keys[s] === block) {
          slot = s
          break
        }
      }
      if (slot < 0) slot = this.fill(block)
      this.hint = slot
    }
    this.used[slot] = ++this.clock
    return (slot << BLOCK_SHIFT) + (j & BLOCK_MASK)
  }

  private fill(block: number): number {
    // Least recently used slot.
    let slot = 0
    for (let s = 1; s < SLOTS; s++) if (this.used[s] < this.used[slot]) slot = s
    const start = block << BLOCK_SHIFT
    const offset = slot << BLOCK_SHIFT
    synthesizeStretch(this.plan, this.sources[0], start, BLOCK, this.cacheL, offset)
    if (!this.mono) synthesizeStretch(this.plan, this.sources[1], start, BLOCK, this.cacheR, offset)
    this.keys[slot] = block
    return slot
  }

  /** Left channel (or the only one) of stretched frame `j`, which must be inside [0, length). */
  private left(j: number): number {
    if (this.direct === 'float') return this.directF[0][j]
    if (this.direct === 'int16') return this.directI[0][j] * this.directScales[j >> INT16_BLOCK_SHIFT]
    return this.cacheL[this.locate(j)]
  }

  /** Both channels of frame `j` (inside [0, length)) into `l` and `r`. */
  private frame(j: number): void {
    if (this.direct === 'float') {
      this.l = this.directF[0][j]
      this.r = this.mono ? this.l : this.directF[1][j]
    } else if (this.direct === 'int16') {
      const scale = this.directScales[j >> INT16_BLOCK_SHIFT]
      // Rounded to Float32 as synthesizeStretch's output array rounds it, so both ways of reading agree.
      this.l = Math.fround(this.directI[0][j] * scale)
      this.r = this.mono ? this.l : Math.fround(this.directI[1][j] * scale)
    } else {
      const at = this.locate(j)
      this.l = this.cacheL[at]
      this.r = this.mono ? this.l : this.cacheR[at]
    }
  }

  /** Frame `j` of the left channel, silence outside the record. For tests and tools. */
  sample(j: number): number {
    if (j < 0 || j >= this.length) return 0
    return this.direct === 'int16' ? Math.fround(this.left(j)) : this.left(j)
  }

  /**
   * 4-point, 3rd-order Hermite (Catmull-Rom) read at `pos` into `l` and `r`; frames outside the record are silence.
   * The arithmetic is the deck's interpolator of v0.1.1 term for term, per channel, so the result is bit-identical.
   */
  readHermite(pos: number): void {
    const length = this.length
    const i = Math.floor(pos)
    const t = pos - i
    if (t === 0) {
      if (i >= 0 && i < length) this.frame(i)
      else this.l = this.r = 0
      return
    }
    if (i < -2 || i >= length) {
      this.l = this.r = 0
      return
    }
    let l0 = 0
    let r0 = 0
    let l1 = 0
    let r1 = 0
    let l2 = 0
    let r2 = 0
    let l3 = 0
    let r3 = 0
    if (i >= 1) {
      this.frame(i - 1)
      l0 = this.l
      r0 = this.r
    }
    if (i >= 0) {
      this.frame(i)
      l1 = this.l
      r1 = this.r
    }
    if (i + 1 < length && i + 1 >= 0) {
      this.frame(i + 1)
      l2 = this.l
      r2 = this.r
    }
    if (i + 2 < length && i + 2 >= 0) {
      this.frame(i + 2)
      l3 = this.l
      r3 = this.r
    }
    this.l = hermite(l0, l1, l2, l3, t)
    this.r = hermite(r0, r1, r2, r3, t)
  }
}

function hermite(y0: number, y1: number, y2: number, y3: number, t: number): number {
  const c1 = 0.5 * (y2 - y0)
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2)
  return ((c3 * t + c2) * t + c1) * t + y1
}
