/**
 * The audio-memory budget (issue #16, step 2): one ledger of every buffer of audio the renderer holds, a limit sized
 * from the machine's memory, and admission control for the work that makes new audio.
 *
 * Why a ledger and not just limits on a cache: step 1 measured (benchmarks/memory/2026-12-15-windows.md) that the
 * renderer's worst moments are not what any one cache holds but what happens at once. The peak, 1,698 MB, was
 * Prepare's audition decoding an M4A record while the engine decoded an MP3 for the next deck; the highest point
 * during a blend, 1,689 MB, was two audible decks plus an M4A preparation. Every one of those decodes is Chromium's
 * whole-file `decodeAudioData`, which adds 540–1,110 MB for a ten-minute record for a second or two and cannot be
 * told to use less. So the first rules here are about time, not size:
 *
 * - **One heavy audio job at a time** in the whole renderer: a deck's preparation (decode and stretch), Prepare's
 *   audition decode and an analysis decode queue for one slot, the deck first.
 * - **A platform decode waits for the blend to end** (the issue's "exclusive slot"), unless its record is needed
 *   soon: the outgoing deck goes when the blend ends, and the decoder's spike then lands on one deck, not two.
 * - **Bytes**: what a job will hold is reserved before it starts. If it does not fit, spares are let go first, then
 *   the job waits for audio that will go by itself (a released deck, the outgoing deck of a blend). A deck whose
 *   bytes cannot be freed by waiting is never held back for them: it goes ahead, over the budget, logged and
 *   counted, because a deck that is late is worse than memory that is tight.
 *
 * Chromium's decoder working memory is not in the ledger (nothing in the page can see it). Each platform decode is
 * counted instead (`platformDecodes`), as the issue's "logged fallback exception"; steps 4–5 replace it with a
 * streaming decoder whose memory the ledger can hold.
 *
 * Pure apart from timers: no AudioContext, no DOM, so it is unit-tested like preparedCache.ts. "MB" is 10^6 bytes.
 */
import { INT16_BLOCK } from '@dsp/pcm16'

export const MB = 1_000_000

export type MemoryTier = 'standard' | 'low'

/**
 * Machines with at most this much memory get the low tier. An "8 GB" laptop reports a little under 8 GiB (some is
 * reserved by the firmware and the GPU), so it lands here; a 16 GB one does not.
 */
export const LOW_TIER_MAX_SYSTEM_BYTES = 8 * 1024 ** 3

/**
 * What one preparation holds at once, from the file's facts:
 *
 * 1. **Decode.** For the platform decoder (M4A, FLAC, Ogg, and any MP3 the streaming decoder refused) the whole file
 *    is read into the page, then decoded whole at the context rate, every channel: file bytes + decoded record. WAV
 *    and AIFF (`windowed`, step 4) are read by range in the deck worker and only the span is decoded, at the file's
 *    rate, at most two channels: the decoded window alone (the file's bytes pass through a piece at a time). MP3
 *    (`windowed` and `holdsFile`, step 5) is streamed: the span alone is decoded, at the file's rate, at most two
 *    channels, while the worker holds the whole file: file bytes + decoded window.
 * 2. **Plan** (#16 step 6b; it was the stretch). The worker holds the decoded record (it is handed the whole of it and
 *    cuts the span out), the planner's mono mix of the span and its decimated copy (dropped when the plan is made,
 *    see `planStretch`), then the deck source: the span as Int16 (`int16PcmBytes`) and the plan (4 bytes per hop).
 *    No stretched audio is ever made: the deck synthesises it as it plays.
 *
 * The peak is the larger of the two stages. Chromium's own working memory during a platform decode is NOT included
 * (see the module comment). In the decode helper (step 4b) none of this is in the app renderer except the deck
 * source that comes back (`outputBytes`); the rest is the estimate for the in-renderer fallback.
 */
export interface PreparationEstimateInput {
  /** Size of the audio file. */
  fileBytes: number
  /** Length of the record; unknown before its first decode (then a ten-minute record is assumed). */
  durationSec?: number
  /** Rate the record is decoded at: the context rate for the platform decoder, the file's rate for WAV, AIFF and streamed MP3. */
  decodedRate: number
  /** Channels of the file (the decode holds them all); the stretch keeps at most two. */
  channels: number
  /** Where the span to stretch starts in the record, seconds (the play's start less the lead-in). */
  spanStartSec: number
  /** Output duration / input duration (record tempo / session tempo). */
  ratio: number
  /**
   * Where the span ends in the record, seconds: the window end of step 3 and the lead-out. Undefined (or Infinity):
   * at the end of the audio.
   */
  spanEndSec?: number
  /**
   * Step 4: only the span is decoded (WAV and AIFF, read by range in the deck worker), at most two channels, and the
   * file is never held (its bytes are decoded a piece at a time as they arrive). The decoded window is then the
   * stretcher's input as it is. Also step 5's streaming decoder (MP3), which decodes only the span too, at most two
   * channels, but holds the whole file while it does (see `holdsFile`).
   */
  windowed?: boolean
  /**
   * With `windowed`: the whole file is read into the page and handed to the worker, which holds it until the decode
   * ends (the streaming decoder, #16 step 5; it does not read by range yet). Without `windowed` the file is always
   * counted.
   */
  holdsFile?: boolean
  /**
   * The deck's rate (the context's) when it differs from `decodedRate`: the decoded span is converted to it before the
   * stretch (`atDeckRate`, 0.1.3), so the stretcher's input and the deck source are at this rate, and for a moment
   * the decoded audio and its converted span are held together.
   */
  deckRate?: number
}

export interface PreparationEstimate {
  decodedBytes: number
  /** File bytes + decoded record. */
  decodeStageBytes: number
  /** Decoded record + the larger of the planner's mono copies and the deck source. */
  stretchStageBytes: number
  /** The deck source that is left at the end, Int16 window and plan: what the deck will hold. */
  outputBytes: number
  peakBytes: number
}

const F32 = 4
const I16 = 2
/** Assumed for a record whose length is not known yet: the reference crate's ten minutes. */
const UNKNOWN_DURATION_SEC = 600
/** The planner's mono mix of the span and its decimated copy (1/8 of it), Float32. */
const PLANNING_BYTES_PER_FRAME = F32 * 1.125
/** The stretch plan's hop at 44.1–48 kHz (stretch.ts `hopFor`); one Int32 per hop. Higher rates have longer hops. */
const PLAN_HOP = 1024
/** Frames per Int16 scale; one Float32 each. */
const SCALE_BLOCK = INT16_BLOCK

/** Bytes of a deck source: `frames` source frames of `channels` (at most 2) as Int16, their scales, and the plan. */
export function deckSourceEstimateBytes(frames: number, channels: number, ratio: number): number {
  if (!(frames > 0)) return 0
  const outFrames = Math.round(frames * ratio)
  return frames * Math.min(2, channels) * I16 + Math.ceil(frames / SCALE_BLOCK) * F32 + (Math.ceil(outFrames / PLAN_HOP) + 1) * 4
}

/** What the planner holds next to its input for a span of `frames` (the in-renderer fallback resizes to it). */
export function planningBytes(frames: number): number {
  return Math.ceil(frames * PLANNING_BYTES_PER_FRAME)
}

export function estimatePreparationBytes(input: PreparationEstimateInput): PreparationEstimate {
  const rate = input.decodedRate > 0 ? input.decodedRate : 48000
  const channels = Math.max(1, Math.round(input.channels) || 2)
  const durationSec = input.durationSec !== undefined && input.durationSec > 0 ? input.durationSec : UNKNOWN_DURATION_SEC
  const frames = Math.ceil(durationSec * rate)
  const spanStart = Math.min(frames, Math.max(0, Math.floor(input.spanStartSec * rate)))
  const spanEnd = input.spanEndSec !== undefined && Number.isFinite(input.spanEndSec) ? Math.min(frames, Math.max(spanStart, Math.ceil(input.spanEndSec * rate))) : frames
  const spanFrames = spanEnd - spanStart
  // A windowed decode (WAV/AIFF by range, or the streaming decoder) decodes the span and at most two channels; the
  // others decode the whole record, every channel.
  const decodedBytes = input.windowed ? spanFrames * Math.min(2, channels) * F32 : frames * channels * F32
  const ratio = input.ratio > 0 && Number.isFinite(input.ratio) ? input.ratio : 1
  // Converted to the deck's rate before the stretch: the span at that rate, held next to the decoded audio.
  const converts = input.deckRate !== undefined && input.deckRate > 0 && input.deckRate !== rate
  const deckSpanFrames = converts ? Math.ceil((spanFrames * (input.deckRate as number)) / rate) : spanFrames
  const convertedBytes = converts ? deckSpanFrames * Math.min(2, channels) * F32 : 0
  const outputBytes = deckSourceEstimateBytes(deckSpanFrames, channels, ratio)
  const decodeStageBytes = (input.windowed && !input.holdsFile ? 0 : Math.max(0, input.fileBytes)) + decodedBytes + convertedBytes
  const stretchStageBytes = (converts ? convertedBytes : decodedBytes) + Math.max(planningBytes(deckSpanFrames), outputBytes)
  return { decodedBytes, decodeStageBytes, stretchStageBytes, outputBytes, peakBytes: Math.max(decodeStageBytes, stretchStageBytes) }
}

/**
 * The reference record of step 1's crate at its worst: ten minutes, decoded at a 48 kHz context, from the Preprime
 * Break at 1:30 to its window end (step 3: the end of the mix-out at 6:45 plus the late runway of 128 beats, about a
 * minute at 128 BPM, and the lead-out beat), from 128 to 126 BPM.
 */
export const REFERENCE_PREPARATION: PreparationEstimateInput = {
  fileBytes: 106 * MB,
  durationSec: 600,
  decodedRate: 48000,
  channels: 2,
  spanStartSec: 90,
  spanEndSec: 466,
  ratio: 128 / 126,
}

/**
 * D: the largest deck measured on the reference crate since decks hold an Int16 source window and a stretch plan
 * (#16 step 6b, benchmarks/memory/2026-12-15-windows-step6b-after.md): 73 MB, rounded up to 80 MB. (Step 1 measured
 * 199 MB of stretched Float32 to the end of the audio; step 3's window end brought that to 147 MB.)
 */
export const REFERENCE_DECK_BYTES = 80 * MB

/**
 * P: what one preparation brings into the app renderer. It runs in the decode helper (step 4b), which hands back
 * only the deck source, so P is the reference deck source itself (~73 MB); the decode, the planner and Chromium's
 * working memory are in the helper's process. (The in-renderer fallback, used only when no helper can start, holds
 * the whole `peakBytes` and goes over the budget, logged.)
 */
export const REFERENCE_PREPARATION_BYTES = estimatePreparationBytes(REFERENCE_PREPARATION).outputBytes

/**
 * A: what Prepare's audition holds for the reference record (#16 step 6b): the whole record as stereo Int16 on its
 * worklet and a mono Int16 copy for the waveform, at 48 kHz (173 MB; it was a 230 MB Float32 AudioBuffer, with the
 * decoded record next to it while it was copied).
 */
export const REFERENCE_AUDITION_BYTES = 600 * 48000 * 3 * I16

/** Bytes Prepare's audition keeps for a record of `frames` frames: the stereo Int16, its mono copy and their scales. */
export function auditionBytesFor(frames: number, channels: number): number {
  return frames * (channels + 1) * I16 + Math.ceil(frames / SCALE_BLOCK) * F32 * 2
}

/**
 * The limit, from the issue's formula with measured sizes:
 *
 * - low tier: 2·D + A + P. The two decks of a set, Prepare's audition and one preparation; no spare kept for a
 *   reroll back (MixEngine lets every spare go on this tier).
 * - standard tier: 2·D + max(D, A) + P. One more deck's worth for the next record's deck (or a spare kept for a
 *   reroll back), or for Prepare's audition opened during a set (step 1's worst case), whichever is larger.
 *
 * Why the low tier holds the audition (#16 step 6c): with step 6b's decks its old 2·D + P (233 MB) left no room for
 * A, and Prepare's audition must not go over the budget while a set plays (`mayExceed`), so it never loaded during a
 * set on an 8 GB machine: a regression from v0.1.1 for a DJ preparing the next records on a cue output. The renderer
 * target (peak ≤ 700 MB) has the room: the renderer's other memory (~150 MB measured) on top of 405 MB is ~555 MB.
 * With A > D the two tiers now have the same limit (405 MB); they differ in the spare, which the low tier never
 * keeps, so a reroll back there prepares the record again instead of holding a third deck's worth for it.
 * (827 and 1,058 MB with step 1's Float32 decks and an in-renderer preparation.)
 */
export function limitFor(tier: MemoryTier): number {
  const deck = REFERENCE_DECK_BYTES
  const preparation = REFERENCE_PREPARATION_BYTES
  return tier === 'low' ? 2 * deck + REFERENCE_AUDITION_BYTES + preparation : 2 * deck + Math.max(deck, REFERENCE_AUDITION_BYTES) + preparation
}

export interface AudioMemoryBudget {
  tier: MemoryTier
  limitBytes: number
  /** Installed memory as the main process read it (`os.totalmem()`); null when it is not known. */
  systemMemoryBytes: number | null
  /** The tier was forced (SELECTOR_MEMORY_TIER, for tests and measurements), not chosen from the machine. */
  forced: boolean
}

/** The tier and limit for a machine. Unknown memory gets the standard tier: the tier is a saving, not a safety net. */
export function budgetFor(systemMemoryBytes: number | null | undefined, forceTier?: MemoryTier | null): AudioMemoryBudget {
  const known = typeof systemMemoryBytes === 'number' && systemMemoryBytes > 0 ? systemMemoryBytes : null
  const tier: MemoryTier = forceTier ?? (known !== null && known <= LOW_TIER_MAX_SYSTEM_BYTES ? 'low' : 'standard')
  return { tier, limitBytes: limitFor(tier), systemMemoryBytes: known, forced: !!forceTier }
}

// --- the ledger -----------------------------------------------------------------------------------------------

/**
 * - deck: audio on the AudioWorklet (scheduled, playing, or released and not handed back yet)
 * - ready: a stretched record a play is waiting for, not on a deck yet
 * - spare: a stretched record no play waits for, kept so a reroll back is instant
 * - preparing: what a preparation in flight holds (reserved from its estimate, then its actual sizes)
 * - audition: Prepare's decode and its copy of the record
 * - analysis: an analysis decode, and the decoded record kept for grid nudges
 */
export type LedgerKind = 'deck' | 'ready' | 'spare' | 'preparing' | 'audition' | 'analysis'
export const LEDGER_KINDS: readonly LedgerKind[] = ['deck', 'ready', 'spare', 'preparing', 'audition', 'analysis']

export interface LedgerEntry {
  id: string
  kind: LedgerKind
  bytes: number
  recordId?: string
  /** The record's title, for the log. */
  title?: string
}

/** Who asks to start heavy work; the deck goes first. */
export type AdmissionPriority = 'deck' | 'audition' | 'analysis'
const PRIORITY_RANK: Record<AdmissionPriority, number> = { deck: 0, audition: 1, analysis: 2 }

/** What a request was held back by. */
export type WaitReason = 'slot' | 'blend' | 'memory'

/**
 * Why the ledger went over its limit. `allowed`: the load that took it over was let go over by its caller's
 * `mayExceed` (an analysis of a record larger than the whole budget, with no set playing: on the low tier a ten-minute
 * record is), which is the policy working. Otherwise something went over that should have waited or did not fit.
 */
export interface OverBudgetCause {
  allowed: boolean
}

export interface AdmissionRequest {
  /** Reserved when admitted; the caller resizes and releases it afterwards. Bytes 0 reserves nothing. */
  entry: LedgerEntry
  priority: AdmissionPriority
  /** Goes through Chromium's whole-file decoder: also waits for a blend to end, and is counted in `platformDecodes`. */
  platformDecode: boolean
  signal?: AbortSignal
  /** Needed soon: waits only for the slot, never for a blend or for bytes (asked again on every check). */
  urgent?: () => boolean
  /**
   * Whether waiting can free `shortfall` bytes (audio that goes by itself: a deck being released, the outgoing deck
   * of a blend). When it cannot, a deck goes ahead over the budget at once; Prepare and the analysis go too if
   * `mayExceed` says so, else they keep waiting. Without it, the ledger's own guess: only decks on a worklet go by
   * themselves (a set moves on), so waiting can free at most what they hold. (Prepare's audition and the analysis
   * do not pass one: before this default, "waiting can free it" was assumed for them, and a record that did not fit
   * with no set playing, such as an hour-long mix on the low tier, waited forever.)
   */
  canFreeBytes?: (shortfall: number) => boolean
  /**
   * Prepare and the analysis: whether they too may go over the budget when waiting cannot free the room (asked on
   * every check). Prepare may when no set is playing: the decks loaded ahead of Start are not worth more than the
   * record the human is preparing. A deck always may.
   */
  mayExceed?: () => boolean
  /** Told when the request starts or stops waiting (`null` once admitted), for a screen that wants to say so. */
  onWait?: (reason: WaitReason | null) => void
  /**
   * Prepare's audition: once admitted, it gives the slot back when a deck needed soon asks for it. Called at most
   * once per admission, when a deck whose `urgent` says so waits for the slot this request holds; the holder then
   * stops its work, calls `done()` (and releases what it reserved) and asks again, behind the deck. A set's deck
   * always wins over Prepare (#16): without this the deck waited for the audition's whole decode (2–5 s for a
   * ten-minute M4A), which is enough to make it miss its lock-in when the next record was changed late.
   */
  onPreempt?: () => void
}

export interface Admission {
  waitedMs: number
  /** Everything it waited for, in the order first met. Empty when admitted at once. */
  reasons: WaitReason[]
  /** Admitted although the reservation did not fit (see `canFreeBytes`). */
  overBudget: boolean
  /** Gives the slot back. The entry stays: release or resize it separately. Safe to call more than once. */
  done(): void
}

export interface AudioMemorySnapshot {
  tier: MemoryTier
  limitBytes: number
  systemMemoryBytes: number | null
  forced: boolean
  usedBytes: number
  peakBytes: number
  byKind: Record<LedgerKind, number>
  entries: LedgerEntry[]
  /** Who holds the slot now, and how many requests wait for it or for memory. */
  slot: { priority: AdmissionPriority; title?: string } | null
  waiting: number
  stats: {
    admissions: number
    /** Admissions that had to wait at all, their total and longest wait. */
    waits: number
    totalWaitMs: number
    longestWaitMs: number
    /** Spares and caches let go to make room. */
    evictions: number
    /** Times the ledger went over its limit (a deck admitted over budget, or audio that grew past its reservation). */
    overBudget: number
    /** Preparations and decodes that went through Chromium's whole-file decoder, whose memory the ledger cannot see. */
    platformDecodes: number
    /** Times a deck needed soon took the slot back from Prepare's audition (`onPreempt`). */
    preemptions: number
  }
}

/** Something that can let go of audio to make room (spares, the analysis' kept record). Returns the bytes it freed. */
export type RoomMaker = (shortfall: number) => number

interface Waiter {
  request: AdmissionRequest
  seq: number
  since: number
  reasons: WaitReason[]
  lastReason: WaitReason | null
  resolve(admission: Admission): void
  reject(error: unknown): void
  onAbort?: () => void
}

/** Who holds the heavy-audio slot; `token` tells its own `done()` from a later holder's. */
interface SlotHolder {
  priority: AdmissionPriority
  title?: string
  token: object
  onPreempt?: () => void
  preempted: boolean
}

/** How often waiting requests are checked again: blends end and plays come close without any ledger event. */
export const ADMISSION_POLL_MS = 100

const abortError = (): Error => new DOMException('Cancelled while waiting for audio memory.', 'AbortError')

export interface LedgerOptions {
  now?: () => number
  /** Replaces setInterval for the poll (tests drive it by hand). */
  schedulePoll?: (tick: () => void) => () => void
}

export class AudioMemoryLedger {
  private budgetValue: AudioMemoryBudget
  private readonly entries = new Map<string, LedgerEntry>()
  private used = 0
  private peak = 0
  private readonly waiters: Waiter[] = []
  private seq = 0
  private slotHolder: SlotHolder | null = null
  private readonly roomMakers = new Set<RoomMaker>()
  private readonly blendSources = new Set<() => boolean>()
  private readonly logListeners = new Set<(line: string) => void>()
  private readonly overListeners = new Set<(snapshot: AudioMemorySnapshot, cause: OverBudgetCause) => void>()
  /** Set while a grant that `mayExceed` allowed over the limit is being added (see `OverBudgetCause`). */
  private allowing = false
  private stopPoll: (() => void) | null = null
  private pumping = false
  private readonly now: () => number
  private readonly schedulePoll: (tick: () => void) => () => void
  private readonly stats: AudioMemorySnapshot['stats'] = { admissions: 0, waits: 0, totalWaitMs: 0, longestWaitMs: 0, evictions: 0, overBudget: 0, platformDecodes: 0, preemptions: 0 }
  /** Above the limit right now; an excursion is counted once, when it starts. */
  private over = false
  /**
   * The excursion now under way was started by a load `mayExceed` allowed over (see `OverBudgetCause`), and nothing
   * else has grown the ledger since. Anything that adds to it while it is still over is then told to the listeners as
   * a new, not-allowed excursion: an allowed analysis must not hide a load that should have waited.
   */
  private overOnlyAllowed = false
  /** What the ledger held at its last change while over the limit (what "grown since" is measured against). */
  private overLevel = 0

  constructor(budget: AudioMemoryBudget = budgetFor(null), options: LedgerOptions = {}) {
    this.budgetValue = budget
    this.now = options.now ?? (() => performance.now())
    this.schedulePoll =
      options.schedulePoll ??
      ((tick) => {
        const timer = setInterval(tick, ADMISSION_POLL_MS)
        return () => clearInterval(timer)
      })
  }

  get budget(): AudioMemoryBudget {
    return this.budgetValue
  }

  /** A new budget (the app info arrived, or a test forces the tier). Waiting requests are checked against it at once. */
  setBudget(budget: AudioMemoryBudget): void {
    this.budgetValue = budget
    this.noteLevel()
    this.pump()
  }

  get usedBytes(): number {
    return this.used
  }

  get peakBytes(): number {
    return this.peak
  }

  get limitBytes(): number {
    return this.budgetValue.limitBytes
  }

  /** Whether `bytes` more would still be within the limit. */
  fits(bytes: number): boolean {
    return this.used + Math.max(0, bytes) <= this.budgetValue.limitBytes
  }

  has(id: string): boolean {
    return this.entries.has(id)
  }

  bytesOf(id: string): number {
    return this.entries.get(id)?.bytes ?? 0
  }

  /** Everything held as `kind` (only called while requests wait, so a walk over the few entries is fine). */
  bytesOfKind(kind: LedgerKind): number {
    let bytes = 0
    for (const entry of this.entries.values()) if (entry.kind === kind) bytes += entry.bytes
    return bytes
  }

  /** Records audio that exists (whether or not it fits: it is there). Replaces an entry with the same id. */
  add(entry: LedgerEntry): void {
    const previous = this.entries.get(entry.id)
    const bytes = Math.max(0, Math.round(entry.bytes))
    this.entries.set(entry.id, { ...entry, bytes })
    this.used += bytes - (previous?.bytes ?? 0)
    this.noteLevel()
    if (previous && bytes < previous.bytes) this.pump()
  }

  /** The entry's actual size, once known (a reservation becomes what was really made). */
  resize(id: string, bytes: number): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.add({ ...entry, bytes })
  }

  /** The same audio in another role (a ready deck that no play waits for any more is a spare). */
  setKind(id: string, kind: LedgerKind): void {
    const entry = this.entries.get(id)
    if (entry && entry.kind !== kind) this.entries.set(id, { ...entry, kind })
  }

  release(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.used -= entry.bytes
    this.noteLevel()
    this.pump()
  }

  /** Releases every entry whose id starts with `prefix` (an engine that is disposed). */
  releaseAll(prefix: string): void {
    for (const id of [...this.entries.keys()]) if (id.startsWith(prefix)) this.release(id)
  }

  /** Counts a spare or cache let go to make room; the caller says so in the log. */
  noteEviction(): void {
    this.stats.evictions += 1
  }

  addRoomMaker(maker: RoomMaker): () => void {
    this.roomMakers.add(maker)
    return () => this.roomMakers.delete(maker)
  }

  /** Something that knows whether a blend is playing (the engine). Any source saying so holds platform decodes back. */
  addBlendSource(source: () => boolean): () => void {
    this.blendSources.add(source)
    return () => this.blendSources.delete(source)
  }

  /** Plain-language lines for the session log: every wait, eviction and over-budget admission. */
  onLog(listener: (line: string) => void): () => void {
    this.logListeners.add(listener)
    return () => this.logListeners.delete(listener)
  }

  /** Told each time the ledger goes over its limit (once per excursion), with what it held at that moment and why. */
  onOverBudget(listener: (snapshot: AudioMemorySnapshot, cause: OverBudgetCause) => void): () => void {
    this.overListeners.add(listener)
    return () => this.overListeners.delete(listener)
  }

  /**
   * Counts a platform decode the admission did not know about: a file the streaming decoder refused, which then
   * went to Chromium's whole-file decoder inside a slot admitted as a streaming decode (logged by the caller).
   */
  countPlatformDecode(): void {
    this.stats.platformDecodes += 1
  }

  log(line: string): void {
    for (const listener of [...this.logListeners]) {
      try {
        listener(line)
      } catch (error) {
        console.error('[memory] log listener failed', error)
      }
    }
  }

  /** True while any blend source says a blend is playing. */
  blending(): boolean {
    for (const source of this.blendSources) {
      try {
        if (source()) return true
      } catch {
        /* a source that fails says nothing */
      }
    }
    return false
  }

  /**
   * Waits for the slot (and, for a platform decode, for the blend to end; and for room), then reserves the entry.
   * Rejects with an AbortError if the signal fires first. Requests are admitted in order: deck first, then
   * Prepare, then analysis, first come first served within each; a request that cannot go holds those behind it.
   */
  admit(request: AdmissionRequest): Promise<Admission> {
    if (request.signal?.aborted) return Promise.reject(abortError())
    return new Promise<Admission>((resolve, reject) => {
      const waiter: Waiter = { request, seq: this.seq++, since: this.now(), reasons: [], lastReason: null, resolve, reject }
      if (request.signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter)
          if (index < 0) return
          this.waiters.splice(index, 1)
          request.onWait?.(null)
          reject(abortError())
          this.pump()
        }
        request.signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.waiters.push(waiter)
      this.waiters.sort((a, b) => PRIORITY_RANK[a.request.priority] - PRIORITY_RANK[b.request.priority] || a.seq - b.seq)
      this.pump()
    })
  }

  snapshot(): AudioMemorySnapshot {
    const byKind = Object.fromEntries(LEDGER_KINDS.map((kind) => [kind, 0])) as Record<LedgerKind, number>
    for (const entry of this.entries.values()) byKind[entry.kind] += entry.bytes
    const { tier, limitBytes, systemMemoryBytes, forced } = this.budgetValue
    return {
      tier,
      limitBytes,
      systemMemoryBytes,
      forced,
      usedBytes: this.used,
      peakBytes: this.peak,
      byKind,
      entries: [...this.entries.values()].map((entry) => ({ ...entry })),
      slot: this.slotHolder ? { priority: this.slotHolder.priority, ...(this.slotHolder.title ? { title: this.slotHolder.title } : {}) } : null,
      waiting: this.waiters.length,
      stats: { ...this.stats },
    }
  }

  /** Forgets the peak and the counters (Diagnostics' "this session" starts again). Entries are kept. */
  resetPeak(): void {
    this.peak = this.used
    this.over = this.used > this.budgetValue.limitBytes
    this.overOnlyAllowed = false
    this.overLevel = this.used
    for (const key of Object.keys(this.stats) as (keyof AudioMemorySnapshot['stats'])[]) this.stats[key] = 0
  }

  // --- internals ----------------------------------------------------------------------------------------------

  private noteLevel(): void {
    if (this.used > this.peak) this.peak = this.used
    const over = this.used > this.budgetValue.limitBytes
    const grew = this.used > this.overLevel
    const started = over && (!this.over || (this.overOnlyAllowed && !this.allowing && grew))
    this.over = over
    if (!over) this.overOnlyAllowed = false
    if (over) this.overLevel = this.used
    if (!started) return
    this.overOnlyAllowed = this.allowing
    this.stats.overBudget += 1
    if (this.overListeners.size === 0) return
    const snapshot = this.snapshot()
    const cause: OverBudgetCause = { allowed: this.allowing }
    for (const listener of [...this.overListeners]) {
      try {
        listener(snapshot, cause)
      } catch (error) {
        console.error('[memory] over-budget listener failed', error)
      }
    }
  }

  /** Admits every request at the head of the queue that can go now. */
  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.waiters.length > 0) {
        const waiter = this.waiters[0]
        const verdict = this.verdict(waiter)
        if (verdict.go === false) {
          if (!waiter.reasons.includes(verdict.reason)) waiter.reasons.push(verdict.reason)
          if (waiter.lastReason !== verdict.reason) {
            waiter.lastReason = verdict.reason
            waiter.request.onWait?.(verdict.reason)
          }
          break
        }
        this.waiters.shift()
        this.grant(waiter, verdict.overBudget)
      }
    } finally {
      this.pumping = false
    }
    if (this.waiters.length > 0 && !this.stopPoll) this.stopPoll = this.schedulePoll(() => this.pump())
    else if (this.waiters.length === 0 && this.stopPoll) {
      this.stopPoll()
      this.stopPoll = null
    }
  }

  private verdict(waiter: Waiter): { go: true; overBudget: boolean } | { go: false; reason: WaitReason } {
    const { request } = waiter
    const urgent = request.urgent?.() === true
    if (this.slotHolder) {
      if (urgent && request.priority === 'deck') this.preempt(this.slotHolder, request)
      return { go: false, reason: 'slot' }
    }
    if (request.platformDecode && !urgent && this.blending()) return { go: false, reason: 'blend' }
    const bytes = Math.max(0, request.entry.bytes)
    if (this.fits(bytes)) return { go: true, overBudget: false }
    // Spares and caches first: they are only kept while there is room for them.
    for (const maker of [...this.roomMakers]) {
      const shortfall = this.used + bytes - this.budgetValue.limitBytes
      if (shortfall <= 0) break
      try {
        maker(shortfall)
      } catch (error) {
        console.error('[memory] could not make room', error)
      }
    }
    if (this.fits(bytes)) return { go: true, overBudget: false }
    const shortfall = this.used + bytes - this.budgetValue.limitBytes
    const canFree = request.canFreeBytes ? request.canFreeBytes(shortfall) : this.bytesOfKind('deck') >= shortfall
    if ((urgent || !canFree) && (request.priority === 'deck' || request.mayExceed?.() === true)) return { go: true, overBudget: true }
    return { go: false, reason: 'memory' }
  }

  /**
   * Asks the slot's holder to give it back for a deck needed soon (see `AdmissionRequest.onPreempt`). Only a holder of
   * lower priority that offers to; once per admission. Called back outside the pump: the holder's `done()` pumps.
   */
  private preempt(holder: SlotHolder, request: AdmissionRequest): void {
    if (holder.preempted || !holder.onPreempt || PRIORITY_RANK[holder.priority] <= PRIORITY_RANK[request.priority]) return
    holder.preempted = true
    this.stats.preemptions += 1
    const onPreempt = holder.onPreempt
    this.log(
      `${holder.priority === 'audition' ? "Prepare's audition" : 'The analysis'}${holder.title ? ` of "${holder.title}"` : ''} stopped loading so that "${request.entry.title ?? 'the next record'}" loads first: the set needs it soon. It loads again afterwards.`,
    )
    queueMicrotask(() => {
      try {
        onPreempt()
      } catch (error) {
        console.error('[memory] could not take the slot back', error)
      }
    })
  }

  private grant(waiter: Waiter, overBudget: boolean): void {
    const { request } = waiter
    if (waiter.onAbort) request.signal?.removeEventListener('abort', waiter.onAbort)
    const token = {}
    this.slotHolder = {
      priority: request.priority,
      ...(request.entry.title ? { title: request.entry.title } : {}),
      token,
      ...(request.onPreempt ? { onPreempt: request.onPreempt } : {}),
      preempted: false,
    }
    // A load its caller allowed over the limit (`mayExceed`: an analysis with no set playing) is policy, not a fault;
    // a deck that goes over is still reported as one.
    this.allowing = overBudget && request.priority !== 'deck'
    try {
      if (request.entry.bytes > 0) this.add(request.entry)
    } finally {
      this.allowing = false
    }
    const waitedMs = waiter.reasons.length > 0 ? Math.max(0, this.now() - waiter.since) : 0
    this.stats.admissions += 1
    if (request.platformDecode) this.stats.platformDecodes += 1
    if (waiter.reasons.length > 0) {
      this.stats.waits += 1
      this.stats.totalWaitMs += waitedMs
      this.stats.longestWaitMs = Math.max(this.stats.longestWaitMs, waitedMs)
      request.onWait?.(null)
    }
    let released = false
    waiter.resolve({
      waitedMs,
      reasons: [...waiter.reasons],
      overBudget,
      done: () => {
        if (released) return
        released = true
        if (this.slotHolder?.token === token) this.slotHolder = null
        this.pump()
      },
    })
  }
}

/** "1.4 s" */
export const secondsText = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
/** "1,058 MB" */
export const megabytesText = (bytes: number): string => `${Math.round(bytes / MB).toLocaleString('en-US')} MB`

/** What a wait was for, in the session log's words. */
export function waitedForText(reasons: readonly WaitReason[]): string {
  const parts = reasons.map((reason) =>
    reason === 'blend' ? 'the transition to finish' : reason === 'slot' ? 'another record to finish loading' : 'memory',
  )
  return parts.length === 0 ? 'nothing' : parts.join(', then ')
}
