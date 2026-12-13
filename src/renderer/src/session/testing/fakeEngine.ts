/**
 * A stand-in for the MixEngine in unit tests: same contract towards the
 * session controller (idempotent prepare, schedule waits for prepare, decks end
 * by themselves, transitions are remembered per play), but the clock is a
 * number the test moves and preparation finishes when the test says so.
 * Not used by production code.
 */
import { masterBeatOf, playStartMasterBeat } from '@core/timeline'
import type { Band, Play, PlayId, RecordAnalysis, RecordId, SelectorRecord, Transition } from '@shared/types'
import type { DeckState, DeckStatus, DeckUserState, MixEngineEvent, PrepareOptions } from '../../engine/MixEngine'
import type { SessionEngine } from '../controller'

interface FakeDeck {
  play: Play
  record: SelectorRecord
  status: DeckStatus
  ready: Promise<void>
  resolve(): void
  reject(error: Error): void
  onProgress?: (fraction: number) => void
  scheduledAtBeat?: number
  user: DeckUserState
}

const defaultUser = (): DeckUserState => ({
  eq: { low: 1, mid: 1, high: 1 },
  kill: { low: false, mid: false, high: false },
  filter: 0,
  echo: 0,
  echoOut: false,
  fader: 1,
  pitch: null,
  brake: false,
  scratching: false,
  loopRoll: null,
})

export class FakeEngine implements SessionEngine {
  /** The master beat the engine reports while running. */
  beat = 0
  running = false
  targetBpm: number | null = null
  masterGain = 0.9
  /** When true, a prepare succeeds (or fails, see `failRecords`) on the next microtask; otherwise the test finishes it. */
  autoPrepare = true
  /** Records whose preparation fails. */
  readonly failRecords = new Map<RecordId, string>()
  /** `start()` never resolves, like an output device that will not open. */
  hangOnStart = false

  readonly decks = new Map<PlayId, FakeDeck>()
  readonly incoming = new Map<PlayId, Transition>()
  readonly outgoing = new Map<PlayId, Transition>()

  /** Every call the controller made, in order, for the tests to count. */
  readonly calls = {
    prepare: [] as PlayId[],
    schedule: [] as PlayId[],
    release: [] as PlayId[],
    applied: [] as Transition[],
    cleared: [] as PlayId[],
    heldSilent: [] as PlayId[],
    playEnds: [] as Play[],
    started: 0,
    stopped: 0,
    init: 0,
    dropSpare: 0,
  }
  /** The record each prepared play id was for, in the order the preparations were asked for. */
  readonly preparedRecords: Array<{ playId: PlayId; recordId: RecordId }> = []
  /** Decks that were scheduled, by play id, with whether they joined late. */
  readonly scheduled = new Map<PlayId, { late: boolean; atBeat: number }>()
  /** Play ids whose deck reached its end and released itself. */
  readonly ended: PlayId[] = []

  private readonly listeners = new Set<(event: MixEngineEvent) => void>()

  /** Set to 'simulated' to stand in for an engine that found no running audio clock. */
  clockMode: 'audio' | 'simulated' = 'audio'

  get isRunning(): boolean {
    return this.running
  }

  private emit(event: MixEngineEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }

  subscribe(listener: (event: MixEngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async init(): Promise<void> {
    this.calls.init += 1
  }

  dropSparePrepared(): void {
    this.calls.dropSpare += 1
  }

  /** Something the engine did by itself and wants in the session log (an output that changed under it). */
  notice(message: string): void {
    this.emit({ type: 'notice', message })
  }

  async start(targetBpm: number): Promise<number> {
    if (this.hangOnStart) await new Promise<never>(() => undefined)
    for (const [playId, deck] of [...this.decks]) if (deck.status === 'scheduled') this.releaseDeck(playId)
    this.incoming.clear()
    this.outgoing.clear()
    this.running = true
    this.targetBpm = targetBpm
    this.beat = -0.3
    this.calls.started += 1
    this.emit({ type: 'started', targetBpm })
    return 0
  }

  stop(): void {
    this.calls.stopped += 1
    for (const playId of [...this.decks.keys()]) this.releaseDeck(playId)
    this.incoming.clear()
    this.outgoing.clear()
    if (!this.running) return
    this.running = false
    this.emit({ type: 'stopped' })
  }

  nowMasterBeat(): number {
    return this.running ? this.beat : 0
  }

  audibleMasterBeat(): number {
    return this.nowMasterBeat()
  }

  setMasterGain(value: number): void {
    this.masterGain = value
  }

  getMasterLevel(): number {
    return 0
  }

  prepareDeck(play: Play, record: SelectorRecord, _analysis: RecordAnalysis | null | undefined, options: PrepareOptions = {}): Promise<void> {
    const existing = this.decks.get(play.id)
    if (existing && existing.status !== 'failed') {
      existing.play = play
      return existing.ready
    }
    if (existing) this.releaseDeck(play.id)
    this.calls.prepare.push(play.id)
    this.preparedRecords.push({ playId: play.id, recordId: record.id })
    let resolve: () => void = () => undefined
    let reject: (error: Error) => void = () => undefined
    const settled = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    const deck: FakeDeck = { play, record, status: 'preparing', ready: Promise.resolve(), resolve, reject, user: defaultUser(), ...(options.onProgress ? { onProgress: options.onProgress } : {}) }
    deck.ready = settled.then(
      () => {
        if (this.decks.get(play.id) !== deck) throw new Error('The deck was released while it was being prepared.')
        deck.status = 'ready'
        deck.onProgress?.(1)
        this.emit({ type: 'deck-ready', playId: play.id })
      },
      (error: unknown) => {
        if (this.decks.get(play.id) === deck) {
          deck.status = 'failed'
          this.emit({ type: 'error', playId: play.id, message: String(error) })
        }
        throw error
      },
    )
    deck.ready.catch(() => undefined)
    this.decks.set(play.id, deck)
    if (this.autoPrepare) {
      const failure = this.failRecords.get(record.id)
      if (failure) reject(new Error(failure))
      else resolve()
    }
    return deck.ready
  }

  /** Finishes a preparation that was left pending (`autoPrepare = false`). */
  finishPrepare(playId: PlayId): void {
    const deck = this.decks.get(playId)
    if (!deck) throw new Error(`no deck for ${playId}`)
    deck.resolve()
  }

  failPrepare(playId: PlayId, message: string): void {
    const deck = this.decks.get(playId)
    if (!deck) throw new Error(`no deck for ${playId}`)
    deck.reject(new Error(message))
  }

  reportProgress(playId: PlayId, fraction: number): void {
    this.decks.get(playId)?.onProgress?.(fraction)
  }

  async scheduleDeck(play: Play): Promise<void> {
    this.calls.schedule.push(play.id)
    const deck = this.decks.get(play.id)
    if (!deck) throw new Error(`Play ${play.id} has not been prepared.`)
    deck.play = play
    await deck.ready
    if (this.decks.get(play.id) !== deck) throw new Error(`Play ${play.id} was released before it could be scheduled.`)
    if (deck.status === 'scheduled') return
    if (!this.running) throw new Error('Start the engine before scheduling a deck.')
    deck.status = 'scheduled'
    deck.scheduledAtBeat = this.beat
    const late = playStartMasterBeat(deck.play) < this.beat
    this.scheduled.set(play.id, { late, atBeat: this.beat })
    this.emit({ type: 'deck-scheduled', playId: play.id, late })
  }

  setPlayEnd(play: Play): void {
    this.calls.playEnds.push(play)
    const deck = this.decks.get(play.id)
    if (deck) deck.play = play
  }

  releaseDeck(playId: PlayId): void {
    const deck = this.decks.get(playId)
    if (!deck) return
    this.calls.release.push(playId)
    this.decks.delete(playId)
    // Settles a pending preparation so nothing waits on it for ever; `ready` turns that into a rejection.
    deck.resolve()
    this.incoming.delete(playId)
    this.outgoing.delete(playId)
    this.emit({ type: 'deck-released', playId })
  }

  applyTransition(transition: Transition): void {
    this.calls.applied.push(transition)
    const replaced = this.outgoing.get(transition.fromPlayId)
    if (replaced && replaced.toPlayId !== transition.toPlayId && this.incoming.get(replaced.toPlayId)?.id === replaced.id) {
      this.incoming.delete(replaced.toPlayId)
    }
    this.outgoing.set(transition.fromPlayId, transition)
    this.incoming.set(transition.toPlayId, transition)
  }

  clearOutgoingTransition(playId: PlayId): void {
    this.calls.cleared.push(playId)
    const transition = this.outgoing.get(playId)
    if (!transition) return
    this.outgoing.delete(playId)
    if (this.incoming.get(transition.toPlayId)?.id === transition.id) this.incoming.delete(transition.toPlayId)
  }

  holdDeckSilent(playId: PlayId): void {
    this.calls.heldSilent.push(playId)
  }

  /** Moves the clock; decks whose play has ended fall silent and release themselves, as the real ones do. */
  advanceTo(beat: number): void {
    this.beat = beat
    for (const [playId, deck] of [...this.decks]) {
      if (deck.status !== 'scheduled') continue
      if (beat < masterBeatOf(deck.play, deck.play.endRecordBeat)) continue
      deck.status = 'ended'
      this.ended.push(playId)
      this.emit({ type: 'deck-ended', playId })
      this.decks.delete(playId)
      this.incoming.delete(playId)
      this.outgoing.delete(playId)
      this.emit({ type: 'deck-released', playId })
    }
  }

  /** Play ids of the decks that are on and inside their play right now. */
  sounding(): PlayId[] {
    const ids: PlayId[] = []
    for (const [playId, deck] of this.decks) {
      if (deck.status !== 'scheduled') continue
      if (this.beat >= playStartMasterBeat(deck.play) && this.beat < masterBeatOf(deck.play, deck.play.endRecordBeat)) ids.push(playId)
    }
    return ids
  }

  private control(playId: PlayId, control: Extract<MixEngineEvent, { type: 'control' }>['control'], value: number | boolean | null, apply: (user: DeckUserState) => void, band?: Band): void {
    const deck = this.decks.get(playId)
    if (!deck) return
    apply(deck.user)
    this.emit({ type: 'control', playId, control, ...(band ? { band } : {}), value, masterBeat: this.nowMasterBeat() })
  }

  setEq(playId: PlayId, band: Band, value: number): void {
    this.control(playId, 'eq', value, (user) => (user.eq[band] = value), band)
  }
  setKill(playId: PlayId, band: Band, on: boolean): void {
    this.control(playId, 'kill', on, (user) => (user.kill[band] = on), band)
  }
  setFilter(playId: PlayId, value: number): void {
    this.control(playId, 'filter', value, (user) => (user.filter = value))
  }
  setEcho(playId: PlayId, amount: number): void {
    this.control(playId, 'echo', amount, (user) => (user.echo = amount))
  }
  setEchoOut(playId: PlayId, on: boolean): void {
    this.control(playId, 'echoOut', on, (user) => (user.echoOut = on))
  }
  setFader(playId: PlayId, value: number): void {
    this.control(playId, 'fader', value, (user) => (user.fader = value))
  }
  pitchDip(playId: PlayId, rate: number | null): void {
    this.control(playId, 'pitch', rate, (user) => (user.pitch = rate))
  }
  brake(playId: PlayId, on: boolean): void {
    this.control(playId, 'brake', on, (user) => (user.brake = on))
  }
  scratchStart(playId: PlayId): void {
    this.control(playId, 'scratch', true, (user) => (user.scratching = true))
  }
  scratchMove(): void {
    /* position only; nothing the controller observes */
  }
  scratchEnd(playId: PlayId): void {
    this.control(playId, 'scratch', false, (user) => (user.scratching = false))
  }
  loopRoll(playId: PlayId, beats: number | null): void {
    this.control(playId, 'loopRoll', beats, (user) => (user.loopRoll = beats))
  }

  getDeckState(playId: PlayId): DeckState | undefined {
    const deck = this.decks.get(playId)
    if (!deck) return undefined
    const nominal = deck.play.prime.preprimeBreakBeat + (this.beat - deck.play.anchorMasterBeat)
    return {
      playId,
      recordId: deck.record.id,
      status: deck.status,
      prepareProgress: deck.status === 'preparing' ? 0 : 1,
      nominalRecordBeat: nominal,
      positionRecordBeat: nominal,
      audible: this.sounding().includes(playId),
      effect: 'none',
      rate: 1,
      user: { ...deck.user, eq: { ...deck.user.eq }, kill: { ...deck.user.kill } },
      autoGain: { low: 1, mid: 1, high: 1 },
      meters: { low: 0, mid: 0, high: 0 },
    }
  }

  getDeckIds(): PlayId[] {
    return [...this.decks.keys()]
  }
}
