/**
 * The DSP of one deck, free of Web Audio types so it can be unit-tested and
 * wrapped by the AudioWorklet (deck.worklet.ts).
 *
 * The deck plays a record already at the session tempo. Since #16 step 6b it
 * does not hold that stretched audio: it holds the source window (Int16) and
 * the stretch plan (a `DeckSource`) and reads the stretched record through a
 * `StretchedReader`, which synthesises it a block at a time. The *buffer*
 * frames below are frames of that virtual stretched record, so nothing about
 * timing changed. `start` pins one buffer frame to one
 * context frame; from then on the *nominal* read position of any context
 * frame is computed from that pin, never accumulated. Every live effect moves
 * the read head away from the nominal position, and releasing it cross-fades
 * back to wherever the nominal position is by then (slip). That is what keeps
 * the automatic mix aligned whatever the human does (README 10).
 */

import { StretchedReader, type DeckSource } from '@dsp/deckSource'

export type DeckEffect = 'none' | 'pitch' | 'brake' | 'scratch' | 'loop'

export interface DeckCoreState {
  loaded: boolean
  /** Inside the scheduled start..stop window (including the fades). */
  playing: boolean
  /** The stop frame has passed and the fade-out is complete. */
  ended: boolean
  effect: DeckEffect
  /** Context frame this snapshot describes (the next frame to be rendered). */
  frame: number
  /** Buffer frame the untouched record would be at. */
  nominalFrame: number
  /** Buffer frame the read head is actually at (differs from nominal while an effect is engaged). */
  positionFrame: number
  /** Read-head speed relative to normal playback; negative while scratching backwards. */
  rate: number
  /** Loop length in beats while a loop roll is engaged. */
  loopBeats: number | null
}

/** Fade applied at start, stop and across every position discontinuity. */
export const DECK_FADE_SEC = 0.005
/** Time a vinyl brake takes to bring the record from full speed to a standstill. */
export const DEFAULT_BRAKE_SEC = 0.7
export const MIN_PITCH_RATE = 0.25
export const MAX_PITCH_RATE = 2
export const LOOP_ROLL_BEATS: readonly number[] = [0.125, 0.25, 0.5, 1, 2, 4]

/** Smoothing of pitch changes: fast enough to feel immediate, slow enough not to click. */
const PITCH_SMOOTH_SEC = 0.01
/** Natural frequency of the platter following the hand while scratching: its inertia. */
const SCRATCH_FOLLOW_HZ = 14
/**
 * Below this speed a held record is faded out, as a stylus on a stopped
 * record produces nothing; without it a stationary read head outputs DC.
 */
const STANDSTILL_RATE = 0.08

export class DeckCore {
  private readonly outputRate: number
  private readonly fadeInc: number
  private readonly fadeFrames: number

  /** The stretched record, read through its plan (allocation-free once constructed). */
  private readonly reader = new StretchedReader()
  private length = 0
  /** Buffer frames per output frame: the resampling ratio folded into the read rate. */
  private step = 1
  private beatFrames = 0

  private startCtx = Number.NaN
  private startBuf = 0
  /**
   * A seek of an audible deck waiting for its moment (`seek`): from context frame `seekAt` on the read head moves to
   * the pin (`seekCtx`, `seekBuf`). Infinity when none is pending, so `process` pays one comparison per frame.
   */
  private seekAt = Number.POSITIVE_INFINITY
  private seekCtx = 0
  private seekBuf = 0
  private stopCtx = Number.POSITIVE_INFINITY
  /** Start/stop envelope, 0..1. */
  private gate = 0
  private ended = false

  private pitchTarget: number | null = null
  private brakeOn = false
  private brakeSec = DEFAULT_BRAKE_SEC
  private scratchOn = false
  private scratchTarget = 0
  private scratchPending = 0
  private loopBeats: number | null = null

  private effect: DeckEffect = 'none'
  /** Set when the effect about to run differs from the one that ran last, so the switch happens on a frame boundary. */
  private effectDirty = false
  private loopStartCtx = 0
  private loopStartPos = 0
  private loopLength = 0
  private loopIteration = 0
  private loopRestart = false

  /** Read head (buffer frames) and its speed (buffer frames per output frame). */
  private pos = 0
  private vel = 1
  private rate = 1
  private mainGain = 1
  /** The read head as it was before the last jump, fading out while the new one fades in. */
  private tailPos = 0
  private tailVel = 0
  private tailGain = 0
  private tailSpeedGain = 1

  private lastFrame = 0

  constructor(outputRate: number) {
    if (!(outputRate > 0)) throw new Error(`DeckCore: invalid output rate ${outputRate}`)
    this.outputRate = outputRate
    this.fadeFrames = Math.max(1, Math.round(DECK_FADE_SEC * outputRate))
    this.fadeInc = 1 / this.fadeFrames
  }

  /**
   * Loads a record (null unloads). `beatFrames` is the length of one beat in buffer frames
   * (the record is read at the session tempo), used by the loop roll.
   * Not for `process`: checking the source against its plan may allocate the stretcher's window once.
   */
  load(source: DeckSource | null, bufferRate: number, beatFrames: number): void {
    if (source && source.pcm.length === 0) throw new Error('DeckCore.load: no channels')
    if (!(bufferRate > 0)) throw new Error(`DeckCore.load: invalid sample rate ${bufferRate}`)
    this.seekAt = Number.POSITIVE_INFINITY
    this.reader.load(source)
    this.length = this.reader.length
    this.step = bufferRate / this.outputRate
    this.beatFrames = beatFrames > 0 ? beatFrames : bufferRate / 2
    this.vel = this.step
    this.ended = false
  }

  /** Pins buffer frame `bufferFrame` (may be fractional) to context frame `contextFrame`. */
  start(contextFrame: number, bufferFrame: number): void {
    this.seekAt = Number.POSITIVE_INFINITY
    this.startCtx = contextFrame
    this.startBuf = bufferFrame
    this.ended = false
  }

  /**
   * `start` for a deck that may be audible (Prepare's audition seeking while it plays): a true cross-fade. The read
   * head keeps playing where it is until one fade before `contextFrame`, then fades out over that fade while the new
   * place fades in, so the new pin is at full level on `contextFrame` exactly (as with `start`) and the level never
   * drops in between. (Until #16 step 6c the old place faded out at once and the new one in only before
   * `contextFrame`: with the audition's 30 ms start-ahead that left about 20 ms of silence at every seek.) A deck that
   * is not sounding just starts. The mix engine never re-pins an audible deck, so it keeps using `start`.
   *
   * Real-time safe: the seek is three numbers that `process` checks with one comparison per frame.
   */
  seek(contextFrame: number, bufferFrame: number): void {
    if (this.gate > 0 && this.length > 0 && Number.isFinite(this.startCtx)) {
      // A later seek before an earlier one's moment replaces it: the place still playing is the one to fade from.
      this.seekCtx = contextFrame
      this.seekBuf = bufferFrame
      this.seekAt = contextFrame - this.fadeFrames
      this.ended = false
      return
    }
    this.start(contextFrame, bufferFrame)
  }

  /** The pending seek's moment has come (frame about to be rendered): cross-fade from the read head to the new pin. */
  private applySeek(): void {
    // `pos` is where the last frame read (the old pin); with no effect engaged the head moves at the plain step.
    if (this.gate > 0) {
      if (this.effect === 'none') this.vel = this.step
      this.jump()
    }
    this.start(this.seekCtx, this.seekBuf)
  }

  /** The deck is silent from `contextFrame` on (the fade-out ends there); null cancels a scheduled stop. */
  stop(contextFrame: number | null): void {
    this.stopCtx = contextFrame === null ? Number.POSITIVE_INFINITY : contextFrame
    if (contextFrame === null) this.ended = false
  }

  /** Fades out starting at the next rendered frame. */
  stopNow(): void {
    this.stopCtx = Math.min(this.stopCtx, this.lastFrame + this.fadeFrames)
  }

  /** Momentary speed change: below 1 dips, above 1 pushes; null releases back to the nominal position. */
  setPitch(rate: number | null): void {
    this.pitchTarget = rate === null || !Number.isFinite(rate) ? null : Math.min(MAX_PITCH_RATE, Math.max(MIN_PITCH_RATE, rate))
    this.effectDirty = true
  }

  /** Vinyl brake: the record slows to a standstill; releasing it drops straight back into the mix. */
  setBrake(on: boolean, brakeSec: number = DEFAULT_BRAKE_SEC): void {
    this.brakeOn = on
    this.brakeSec = brakeSec > 0.02 ? brakeSec : 0.02
    this.effectDirty = true
  }

  scratchStart(): void {
    this.scratchOn = true
    this.scratchPending = 0
    this.effectDirty = true
  }

  /** Moves the hand by `deltaBufferFrames` (negative = backwards); the platter follows with inertia. */
  scratchMove(deltaBufferFrames: number): void {
    if (!this.scratchOn || !Number.isFinite(deltaBufferFrames)) return
    this.scratchPending += deltaBufferFrames
  }

  scratchEnd(): void {
    this.scratchOn = false
    this.effectDirty = true
  }

  /** Repeats `beats` beats starting at the moment it is engaged; null releases. */
  setLoopRoll(beats: number | null): void {
    const next = beats !== null && beats > 0 && Number.isFinite(beats) ? beats : null
    if (next !== null && this.loopBeats !== null && next !== this.loopBeats) this.loopRestart = true
    this.loopBeats = next
    this.effectDirty = true
  }

  nominalAt(contextFrame: number): number {
    return this.startBuf + (contextFrame - this.startCtx) * this.step
  }

  getState(): DeckCoreState {
    const scheduled = Number.isFinite(this.startCtx)
    return {
      loaded: this.length > 0,
      playing: scheduled && this.length > 0 && this.lastFrame >= this.startCtx - this.fadeFrames && !this.ended && this.lastFrame < this.stopCtx,
      ended: this.ended,
      effect: this.effect,
      frame: this.lastFrame,
      nominalFrame: scheduled ? this.nominalAt(this.lastFrame) : 0,
      positionFrame: this.effect === 'none' && scheduled ? this.nominalAt(this.lastFrame) : this.pos,
      rate: this.effect === 'none' ? 1 : this.rate,
      loopBeats: this.effect === 'loop' ? this.loopBeats : null,
    }
  }

  /** The old read head keeps going for one fade while the new one fades in from silence. */
  private jump(): void {
    this.tailPos = this.pos + this.vel
    this.tailVel = this.vel
    this.tailGain = this.mainGain
    this.tailSpeedGain = this.speedGain()
    this.mainGain = 0
  }

  private speedGain(): number {
    if (this.effect !== 'brake' && this.effect !== 'scratch') return 1
    const speed = Math.abs(this.rate) / STANDSTILL_RATE
    return speed < 1 ? speed : 1
  }

  private wantedEffect(): DeckEffect {
    if (this.scratchOn) return 'scratch'
    if (this.brakeOn) return 'brake'
    if (this.loopBeats !== null) return 'loop'
    if (this.pitchTarget !== null) return 'pitch'
    return 'none'
  }

  /** Applies pending control changes at a frame boundary. `frame` is the frame about to be rendered. */
  private switchEffect(frame: number): void {
    this.effectDirty = false
    const next = this.wantedEffect()
    const previous = this.effect
    if (next === previous) {
      if (next === 'loop' && this.loopRestart) {
        // A different length while engaged: keep the loop start, the head jumps to wherever the new length puts it.
        this.loopRestart = false
        this.loopLength = (this.loopBeats as number) * this.beatFrames
        this.loopIteration = Math.floor(((frame - this.loopStartCtx) * this.step) / this.loopLength)
        this.jump()
      }
      return
    }
    this.loopRestart = false
    if (previous === 'none') {
      // Effects take over from exactly where the record is.
      this.pos = this.nominalAt(frame - 1)
      this.vel = this.step
      this.rate = 1
    }
    if (next === 'none') {
      this.jump()
    } else if (next === 'scratch') {
      this.scratchTarget = this.pos
    } else if (next === 'loop') {
      this.loopStartCtx = frame
      this.loopStartPos = this.pos + this.vel
      this.loopLength = (this.loopBeats as number) * this.beatFrames
      this.loopIteration = 0
    }
    this.effect = next
  }

  /**
   * Renders `left.length` frames; `contextFrame` is the context frame of the
   * first one. Writes (does not add) into both arrays.
   */
  process(left: Float32Array, right: Float32Array, contextFrame: number): void {
    const n = left.length
    if (this.length === 0 || !Number.isFinite(this.startCtx)) {
      left.fill(0)
      right.fill(0)
      this.lastFrame = contextFrame + n
      return
    }
    if (this.effectDirty) this.switchEffect(contextFrame)

    const { step, fadeInc, fadeFrames, reader } = this
    let opensAt = this.startCtx - fadeFrames
    const closesAt = this.stopCtx - fadeFrames
    const pitchK = 1 - Math.exp(-1 / (PITCH_SMOOTH_SEC * this.outputRate))
    const brakeDec = 1 / (this.brakeSec * this.outputRate)
    const followW = (2 * Math.PI * SCRATCH_FOLLOW_HZ) / this.outputRate

    if (this.effect === 'scratch' && this.scratchPending !== 0) {
      this.scratchTarget += this.scratchPending
      this.scratchPending = 0
    }

    for (let i = 0; i < n; i++) {
      const frame = contextFrame + i
      if (frame >= this.seekAt) {
        this.applySeek()
        opensAt = this.startCtx - fadeFrames
      }
      const open = frame >= opensAt && frame < closesAt
      if (open) {
        if (this.gate < 1) this.gate = Math.min(1, this.gate + fadeInc)
      } else if (this.gate > 0) {
        this.gate = Math.max(0, this.gate - fadeInc)
      }

      let speedGain = 1
      switch (this.effect) {
        case 'none':
          this.pos = this.startBuf + (frame - this.startCtx) * step
          break
        case 'pitch':
          this.rate += ((this.pitchTarget ?? 1) - this.rate) * pitchK
          this.vel = step * this.rate
          this.pos += this.vel
          break
        case 'brake':
          this.rate = this.rate > brakeDec ? this.rate - brakeDec : this.rate < -brakeDec ? this.rate + brakeDec : 0
          this.vel = step * this.rate
          this.pos += this.vel
          speedGain = this.speedGain()
          break
        case 'scratch':
          // Critically damped follower: the platter's velocity stays continuous however the hand moves.
          this.vel += followW * followW * (this.scratchTarget - this.pos) - 2 * followW * this.vel
          this.pos += this.vel
          this.rate = this.vel / step
          speedGain = this.speedGain()
          break
        case 'loop': {
          const travelled = (frame - this.loopStartCtx) * step
          const iteration = Math.floor(travelled / this.loopLength)
          if (iteration !== this.loopIteration) {
            this.loopIteration = iteration
            this.jump()
          }
          this.pos = this.loopStartPos + (travelled - iteration * this.loopLength)
          this.vel = step
          this.rate = 1
          break
        }
      }

      if (this.gate === 0) {
        left[i] = 0
        right[i] = 0
        // Nothing is audible, so a cross-fade in flight has nothing left to hide.
        this.tailGain = 0
        this.mainGain = 1
        continue
      }

      const g = this.mainGain * speedGain
      let l = 0
      let r = 0
      if (g !== 0) {
        reader.readHermite(this.pos)
        l = reader.l * g
        r = reader.r * g
      }
      if (this.tailGain > 0) {
        const tg = this.tailGain * this.tailSpeedGain
        reader.readHermite(this.tailPos)
        l += reader.l * tg
        r += reader.r * tg
        this.tailPos += this.tailVel
        this.tailGain = this.tailGain > fadeInc ? this.tailGain - fadeInc : 0
      }
      if (this.mainGain < 1) this.mainGain = this.mainGain + fadeInc < 1 ? this.mainGain + fadeInc : 1
      left[i] = l * this.gate
      right[i] = r * this.gate
    }

    this.lastFrame = contextFrame + n
    if (!this.ended && this.gate === 0 && this.lastFrame >= this.stopCtx) this.ended = true
  }
}
