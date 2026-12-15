/**
 * The audible grid check (README 8a): plays the record's ORIGINAL audio — not
 * stretched, not through the mix engine — with a click on every grid beat, so
 * the human can hear whether the grid still fits at the end of the record.
 *
 * Audio and clicks are scheduled on one AudioContext clock, which is what
 * makes the check trustworthy: a click that sounds late is a grid that is late.
 *
 * The transport position doubles as the workbench's edit cursor, so it exists
 * (and can be moved) before the audio has finished decoding.
 */
import { contextOptionsFor, currentAuditionSinkId, moveContextTo, registerAuditionSink } from '../audio/outputDevices'
import type { BeatGrid, Meter, RecordId } from '@shared/types'
import { loadRecordAudio } from '../audio/decode'
import { clicksBetween } from './metronome'

export interface AuditionAudio {
  channels: Float32Array[]
  sampleRate: number
  durationSec: number
  /** Largest absolute sample value, for scaling the raw waveform. */
  peak: number
}

export interface GridSource {
  grid: BeatGrid
  meter: Meter
  beatCount: number
}

/** How far ahead of the playhead clicks are committed to the audio clock. */
const SCHEDULE_AHEAD_SEC = 0.12
const SCHEDULER_INTERVAL_MS = 25
const FADE_SEC = 0.008
const CLICK_SEC = 0.045
const CLICK_HZ = 1100
const CLICK_ACCENT_HZ = 1760

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Peak of the audio, scanned in slices so a seven-minute record never stalls a frame. */
async function measurePeak(channels: readonly Float32Array[], isCancelled: () => boolean): Promise<number> {
  const SLICE = 1 << 20
  let peak = 0
  for (const channel of channels) {
    for (let start = 0; start < channel.length; start += SLICE) {
      const end = Math.min(channel.length, start + SLICE)
      for (let i = start; i < end; i++) {
        const v = channel[i] < 0 ? -channel[i] : channel[i]
        if (v > peak) peak = v
      }
      await yieldToUi()
      if (isCancelled()) return peak
    }
  }
  return peak
}

/**
 * Auditions that hold decoded audio right now, for the memory probe (`auditionBytes`). An audition is in here only
 * between a finished `load` and the next `load` or `dispose`, so the set never keeps one alive that would be gone.
 */
const holding = new Set<Audition>()

/** Audition loads decoding right now (debug only: the memory probe reports them, since the decoder's memory is invisible). */
let decoding = 0

/** True while an audition is decoding its record (debug only: the memory measurements ask). */
export function isAuditionDecoding(): boolean {
  return decoding > 0
}

/** Bytes of decoded audio the Prepare screen's auditions hold (debug only: the memory measurements ask). */
export function auditionBytes(): number {
  let bytes = 0
  for (const audition of holding) for (const channel of audition.loaded?.channels ?? []) bytes += channel.byteLength
  return bytes
}

export class Audition {
  private context: AudioContext | null = null
  private buffer: AudioBuffer | null = null
  private audio: AuditionAudio | null = null
  private source: AudioBufferSourceNode | null = null
  private sourceGain: GainNode | null = null
  private musicBus: GainNode | null = null
  private clickBus: GainNode | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  /** Record position when stopped, and where the current run started. */
  private offsetSec = 0
  private startedAtContext = 0
  /** Record time up to which clicks have been scheduled in the current run. */
  private clicksUntilSec = 0
  private isPlaying = false
  private loadToken = 0
  private disposed = false
  private knownDurationSec = 0
  private clickEnabled = true
  private clickLevel = 0.6
  private musicLevel = 0.85
  /** Why playback is refused (a session is live on the same output), or null. See auditionGate.ts. */
  private blockedReason: string | null = null
  private readonly listeners = new Set<() => void>()

  /** Read every scheduling tick, so edits to the grid are heard within a beat while playing. */
  gridSource: () => GridSource | null = () => null

  get playing(): boolean {
    return this.isPlaying
  }

  get loaded(): AuditionAudio | null {
    return this.audio
  }

  get durationSec(): number {
    return this.audio?.durationSec ?? this.knownDurationSec
  }

  get blocked(): string | null {
    return this.blockedReason
  }

  /**
   * Refuses playback (and stops what is playing) for as long as a reason is set.
   * The gate is here rather than at each button and key so that no way of
   * starting the audition can miss it.
   */
  setBlocked(reason: string | null): void {
    if (reason === this.blockedReason) return
    this.blockedReason = reason
    if (reason !== null && this.isPlaying) this.pause()
    else this.emit()
  }

  get clickOn(): boolean {
    return this.clickEnabled
  }

  get clickVolume(): number {
    return this.clickLevel
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /** Lets the cursor be clamped to the record before its audio is decoded. */
  setKnownDuration(durationSec: number): void {
    if (durationSec > 0) this.knownDurationSec = durationSec
  }

  /**
   * Decodes the record's audio for playback. Rejects with the decoder's
   * message when the file cannot be read; resolves to null if a newer load or
   * dispose overtook this one.
   */
  async load(recordId: RecordId, cacheBust?: string, title?: string): Promise<AuditionAudio | null> {
    const token = ++this.loadToken
    const stale = (): boolean => token !== this.loadToken || this.disposed
    this.pause()
    this.buffer = null
    this.audio = null
    holding.delete(this)
    decoding++
    let decoded: Awaited<ReturnType<typeof loadRecordAudio>>
    try {
      decoded = await loadRecordAudio(recordId, cacheBust, title)
    } finally {
      decoding--
    }
    if (stale()) return null
    const length = decoded.channels[0].length
    const buffer = new AudioBuffer({ length, numberOfChannels: decoded.channels.length, sampleRate: decoded.sampleRate })
    const channels: Float32Array[] = []
    for (let c = 0; c < decoded.channels.length; c++) {
      // The decoder may still own the arrays it returned, so the buffer gets its own copy; that copy is then the
      // only one kept, for both playback and the sample-level zoom.
      buffer.copyToChannel(decoded.channels[c] as Float32Array<ArrayBuffer>, c)
      channels.push(buffer.getChannelData(c))
      await yieldToUi()
      if (stale()) return null
    }
    const peak = await measurePeak(channels, stale)
    if (stale()) return null
    this.buffer = buffer
    this.audio = { channels, sampleRate: decoded.sampleRate, durationSec: decoded.durationSec, peak }
    holding.add(this)
    this.offsetSec = Math.min(this.offsetSec, decoded.durationSec)
    this.emit()
    return this.audio
  }

  private unregisterSink: (() => void) | null = null

  private ensureContext(): AudioContext {
    if (!this.context) {
      // The audition plays on the cue output when there is one (Settings → Audio), else on the mix's; it follows either.
      const context = new AudioContext(contextOptionsFor(currentAuditionSinkId()))
      this.unregisterSink = registerAuditionSink({
        setSink: async (sinkId) => {
          if (this.context === context) await moveContextTo(context, sinkId)
        },
      })
      this.musicBus = new GainNode(context, { gain: this.musicLevel })
      this.clickBus = new GainNode(context, { gain: this.clickEnabled ? this.clickLevel : 0 })
      this.musicBus.connect(context.destination)
      this.clickBus.connect(context.destination)
      this.context = context
    }
    return this.context
  }

  /** Position on the scheduling clock, record seconds. */
  position(): number {
    if (!this.isPlaying || !this.context) return this.offsetSec
    // During the few milliseconds of lead before a run starts the clock is still behind its start time.
    return Math.min(this.durationSec, this.offsetSec + Math.max(0, this.context.currentTime - this.startedAtContext))
  }

  /** What is coming out of the speakers right now: the scheduling position less the output latency. For drawing. */
  audiblePosition(): number {
    if (!this.isPlaying || !this.context) return this.offsetSec
    const latency = this.context.outputLatency || this.context.baseLatency || 0
    return Math.max(this.offsetSec, Math.min(this.durationSec, this.position() - latency))
  }

  seek(sec: number): void {
    const limit = this.durationSec > 0 ? this.durationSec : Number.MAX_SAFE_INTEGER
    const target = Math.min(limit, Math.max(0, Number.isFinite(sec) ? sec : 0))
    if (this.isPlaying) {
      this.stopSource()
      this.offsetSec = target
      this.startSource()
    } else {
      this.offsetSec = target
    }
    this.emit()
  }

  async play(): Promise<void> {
    if (this.blockedReason !== null || this.isPlaying || !this.buffer || this.disposed) return
    const context = this.ensureContext()
    if (context.state !== 'running') await context.resume()
    // A session may have started while the output was being resumed.
    if (this.blockedReason !== null || this.isPlaying || !this.buffer || this.disposed) return
    // Pressing play at the very end starts over, like every transport.
    if (this.offsetSec >= this.buffer.duration - 0.05) this.offsetSec = 0
    this.isPlaying = true
    this.startSource()
    this.timer = setInterval(() => this.scheduleClicks(), SCHEDULER_INTERVAL_MS)
    this.emit()
  }

  pause(): void {
    if (!this.isPlaying) return
    this.offsetSec = this.position()
    this.isPlaying = false
    this.stopSource()
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.emit()
  }

  toggle(): void {
    if (this.isPlaying) this.pause()
    else void this.play()
  }

  private startSource(): void {
    const context = this.context
    const buffer = this.buffer
    if (!context || !buffer || !this.musicBus) return
    const startAt = context.currentTime + 0.03
    const gain = new GainNode(context, { gain: 0 })
    gain.gain.setValueAtTime(0, startAt)
    gain.gain.linearRampToValueAtTime(1, startAt + FADE_SEC)
    const source = new AudioBufferSourceNode(context, { buffer })
    source.connect(gain).connect(this.musicBus)
    source.onended = () => {
      if (this.source !== source) return
      // Ran off the end of the record.
      this.offsetSec = buffer.duration
      this.isPlaying = false
      this.source = null
      if (this.timer !== undefined) clearInterval(this.timer)
      this.timer = undefined
      this.emit()
    }
    source.start(startAt, this.offsetSec)
    this.source = source
    this.sourceGain = gain
    this.startedAtContext = startAt
    this.clicksUntilSec = this.offsetSec
    this.scheduleClicks()
  }

  private stopSource(): void {
    const context = this.context
    const source = this.source
    const gain = this.sourceGain
    this.source = null
    this.sourceGain = null
    if (!context || !source || !gain) return
    source.onended = null
    const now = context.currentTime
    // A short fade instead of a cut, so pausing mid-kick does not click (that click would be mistaken for the metronome).
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    gain.gain.linearRampToValueAtTime(0, now + FADE_SEC)
    source.stop(now + FADE_SEC + 0.005)
  }

  private scheduleClicks(): void {
    const context = this.context
    const bus = this.clickBus
    if (!context || !bus || !this.isPlaying) return
    const until = this.position() + SCHEDULE_AHEAD_SEC
    if (until <= this.clicksUntilSec) return
    const from = this.clicksUntilSec
    this.clicksUntilSec = until
    const source = this.clickEnabled ? this.gridSource() : null
    if (!source) return
    for (const click of clicksBetween(source.grid, source.meter, from, until, source.beatCount)) {
      const at = this.startedAtContext + (click.sec - this.offsetSec)
      if (at < context.currentTime) continue
      const oscillator = new OscillatorNode(context, { type: 'square', frequency: click.accent ? CLICK_ACCENT_HZ : CLICK_HZ })
      const envelope = new GainNode(context, { gain: 0 })
      const level = click.accent ? 1 : 0.6
      // Instant attack: the front edge of the click is the beat.
      envelope.gain.setValueAtTime(level, at)
      envelope.gain.exponentialRampToValueAtTime(0.001, at + CLICK_SEC)
      oscillator.connect(envelope).connect(bus)
      oscillator.start(at)
      oscillator.stop(at + CLICK_SEC + 0.01)
    }
  }

  setClick(on: boolean): void {
    this.clickEnabled = on
    this.applyClickGain()
    this.emit()
  }

  setClickVolume(level: number): void {
    this.clickLevel = Math.min(1, Math.max(0, level))
    this.applyClickGain()
    this.emit()
  }

  private applyClickGain(): void {
    if (!this.context || !this.clickBus) return
    this.clickBus.gain.setTargetAtTime(this.clickEnabled ? this.clickLevel : 0, this.context.currentTime, 0.005)
  }

  dispose(): void {
    this.pause()
    this.disposed = true
    this.loadToken++
    this.buffer = null
    this.audio = null
    holding.delete(this)
    this.listeners.clear()
    const context = this.context
    this.context = null
    this.unregisterSink?.()
    this.unregisterSink = null
    if (context) void context.close().catch(() => undefined)
  }
}
