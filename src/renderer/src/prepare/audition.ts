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
 *
 * Memory (#16 step 6b): the record arrives from the decode helper as Int16 and
 * is played by the deck worklet (a `DeckSource` read at ratio 1), so the
 * renderer never holds it as Float32. It used to hold the decoded record and
 * an AudioBuffer copy side by side (460 MB for ten minutes at 48 kHz), then the
 * copy (230 MB). Now: the stereo Int16 on the worklet and a mono Int16 copy
 * here for the sample-level waveform (172 MB for the same record).
 */
import { contextOptionsFor, currentAuditionSinkId, moveContextTo, registerAuditionSink } from '../audio/outputDevices'
import type { BeatGrid, Meter, RecordAudio, RecordId } from '@shared/types'
import { deckSourceArrays, deckSourceBuffers, deckSourceBytes, int16DeckSource, type DeckSource } from '@dsp/deckSource'
import { decodesOnPlatform, getDecodeSampleRate, loadRecordAudioInt16, recordDecodeKey } from '../audio/decode'
import { decoderFactsOf, getDecoderClient } from '../audio/decoderClient'
import { discardBuffers } from '../audio/discard'
import { sharedAudioMemory } from '../engine/audioMemory'
import { loadDeckWorklet } from '../engine/deckChannel'
import { DECK_FADE_SEC } from '../engine/deckCore'
import { DECK_PROCESSOR_NAME, type DeckCommand, type DeckReport } from '../engine/deckProtocol'
import { auditionBytesFor, estimatePreparationBytes, type WaitReason } from '../engine/memoryBudget'
import { clicksBetween } from './metronome'

export interface AuditionAudio {
  /**
   * The record, left and right averaged, as Int16 read as `mono[i] * scales[i >> INT16_BLOCK_SHIFT]`: what the
   * sample-level waveform draws (it always drew the channels averaged). The stereo record is on the worklet.
   */
  mono: Int16Array
  scales: Float32Array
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
const CLICK_SEC = 0.045
const CLICK_HZ = 1100
const CLICK_ACCENT_HZ = 1760

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Left and right averaged, in slices so a seven-minute record never stalls a frame. The channels share their scales,
 * so the average of the integers is the average of the samples (to half a step). Null if cancelled.
 */
async function monoOf(pcm: readonly Int16Array[], isCancelled: () => boolean): Promise<Int16Array | null> {
  const SLICE = 1 << 20
  const left = pcm[0]
  const right = pcm.length > 1 ? pcm[1] : null
  const mono = new Int16Array(left.length)
  for (let start = 0; start < left.length; start += SLICE) {
    const end = Math.min(left.length, start + SLICE)
    if (right) for (let i = start; i < end; i++) mono[i] = (left[i] + right[i]) >> 1
    else mono.set(left.subarray(start, end), start)
    await yieldToUi()
    if (isCancelled()) return null
  }
  return mono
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
  for (const audition of holding) bytes += audition.heldBytes
  return bytes
}

export class Audition {
  private context: AudioContext | null = null
  private audio: AuditionAudio | null = null
  /** The stereo record, until it is handed to the worklet at the first play. */
  private pending: DeckSource | null = null
  /** The deck worklet that plays the record, in `context`; null until the first play after a load. */
  private node: AudioWorkletNode | null = null
  private nodeLoading: Promise<AudioWorkletNode | null> | null = null
  /** Context frame the current run reaches the end of the record on. */
  private runEndFrame = Number.POSITIVE_INFINITY
  /** Bytes this audition holds (the mono copy, and the stereo record here or on its worklet), for the memory probe. */
  heldBytes = 0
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
    this.dropAudio()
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
    // What is kept: the stereo record as Int16 and its mono copy (#16 step 6b). Decoded in the helper (step 4b) that
    // is all this renderer ever holds; decoded here, the file and the Float32 record come first.
    const keptBytes = auditionBytesFor(estimate.decodedBytes / 4 / Math.max(1, facts.channels ?? 2), Math.min(2, facts.channels ?? 2))
    const inHelper = getDecoderClient().available
    // A deck the set needs soon takes the slot back (memoryBudget.ts `onPreempt`): the decode is cancelled and this
    // load asks again, behind the deck. Its own controller, so that being taken back is not mistaken for being
    // overtaken by a newer load (which aborts `abort` and makes the load stale).
    const decodeAbort = new AbortController()
    const forward = (): void => decodeAbort.abort()
    abort.signal.addEventListener('abort', forward, { once: true })
    let preempted = false
    const admission = await ledger
      .admit({
        entry: {
          id: ledgerId,
          kind: 'audition',
          bytes: inHelper ? keptBytes : estimate.decodeStageBytes + keptBytes,
          recordId,
          ...(title ? { title } : {}),
        },
        priority: 'audition',
        platformDecode,
        signal: abort.signal,
        onPreempt: () => {
          preempted = true
          decodeAbort.abort()
        },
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
    let decoded: Awaited<ReturnType<typeof loadRecordAudioInt16>> | null = null
    let mono: Int16Array | null = null
    let ok = false
    decoding++
    try {
      try {
        decoded = await loadRecordAudioInt16(recordId, cacheBust, title, { priority: 'audition', ...decoderFactsOf(facts), signal: decodeAbort.signal })
      } catch (error) {
        // Overtaken by a newer load or dispose, which cancelled this one's decode.
        if (stale()) return null
        // Taken back for a deck: asked again below, once the slot is given back.
        if (!preempted) throw error
      }
      // A file the streaming decoder refused went to Chromium's decoder, which the admission did not expect: counted.
      if (decoded?.fallback && !platformDecode) ledger.countPlatformDecode()
      if (decoded && !stale()) mono = await monoOf(decoded.pcm, stale)
      if (decoded && (!mono || stale())) {
        discardBuffers([...decoded.pcm, decoded.scales])
        return null
      }
      ok = decoded !== null && mono !== null
    } finally {
      decoding--
      abort.signal.removeEventListener('abort', forward)
      admission.done()
      // Overtaken, taken back, or failed: whatever was reserved for this load goes with it.
      if (!ok) {
        ledger.release(ledgerId)
        if (this.memoryId === ledgerId) this.memoryId = null
      }
    }
    if (!decoded || !mono) return stale() ? null : this.load(recordId, cacheBust, title, options)
    // From here on the audition holds the record: stereo for the worklet, mono for the waveform.
    // The scales are tiny (4 bytes per INT16_BLOCK frames): the worklet gets its own, as handing it over detaches them.
    this.pending = int16DeckSource(decoded.pcm, decoded.scales.slice())
    this.heldBytes = deckSourceBytes(this.pending) + mono.byteLength
    ledger.resize(ledgerId, this.heldBytes)
    this.audio = { mono, scales: decoded.scales, sampleRate: decoded.sampleRate, durationSec: decoded.durationSec, peak: decoded.peak }
    holding.add(this)
    this.offsetSec = Math.min(this.offsetSec, decoded.durationSec)
    this.emit()
    return this.audio
  }

  /**
   * Lets go of the record: the copy here, and the worklet's (handed back to be freed at once). Resolves when the
   * worklet has handed it back (or could not), which is when the audio context may be closed.
   */
  private dropAudio(): Promise<void> {
    this.audio = null
    holding.delete(this)
    if (this.pending) discardBuffers(deckSourceArrays(this.pending))
    this.pending = null
    this.heldBytes = 0
    const node = this.node
    this.node = null
    this.nodeLoading = null
    return node ? disposeNode(node) : Promise.resolve()
  }

  /** The worklet playing the current record, created (and handed the record) on the first play after a load. */
  private ensureNode(): Promise<AudioWorkletNode | null> {
    if (this.node) return Promise.resolve(this.node)
    if (this.nodeLoading) return this.nodeLoading
    const context = this.ensureContext()
    const token = this.loadToken
    const loading = loadDeckWorklet(context).then(() => {
      // A newer load, or dispose, came first: its record is not this one.
      if (token !== this.loadToken || this.disposed || this.context !== context || !this.pending || !this.musicBus) return null
      const node = new AudioWorkletNode(context, DECK_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
      node.connect(this.musicBus)
      node.port.onmessage = (event: MessageEvent<DeckReport>) => this.onReport(node, event.data)
      const source = this.pending
      this.pending = null
      const sampleRate = this.audio?.sampleRate ?? context.sampleRate
      send(node, { type: 'load', source, sampleRate, beatFrames: sampleRate / 2 }, deckSourceBuffers(source))
      this.node = node
      return node
    })
    this.nodeLoading = loading
    return loading.finally(() => {
      if (this.nodeLoading === loading) this.nodeLoading = null
    })
  }

  private onReport(node: AudioWorkletNode, report: DeckReport): void {
    if (node !== this.node || report.type !== 'ended') return
    // Ran off the end of the record (a pause's fade-out ends before the end frame of its run).
    if (!this.isPlaying || report.frame < this.runEndFrame) return
    this.offsetSec = this.durationSec
    this.isPlaying = false
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.emit()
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
    this.offsetSec = target
    // Playing: the worklet keeps playing where it is until the new place starts START_AHEAD_SEC ahead, then
    // cross-fades from one to the other (DeckCore.seek), so a seek neither clicks nor drops out.
    if (this.isPlaying) this.startSource()
    this.emit()
  }

  async play(): Promise<void> {
    if (this.blockedReason !== null || this.isPlaying || !this.audio || this.disposed) return
    const context = this.ensureContext()
    if (context.state !== 'running') await context.resume()
    const node = await this.ensureNode()
    // A session may have started while the output was being resumed, or another record was loaded.
    if (this.blockedReason !== null || this.isPlaying || !this.audio || this.disposed || !node) return
    // Pressing play at the very end starts over, like every transport.
    if (this.offsetSec >= this.audio.durationSec - 0.05) this.offsetSec = 0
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

  /** Pins the record's `offsetSec` to a moment just ahead, and its end to where it will run out. */
  private startSource(): void {
    const context = this.context
    const node = this.node
    const audio = this.audio
    if (!context || !node || !audio) return
    const startAt = context.currentTime + START_AHEAD_SEC
    const contextFrame = Math.round(startAt * context.sampleRate)
    const bufferFrame = this.offsetSec * audio.sampleRate
    const remainingSec = Math.max(0, audio.durationSec - this.offsetSec)
    this.runEndFrame = contextFrame + Math.ceil(remainingSec * context.sampleRate) + Math.round(DECK_FADE_SEC * context.sampleRate)
    send(node, { type: 'cancelStop' })
    send(node, { type: 'seek', contextFrame, bufferFrame })
    send(node, { type: 'stop', contextFrame: this.runEndFrame })
    this.startedAtContext = startAt
    this.clicksUntilSec = this.offsetSec
    this.scheduleClicks()
  }

  /** A short fade instead of a cut, so pausing mid-kick does not click (that click would be mistaken for the metronome). */
  private stopSource(): void {
    const node = this.node
    this.runEndFrame = Number.POSITIVE_INFINITY
    if (node) send(node, { type: 'stop', contextFrame: null })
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
    const returned = this.dropAudio()
    this.releaseMemory()
    this.listeners.clear()
    const context = this.context
    this.context = null
    this.unregisterSink?.()
    this.unregisterSink = null
    // Closed only once the worklet has handed the record back. Closed at once, as before step 10f of #16, the worklet
    // never answered: the record (173 MB for a ten-minute one) stayed in the closed context's worklet scope until the
    // page's collector got to the context, measured on the 7 GB macOS runner as 0 to 140 MB still held minutes after
    // Prepare was closed, and up to 2% of a set above 500 MB.
    // Whatever became of the hand-back, the context is closed: a context left open keeps its audio thread and device.
    if (context)
      void returned
        .catch(() => undefined)
        .then(() => context.close())
        .catch(() => undefined)
  }
}

/** How far ahead of now a run starts: room for the messages to reach the worklet before the frame they name. */
const START_AHEAD_SEC = 0.03

function send(node: AudioWorkletNode, command: DeckCommand, transfer: Transferable[] = []): void {
  node.port.postMessage(command, transfer)
}

/** Longest wait for a worklet to hand its record back (it answers within a render quantum or two when running). */
export const RETURN_WAIT_MS = 1000

/**
 * Takes a worklet down; it hands the record back, which is freed at once rather than at its scope's next collection.
 * Resolves when that has happened, or after RETURN_WAIT_MS (a worklet that holds nothing does not answer).
 */
export function disposeNode(node: Pick<AudioWorkletNode, 'port' | 'disconnect'>, waitMs = RETURN_WAIT_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, waitMs)
    node.port.onmessage = (event: MessageEvent<DeckReport>) => {
      if (event.data.type !== 'returned') return
      node.port.onmessage = null
      discardBuffers(event.data.arrays)
      clearTimeout(timer)
      resolve()
    }
    node.port.postMessage({ type: 'dispose' } satisfies DeckCommand)
    try {
      node.disconnect()
    } catch {
      /* already disconnected */
    }
  })
}
