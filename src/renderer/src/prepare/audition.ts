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
import type { BeatGrid, Meter, RecordAudio, RecordId } from '@shared/types'
import { decodesOnPlatform, getDecodeSampleRate, loadRecordAudio, recordDecodeKey } from '../audio/decode'
import { decoderFactsOf, getDecoderClient } from '../audio/decoderClient'
import { discardBuffers } from '../audio/discard'
import { sharedAudioMemory } from '../engine/audioMemory'
import { estimatePreparationBytes, type WaitReason } from '../engine/memoryBudget'
import { clicksBetween } from './metronome'

export interface AuditionAudio {
  channels: Float32Array[]
  sampleRate: number
  durationSec: number
  /** Largest absolute sample value, for scaling the raw waveform. */
  peak: number
}

/** What is known of the file before it is decoded: sizes the audition's reservation in the audio-memory ledger. */
export type AuditionFacts = Partial<Pick<RecordAudio, 'format' | 'sizeBytes' | 'durationSec' | 'sampleRate' | 'channels'>>

export interface AuditionLoadOptions {
  facts?: AuditionFacts
  /**
   * Told what the load waits for before it may decode (`null` once it decodes): during a set the deck's preparation
   * goes first, and a platform decode waits for a transition to end (see engine/memoryBudget.ts).
   */
  onWait?: (reason: WaitReason | null) => void
  /**
   * Whether the load may go over the audio-memory budget when waiting cannot free the room: when no set is playing
   * (see `AdmissionRequest.mayExceed`). Without it, the load waits for room.
   */
  mayExceed?: () => boolean
}

let ledgerIds = 0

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
   *
   * The decode takes its turn at the renderer's one heavy-audio slot, behind any deck being prepared for a set,
   * and what it holds is in the audio-memory ledger as Prepare's ('audition') until the next load or `dispose`.
   */
  async load(recordId: RecordId, cacheBust?: string, title?: string, options: AuditionLoadOptions = {}): Promise<AuditionAudio | null> {
    const token = ++this.loadToken
    const stale = (): boolean => token !== this.loadToken || this.disposed
    this.pause()
    this.buffer = null
    this.audio = null
    holding.delete(this)
    this.releaseMemory()
    const abort = new AbortController()
    this.loadAbort = abort

    const ledger = sharedAudioMemory()
    const facts = options.facts ?? {}
    // The platform decoder works at the decode rate; the app's own decoders (WAV, AIFF) and the streaming decoder
    // (MP3, #16 step 5: the same path as the decks) at the file's.
    const platformDecode = decodesOnPlatform(facts.format, recordDecodeKey(recordId, cacheBust))
    const estimate = estimatePreparationBytes({
      fileBytes: facts.sizeBytes ?? 0,
      ...(facts.durationSec ? { durationSec: facts.durationSec } : {}),
      decodedRate: platformDecode || !facts.sampleRate ? Math.max(getDecodeSampleRate(), facts.sampleRate ?? 0) : facts.sampleRate,
      channels: facts.channels ?? 2,
      spanStartSec: 0,
      ratio: 1,
    })
    const ledgerId = `audition:${++ledgerIds}`
    // The file and its decoded record, then the buffer's own copy of the record next to it until the first is let go.
    // Decoded in the helper (issue #16, step 4b), the file never reaches this renderer: the decoded record and the copy.
    const inHelper = getDecoderClient().available
    const admission = await ledger
      .admit({
        entry: {
          id: ledgerId,
          kind: 'audition',
          bytes: inHelper ? 2 * estimate.decodedBytes : estimate.decodeStageBytes + estimate.decodedBytes,
          recordId,
          ...(title ? { title } : {}),
        },
        priority: 'audition',
        platformDecode,
        signal: abort.signal,
        ...(options.onWait ? { onWait: options.onWait } : {}),
        ...(options.mayExceed ? { mayExceed: options.mayExceed } : {}),
      })
      .catch((error: unknown) => {
        if (stale()) return null
        throw error
      })
    if (!admission) return null
    if (admission.reasons.length > 0) ledger.log(`Prepare waited ${(admission.waitedMs / 1000).toFixed(1)} s to load "${title ?? 'a record'}" while the set needed the memory.`)
    this.memoryId = ledgerId
    let buffer: AudioBuffer
    let channels: Float32Array[]
    let decoded: Awaited<ReturnType<typeof loadRecordAudio>>
    let ok = false
    decoding++
    try {
      try {
        decoded = await loadRecordAudio(recordId, cacheBust, title, { priority: 'audition', ...decoderFactsOf(facts), signal: abort.signal })
      } catch (error) {
        // Overtaken by a newer load or dispose, which cancelled this one's decode.
        if (stale()) return null
        throw error
      }
      if (stale()) {
        if (decoded.owned) discardBuffers(decoded.channels)
        return null
      }
      const length = decoded.channels[0].length
      buffer = new AudioBuffer({ length, numberOfChannels: decoded.channels.length, sampleRate: decoded.sampleRate })
      channels = []
      for (let c = 0; c < decoded.channels.length; c++) {
        // The decoder may still own the arrays it returned, so the buffer gets its own copy; that copy is then the
        // only one kept, for both playback and the sample-level zoom.
        buffer.copyToChannel(decoded.channels[c] as Float32Array<ArrayBuffer>, c)
        channels.push(buffer.getChannelData(c))
        await yieldToUi()
        if (stale()) break
      }
      // Copied: the decoded record is freed now instead of whenever the collector gets to it (a second whole record).
      if (decoded.owned) discardBuffers(decoded.channels)
      ok = !stale()
    } finally {
      decoding--
      admission.done()
      // Overtaken, or failed: whatever was reserved for this load goes with it.
      if (!ok) {
        ledger.release(ledgerId)
        if (this.memoryId === ledgerId) this.memoryId = null
      }
    }
    if (stale()) return null
    // From here on the audition holds its one copy of the record.
    ledger.resize(ledgerId, channels.reduce((total, channel) => total + channel.byteLength, 0))
    const peak = await measurePeak(channels, stale)
    if (stale()) return null
    this.buffer = buffer
    this.audio = { channels, sampleRate: decoded.sampleRate, durationSec: decoded.durationSec, peak }
    holding.add(this)
    this.offsetSec = Math.min(this.offsetSec, decoded.durationSec)
    this.emit()
    return this.audio
  }

  /** Ledger id of what this audition holds (or is loading), null when nothing. */
  private memoryId: string | null = null
  private loadAbort: AbortController | null = null

  /** Lets go of the ledger entry of the previous load (its audio is dropped with it) and cancels a load still waiting. */
  private releaseMemory(): void {
    this.loadAbort?.abort()
    this.loadAbort = null
    if (this.memoryId !== null) sharedAudioMemory().release(this.memoryId)
    this.memoryId = null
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
    this.releaseMemory()
    this.listeners.clear()
    const context = this.context
    this.context = null
    this.unregisterSink?.()
    this.unregisterSink = null
    if (context) void context.close().catch(() => undefined)
  }
}
