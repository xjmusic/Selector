import { describe, expect, it } from 'vitest'
import {
  AudioMemoryLedger,
  LOW_TIER_MAX_SYSTEM_BYTES,
  MB,
  REFERENCE_AUDITION_BYTES,
  REFERENCE_DECK_BYTES,
  REFERENCE_PREPARATION,
  REFERENCE_PREPARATION_BYTES,
  deckSourceEstimateBytes,
  budgetFor,
  estimatePreparationBytes,
  limitFor,
  waitedForText,
  type AdmissionRequest,
  type AudioMemoryBudget,
  type WaitReason,
} from './memoryBudget'

const GIB = 1024 ** 3

/** A ledger with a hand-driven clock and poll, so waiting is deterministic. */
function harness(limitBytes = 1000 * MB) {
  let now = 0
  let tick: (() => void) | null = null
  const budget: AudioMemoryBudget = { tier: 'standard', limitBytes, systemMemoryBytes: null, forced: false }
  const ledger = new AudioMemoryLedger(budget, {
    now: () => now,
    schedulePoll: (poll) => {
      tick = poll
      return () => {
        tick = null
      }
    },
  })
  return {
    ledger,
    /** Moves the clock and runs one poll, as the interval would. */
    advance(ms: number) {
      now += ms
      tick?.()
    },
    polling: () => tick !== null,
  }
}

const request = (id: string, bytes: number, extra: Partial<AdmissionRequest> = {}): AdmissionRequest => ({
  entry: { id, kind: 'preparing', bytes, title: id },
  priority: 'deck',
  platformDecode: false,
  ...extra,
})

/** Lets every settled promise's callbacks run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('estimatePreparationBytes', () => {
  it('ends the span at the window end, and decodes only the span when streaming (#16, steps 3 and 5)', () => {
    // An MP3 of the reference crate: 24 MB, 44.1 kHz, the deck from 1:30 to the window end at about 7:47.
    const mp3 = { ...REFERENCE_PREPARATION, fileBytes: 24 * MB, decodedRate: 44100, spanEndSec: 467 }
    const whole = estimatePreparationBytes(mp3)
    const streamed = estimatePreparationBytes({ ...mp3, windowed: true, holdsFile: true })
    const spanFrames = Math.ceil(467 * 44100) - 90 * 44100
    expect(whole.decodedBytes).toBe(600 * 44100 * 2 * 4)
    expect(streamed.decodedBytes).toBe(spanFrames * 2 * 4)
    expect(streamed.outputBytes).toBe(whole.outputBytes)
    expect(streamed.outputBytes).toBe(deckSourceEstimateBytes(spanFrames, 2, REFERENCE_PREPARATION.ratio))
    expect(streamed.peakBytes).toBeLessThan(whole.peakBytes)
    // The streaming decoder holds the file while it decodes; a range read (WAV/AIFF, step 4) never does.
    expect(streamed.decodeStageBytes).toBe(24 * MB + streamed.decodedBytes)
    expect(estimatePreparationBytes({ ...mp3, windowed: true }).decodeStageBytes).toBe(streamed.decodedBytes)
    // A window end past the audio is the end of the audio.
    expect(estimatePreparationBytes({ ...mp3, spanEndSec: 9e9 }).outputBytes).toBe(estimatePreparationBytes({ ...mp3, spanEndSec: undefined }).outputBytes)
  })
  it('sizes the reference record: a ~72 MB deck source (Int16 window + plan), the decoded record, the larger stage', () => {
    const estimate = estimatePreparationBytes(REFERENCE_PREPARATION)
    // Ten minutes, stereo Float32 at 48 kHz.
    expect(estimate.decodedBytes).toBe(600 * 48000 * 2 * 4)
    // 1:30 to the window end at 7:46, stereo Int16 at 48 kHz, its scales and the plan (#16 step 6b).
    const spanFrames = Math.ceil(466 * 48000) - Math.floor(90 * 48000)
    const plan = (Math.ceil(Math.round(spanFrames * REFERENCE_PREPARATION.ratio) / 1024) + 1) * 4
    expect(estimate.outputBytes).toBe(spanFrames * 2 * 2 + Math.ceil(spanFrames / 256) * 4 + plan)
    expect(estimate.outputBytes / MB).toBeCloseTo(72.5, 1)
    expect(estimate.outputBytes).toBeLessThanOrEqual(REFERENCE_DECK_BYTES)
    expect(REFERENCE_PREPARATION_BYTES).toBe(estimate.outputBytes)
    expect(estimate.decodeStageBytes).toBe(106 * MB + estimate.decodedBytes)
    // The planner's mono mix and its decimated copy (Float32, 1.125 x 4 bytes a frame) are larger than the source.
    expect(estimate.stretchStageBytes).toBe(estimate.decodedBytes + Math.ceil(spanFrames * 4.5))
    expect(estimate.peakBytes).toBe(Math.max(estimate.decodeStageBytes, estimate.stretchStageBytes))
  })

  it('a deck source is about half the stretched Float32 buffer it replaces', () => {
    const frames = 376 * 48000
    const stretchedFloat32 = Math.round(frames * (128 / 126)) * 2 * 4
    const source = deckSourceEstimateBytes(frames, 2, 128 / 126)
    expect(source / stretchedFloat32).toBeGreaterThan(0.49)
    expect(source / stretchedFloat32).toBeLessThan(0.5)
    expect(deckSourceEstimateBytes(0, 2, 1)).toBe(0)
    expect(deckSourceEstimateBytes(frames, 6, 1)).toBe(deckSourceEstimateBytes(frames, 2, 1))
  })

  it('holds only the span up to the window end, and for a windowed decode neither the file nor the rest of the record', () => {
    // The reference WAV of the crate at its own rate: 1:30 to the Drop at 6:45 plus the 128-beat runway, 6.25 minutes.
    const input = { ...REFERENCE_PREPARATION, decodedRate: 44100, spanEndSec: 405 + (128 * 60) / 128 }
    const whole = estimatePreparationBytes(input)
    const windowed = estimatePreparationBytes({ ...input, windowed: true })
    const spanFrames = Math.ceil(input.spanEndSec * 44100) - Math.floor(90 * 44100)
    // The output is the span alone, either way (step 3), as a deck source (step 6b).
    expect(whole.outputBytes).toBe(deckSourceEstimateBytes(spanFrames, 2, REFERENCE_PREPARATION.ratio))
    expect(windowed.outputBytes).toBe(whole.outputBytes)
    // The platform path decodes the whole record after reading the whole file; the windowed one decodes the span only.
    expect(whole.decodedBytes).toBe(600 * 44100 * 2 * 4)
    expect(whole.decodeStageBytes).toBe(REFERENCE_PREPARATION.fileBytes + whole.decodedBytes)
    expect(windowed.decodedBytes).toBe(spanFrames * 2 * 4)
    expect(windowed.decodeStageBytes).toBe(windowed.decodedBytes)
    expect(windowed.stretchStageBytes).toBe(windowed.decodedBytes + Math.max(windowed.outputBytes, Math.ceil(spanFrames * 4.5)))
    expect(windowed.peakBytes).toBeLessThan(0.8 * whole.peakBytes)
    // A windowed decode keeps at most two channels; an end past the audio, or Infinity, is the end of the audio.
    expect(estimatePreparationBytes({ ...input, windowed: true, channels: 6 }).decodedBytes).toBe(windowed.decodedBytes)
    expect(estimatePreparationBytes({ ...input, spanEndSec: 10_000 }).outputBytes).toBe(estimatePreparationBytes({ ...input, spanEndSec: undefined }).outputBytes)
    expect(estimatePreparationBytes({ ...input, spanEndSec: Number.POSITIVE_INFINITY }).outputBytes).toBe(estimatePreparationBytes({ ...input, spanEndSec: undefined }).outputBytes)
  })

  it('counts the conversion to the deck rate: the converted span next to the decoded one, and a deck at that rate (0.1.3)', () => {
    const input = { fileBytes: 24 * MB, durationSec: 600, decodedRate: 44100, channels: 2, spanStartSec: 90, spanEndSec: 466, ratio: 1, windowed: true, holdsFile: true }
    const plain = estimatePreparationBytes(input)
    const converted = estimatePreparationBytes({ ...input, deckRate: 48000 })
    const spanAt = (rate: number): number => Math.ceil(466 * rate) - Math.floor(90 * rate)
    expect(converted.decodedBytes).toBe(plain.decodedBytes)
    expect(converted.decodeStageBytes - plain.decodeStageBytes).toBe(Math.ceil((spanAt(44100) * 48000) / 44100) * 2 * 4)
    // The deck is about 9% larger at 48 kHz than at 44.1 kHz.
    expect(converted.outputBytes / plain.outputBytes).toBeCloseTo(48000 / 44100, 2)
    // The same rate: nothing to convert.
    expect(estimatePreparationBytes({ ...input, deckRate: 44100 })).toEqual(plain)
  })

  it('keeps every channel for the decode and at most two for the stretch', () => {
    const stereo = estimatePreparationBytes({ ...REFERENCE_PREPARATION, channels: 2 })
    const six = estimatePreparationBytes({ ...REFERENCE_PREPARATION, channels: 6 })
    expect(six.decodedBytes).toBe(3 * stereo.decodedBytes)
    expect(six.outputBytes).toBe(stereo.outputBytes)
  })

  it('assumes ten minutes when the length is not known yet, and copes with nonsense', () => {
    const unknown = estimatePreparationBytes({ ...REFERENCE_PREPARATION, durationSec: undefined })
    expect(unknown.decodedBytes).toBe(estimatePreparationBytes(REFERENCE_PREPARATION).decodedBytes)
    const odd = estimatePreparationBytes({ fileBytes: -5, durationSec: -1, decodedRate: 0, channels: Number.NaN, spanStartSec: 9e9, ratio: Number.NaN })
    expect(Number.isFinite(odd.peakBytes)).toBe(true)
    expect(odd.outputBytes).toBe(0)
    expect(odd.decodeStageBytes).toBe(odd.decodedBytes)
  })
})

describe('budget tiers', () => {
  it('derives the limits from the measured deck and the reference preparation', () => {
    const preparation = REFERENCE_PREPARATION_BYTES
    expect(limitFor('low')).toBe(2 * REFERENCE_DECK_BYTES + REFERENCE_AUDITION_BYTES + preparation)
    expect(limitFor('standard')).toBe(2 * REFERENCE_DECK_BYTES + REFERENCE_AUDITION_BYTES + preparation)
    expect(limitFor('standard')).toBeGreaterThan(3 * REFERENCE_DECK_BYTES + preparation)
    // #16 step 6c: on an 8 GB machine Prepare's audition loads while a set plays its two decks and prepares the next
    // record (the old low tier, 2·D + P = 233 MB, could not hold it). The tiers differ in the spare, not the limit.
    expect(limitFor('low') - 2 * REFERENCE_DECK_BYTES - preparation).toBeGreaterThanOrEqual(REFERENCE_AUDITION_BYTES)
    expect(limitFor('low')).toBeGreaterThanOrEqual(3 * 74 * MB)
    expect(Math.round(limitFor('low') / MB)).toBe(405)
    expect(Math.round(limitFor('standard') / MB)).toBe(405)
  })

  it('puts an "8 GB" machine on the low tier and anything larger on the standard one', () => {
    expect(budgetFor(7.8 * GIB).tier).toBe('low')
    expect(budgetFor(LOW_TIER_MAX_SYSTEM_BYTES).tier).toBe('low')
    expect(budgetFor(16 * GIB).tier).toBe('standard')
    expect(budgetFor(64 * GIB)).toEqual({ tier: 'standard', limitBytes: limitFor('standard'), systemMemoryBytes: 64 * GIB, forced: false })
  })

  it('gives unknown memory the standard tier, and honours a forced tier', () => {
    expect(budgetFor(null)).toMatchObject({ tier: 'standard', systemMemoryBytes: null, forced: false })
    expect(budgetFor(0).tier).toBe('standard')
    expect(budgetFor(64 * GIB, 'low')).toMatchObject({ tier: 'low', limitBytes: limitFor('low'), forced: true })
    expect(budgetFor(4 * GIB, 'standard')).toMatchObject({ tier: 'standard', forced: true })
  })
})

describe('AudioMemoryLedger: accounting', () => {
  it('adds, resizes, re-kinds and releases, and remembers the peak', () => {
    const { ledger } = harness()
    ledger.add({ id: 'a', kind: 'deck', bytes: 200 * MB })
    ledger.add({ id: 'b', kind: 'ready', bytes: 100 * MB })
    expect(ledger.usedBytes).toBe(300 * MB)
    ledger.resize('b', 150 * MB)
    ledger.setKind('b', 'spare')
    expect(ledger.snapshot().byKind).toMatchObject({ deck: 200 * MB, spare: 150 * MB, ready: 0 })
    ledger.release('a')
    ledger.release('a')
    ledger.resize('missing', 5)
    expect(ledger.usedBytes).toBe(150 * MB)
    expect(ledger.peakBytes).toBe(350 * MB)
    expect(ledger.fits(850 * MB)).toBe(true)
    expect(ledger.fits(851 * MB)).toBe(false)
  })

  it('counts each excursion over the limit once', () => {
    const { ledger } = harness(100 * MB)
    ledger.add({ id: 'a', kind: 'deck', bytes: 90 * MB })
    ledger.add({ id: 'b', kind: 'deck', bytes: 20 * MB })
    ledger.add({ id: 'c', kind: 'deck', bytes: 20 * MB })
    expect(ledger.snapshot().stats.overBudget).toBe(1)
    ledger.release('c')
    ledger.release('b')
    ledger.add({ id: 'd', kind: 'deck', bytes: 50 * MB })
    expect(ledger.snapshot().stats.overBudget).toBe(2)
    expect(ledger.peakBytes).toBe(140 * MB)
  })

  it('releases every entry of one owner', () => {
    const { ledger } = harness()
    ledger.add({ id: 'engine1:deck:1', kind: 'deck', bytes: 1 })
    ledger.add({ id: 'engine1:prepared:x', kind: 'ready', bytes: 2 })
    ledger.add({ id: 'audition:1', kind: 'audition', bytes: 4 })
    ledger.releaseAll('engine1:')
    expect(ledger.usedBytes).toBe(4)
  })

  it('starts "this session" again on resetPeak', () => {
    const { ledger } = harness()
    ledger.add({ id: 'a', kind: 'deck', bytes: 300 * MB })
    ledger.release('a')
    ledger.add({ id: 'b', kind: 'deck', bytes: 10 * MB })
    ledger.resetPeak()
    expect(ledger.peakBytes).toBe(10 * MB)
  })
})

describe('AudioMemoryLedger: admission', () => {
  it('admits at once what fits, and reserves it', async () => {
    const { ledger } = harness()
    const admission = await ledger.admit(request('p', 400 * MB))
    expect(admission).toMatchObject({ waitedMs: 0, reasons: [], overBudget: false })
    expect(ledger.bytesOf('p')).toBe(400 * MB)
    expect(ledger.snapshot().slot).toEqual({ priority: 'deck', title: 'p' })
    admission.done()
    admission.done()
    expect(ledger.snapshot().slot).toBeNull()
    // done() gives the slot back; the reservation stays until it is released.
    expect(ledger.usedBytes).toBe(400 * MB)
  })

  it('runs one heavy job at a time: the second waits for the first to be done', async () => {
    const { ledger, advance } = harness()
    const first = await ledger.admit(request('a', 10 * MB))
    let second: Awaited<ReturnType<typeof ledger.admit>> | null = null
    void ledger.admit(request('b', 10 * MB)).then((admission) => (second = admission))
    await flush()
    expect(second).toBeNull()
    advance(1500)
    await flush()
    expect(second).toBeNull()
    first.done()
    await flush()
    expect(second).toMatchObject({ waitedMs: 1500, reasons: ['slot'] })
    expect(ledger.snapshot().stats).toMatchObject({ admissions: 2, waits: 1, longestWaitMs: 1500 })
  })

  it('lets a deck go before Prepare and the analysis, whoever asked first', async () => {
    const { ledger } = harness()
    const holder = await ledger.admit(request('holder', 0))
    const order: string[] = []
    const take = (id: string, priority: AdmissionRequest['priority']) =>
      ledger.admit(request(id, 0, { priority })).then((admission) => {
        order.push(id)
        admission.done()
      })
    const all = Promise.all([take('analysis', 'analysis'), take('audition', 'audition'), take('deck-1', 'deck'), take('deck-2', 'deck')])
    holder.done()
    await all
    expect(order).toEqual(['deck-1', 'deck-2', 'audition', 'analysis'])
  })

  it("holds Prepare's audition decode back while the engine prepares a deck (step 1's 1.7 GB peak)", async () => {
    const { ledger } = harness()
    const deck = await ledger.admit(request('deck', 430 * MB))
    const waits: (WaitReason | null)[] = []
    let audition = false
    void ledger
      .admit({ entry: { id: 'audition', kind: 'audition', bytes: 300 * MB }, priority: 'audition', platformDecode: true, onWait: (reason) => waits.push(reason) })
      .then(() => (audition = true))
    await flush()
    expect(audition).toBe(false)
    expect(waits).toEqual(['slot'])
    deck.done()
    await flush()
    expect(audition).toBe(true)
    expect(waits).toEqual(['slot', null])
  })

  it("takes the slot back from Prepare's audition for a deck needed soon, once, and lets the audition ask again behind it (#16)", async () => {
    const { ledger, advance } = harness()
    const lines: string[] = []
    ledger.onLog((line) => lines.push(line))
    let preempted = 0
    const audition = await ledger.admit({
      entry: { id: 'audition', kind: 'audition', bytes: 173 * MB, title: 'Ten Minutes M4A' },
      priority: 'audition',
      platformDecode: true,
      onPreempt: () => preempted++,
    })
    // A deck that is not needed soon waits its turn: the audition's decode is not thrown away for it.
    let soon = false
    let deckIn = false
    const deck = ledger.admit(request('Next Record', 73 * MB, { urgent: () => soon })).then((admission) => {
      deckIn = true
      return admission
    })
    await flush()
    expect(preempted).toBe(0)
    expect(deckIn).toBe(false)
    // Needed soon now: the next poll asks the audition to give the slot back, once however often it polls.
    soon = true
    advance(100)
    advance(100)
    await flush()
    expect(preempted).toBe(1)
    expect(ledger.snapshot().stats.preemptions).toBe(1)
    expect(lines.some((line) => line.includes('Prepare\'s audition of "Ten Minutes M4A" stopped loading so that "Next Record" loads first'))).toBe(true)
    // The audition stops: gives the slot back and its reservation, and asks again; the deck goes first.
    audition.done()
    ledger.release('audition')
    let again = false
    void ledger.admit({ entry: { id: 'audition-2', kind: 'audition', bytes: 173 * MB }, priority: 'audition', platformDecode: true }).then(() => (again = true))
    await flush()
    expect(deckIn).toBe(true)
    expect(again).toBe(false)
    ;(await deck).done()
    await flush()
    expect(again).toBe(true)
  })

  it('never takes the slot back from a deck, or from a holder that did not offer it', async () => {
    const { ledger, advance } = harness()
    let preempted = 0
    const first = await ledger.admit(request('first', 10 * MB, { onPreempt: () => preempted++ }))
    const second = ledger.admit(request('second', 10 * MB, { urgent: () => true }))
    advance(100)
    await flush()
    expect(preempted).toBe(0)
    first.done()
    ;(await second).done()
    const analysis = await ledger.admit({ entry: { id: 'analysis', kind: 'analysis', bytes: 0 }, priority: 'analysis', platformDecode: true })
    void ledger.admit(request('third', 10 * MB, { urgent: () => true }))
    advance(100)
    await flush()
    expect(ledger.snapshot().stats.preemptions).toBe(0)
    analysis.done()
  })

  it('holds a platform decode back while a blend plays, unless its record is needed soon', async () => {
    const { ledger, advance } = harness()
    let blending = true
    ledger.addBlendSource(() => blending)
    let urgent = false
    let platform = false
    let own = false
    void ledger.admit(request('own', 0)).then((admission) => {
      own = true
      admission.done()
    })
    await flush()
    // The app's own decoders (WAV, AIFF) do not wait for the blend.
    expect(own).toBe(true)
    void ledger.admit(request('mp3', 0, { platformDecode: true, urgent: () => urgent })).then((admission) => {
      platform = true
      expect(admission.reasons).toEqual(['blend'])
    })
    advance(100)
    await flush()
    expect(platform).toBe(false)
    urgent = true
    advance(100)
    await flush()
    expect(platform).toBe(true)
    expect(ledger.snapshot().stats.platformDecodes).toBe(1)
    blending = false
  })

  it('goes ahead when the blend ends, found by the poll', async () => {
    const { ledger, advance, polling } = harness()
    let blending = true
    ledger.addBlendSource(() => blending)
    let admitted = false
    void ledger.admit(request('ogg', 0, { platformDecode: true })).then(() => (admitted = true))
    await flush()
    expect(polling()).toBe(true)
    blending = false
    advance(100)
    await flush()
    expect(admitted).toBe(true)
    expect(polling()).toBe(false)
  })

  it('lets spares go before waiting for memory, and waits for audio that goes by itself', async () => {
    const { ledger } = harness(1000 * MB)
    ledger.add({ id: 'outgoing', kind: 'deck', bytes: 300 * MB })
    ledger.add({ id: 'current', kind: 'deck', bytes: 300 * MB })
    ledger.add({ id: 'spare', kind: 'spare', bytes: 200 * MB })
    const asked: number[] = []
    ledger.addRoomMaker((shortfall) => {
      asked.push(shortfall)
      if (!ledger.has('spare')) return 0
      ledger.release('spare')
      return 200 * MB
    })
    let admission: Awaited<ReturnType<typeof ledger.admit>> | null = null
    void ledger.admit(request('next', 430 * MB, { canFreeBytes: () => true })).then((granted) => (admission = granted))
    await flush()
    expect(asked[0]).toBe(230 * MB)
    expect(ledger.has('spare')).toBe(false)
    expect(admission).toBeNull()
    // The blend ends; its outgoing deck is handed back.
    ledger.release('outgoing')
    await flush()
    expect(admission).toMatchObject({ reasons: ['memory'], overBudget: false })
    expect(ledger.usedBytes).toBe(730 * MB)
    expect(ledger.peakBytes).toBeLessThanOrEqual(ledger.limitBytes)
  })

  it('never holds a deck back for memory that waiting cannot free: it goes over, counted', async () => {
    const { ledger } = harness(500 * MB)
    ledger.add({ id: 'audition', kind: 'audition', bytes: 300 * MB })
    const admission = await ledger.admit(request('next', 430 * MB, { canFreeBytes: () => false }))
    expect(admission.overBudget).toBe(true)
    expect(ledger.peakBytes).toBe(730 * MB)
    expect(ledger.snapshot().stats.overBudget).toBe(1)
  })

  it('tells its listeners whether going over was allowed by the caller (mayExceed) or not (a deck)', async () => {
    const { ledger } = harness(500 * MB)
    const causes: boolean[] = []
    ledger.onOverBudget((_snapshot, cause) => causes.push(cause.allowed))
    ledger.add({ id: 'held', kind: 'audition', bytes: 300 * MB })
    const analysis = await ledger.admit({ entry: { id: 'analysis', kind: 'analysis', bytes: 430 * MB }, priority: 'analysis', platformDecode: false, canFreeBytes: () => false, mayExceed: () => true })
    expect(analysis.overBudget).toBe(true)
    analysis.done()
    ledger.release('analysis')
    const deck = await ledger.admit(request('next', 430 * MB, { canFreeBytes: () => false }))
    expect(deck.overBudget).toBe(true)
    deck.done()
    ledger.release('next')
    // Added outside an admission: never allowed.
    ledger.add({ id: 'kept', kind: 'analysis', bytes: 400 * MB })
    expect(causes).toEqual([true, false, false])
  })

  it('does not let an allowed excursion hide a load that grows the ledger while it is still over', async () => {
    const { ledger } = harness(500 * MB)
    const causes: boolean[] = []
    ledger.onOverBudget((_snapshot, cause) => causes.push(cause.allowed))
    const analysis = await ledger.admit({ entry: { id: 'analysis', kind: 'analysis', bytes: 600 * MB }, priority: 'analysis', platformDecode: false, canFreeBytes: () => false, mayExceed: () => true })
    expect(causes).toEqual([true])
    // Shrinking while over is no new excursion; growing past where it was, outside an allowed grant, is.
    ledger.resize('analysis', 550 * MB)
    expect(causes).toEqual([true])
    ledger.add({ id: 'cache', kind: 'analysis', bytes: 100 * MB })
    expect(causes).toEqual([true, false])
    // Once reported, further growth in the same excursion is not reported again.
    ledger.add({ id: 'more', kind: 'analysis', bytes: 10 * MB })
    expect(causes).toEqual([true, false])
    analysis.done()
    ledger.release('analysis')
    ledger.release('cache')
    ledger.release('more')
    expect(ledger.snapshot().usedBytes).toBe(0)
  })

  it('goes over for a deck that is needed now, even when waiting could free the room', async () => {
    const { ledger } = harness(500 * MB)
    ledger.add({ id: 'outgoing', kind: 'deck', bytes: 300 * MB })
    const admission = await ledger.admit(request('next', 430 * MB, { canFreeBytes: () => true, urgent: () => true }))
    expect(admission.overBudget).toBe(true)
  })

  it('keeps Prepare waiting for memory, and admits it once the set lets go of a record', async () => {
    const { ledger } = harness(500 * MB)
    ledger.add({ id: 'deck', kind: 'deck', bytes: 400 * MB })
    const waits: (WaitReason | null)[] = []
    let admitted = false
    void ledger
      .admit({ entry: { id: 'audition', kind: 'audition', bytes: 300 * MB }, priority: 'audition', platformDecode: false, canFreeBytes: () => false, onWait: (r) => waits.push(r) })
      .then(() => (admitted = true))
    await flush()
    expect(admitted).toBe(false)
    expect(waits).toEqual(['memory'])
    ledger.resize('deck', 150 * MB)
    await flush()
    expect(admitted).toBe(true)
    expect(ledger.peakBytes).toBeLessThanOrEqual(500 * MB)
  })

  it("lets Prepare's audition load during a set on an 8 GB machine, and the next deck's preparation after it (#16 step 6c)", async () => {
    const ledger = new AudioMemoryLedger(budgetFor(7.8 * GIB))
    expect(ledger.snapshot().tier).toBe('low')
    // A set in a blend: two decks of the reference size on the worklet. Prepare must not go over while it plays.
    ledger.add({ id: 'outgoing', kind: 'deck', bytes: REFERENCE_DECK_BYTES })
    ledger.add({ id: 'incoming', kind: 'deck', bytes: REFERENCE_DECK_BYTES })
    const waits: (WaitReason | null)[] = []
    const audition = await ledger.admit({
      entry: { id: 'audition', kind: 'audition', bytes: REFERENCE_AUDITION_BYTES },
      priority: 'audition',
      platformDecode: false,
      canFreeBytes: () => false,
      mayExceed: () => false,
      onWait: (reason) => waits.push(reason),
    })
    expect(waits).toEqual([])
    expect(audition.reasons).toEqual([])
    audition.done()
    // The next record's preparation still fits next to it, without waiting and without going over.
    const preparation = await ledger.admit(request('next', REFERENCE_PREPARATION_BYTES, { canFreeBytes: () => false }))
    expect(preparation.reasons).toEqual([])
    expect(preparation.overBudget).toBe(false)
    preparation.done()
    expect(ledger.peakBytes).toBeLessThanOrEqual(ledger.limitBytes)
  })

  it('lets Prepare go over the budget when no set is playing and waiting cannot help', async () => {
    const { ledger, advance } = harness(500 * MB)
    ledger.add({ id: 'primed', kind: 'ready', bytes: 400 * MB })
    let setPlaying = true
    let admitted: Awaited<ReturnType<typeof ledger.admit>> | null = null
    void ledger
      .admit({ entry: { id: 'audition', kind: 'audition', bytes: 300 * MB }, priority: 'audition', platformDecode: false, canFreeBytes: () => false, mayExceed: () => !setPlaying })
      .then((admission) => (admitted = admission))
    await flush()
    expect(admitted).toBeNull()
    setPlaying = false
    advance(100)
    await flush()
    expect(admitted).toMatchObject({ overBudget: true, reasons: ['memory'] })
  })

  // As Prepare's audition and the analysis ask: without a canFreeBytes of their own (a review found that the
  // mayExceed above was never consulted for them, and a record too large for the budget waited forever).
  it('without canFreeBytes, lets a request that may exceed go when no deck holds memory that could go', async () => {
    const { ledger } = harness(500 * MB)
    ledger.add({ id: 'kept-audition', kind: 'audition', bytes: 300 * MB })
    const admission = await ledger.admit({ entry: { id: 'long-mix', kind: 'analysis', bytes: 1400 * MB }, priority: 'analysis', platformDecode: false, mayExceed: () => true })
    expect(admission.overBudget).toBe(true)
  })

  it('without canFreeBytes, waits while decks that will go could free the room, then goes when the set has stopped', async () => {
    const { ledger, advance } = harness(500 * MB)
    ledger.add({ id: 'deck-a', kind: 'deck', bytes: 200 * MB })
    ledger.add({ id: 'deck-b', kind: 'deck', bytes: 200 * MB })
    let admitted: Awaited<ReturnType<typeof ledger.admit>> | null = null
    void ledger
      .admit({ entry: { id: 'a', kind: 'analysis', bytes: 300 * MB }, priority: 'analysis', platformDecode: false, mayExceed: () => ledger.bytesOfKind('deck') === 0 })
      .then((admission) => (admitted = admission))
    await flush()
    expect(admitted).toBeNull()
    // One deck goes: the room is there, within the budget.
    ledger.release('deck-a')
    await flush()
    expect(admitted).toMatchObject({ overBudget: false, reasons: ['memory'] })
    // Too large for the room the decks could ever free: waits during the set, goes once no deck is held.
    let large: Awaited<ReturnType<typeof ledger.admit>> | null = null
    ;(admitted as unknown as Awaited<ReturnType<typeof ledger.admit>>).done()
    ledger.release('a')
    void ledger
      .admit({ entry: { id: 'b', kind: 'analysis', bytes: 900 * MB }, priority: 'analysis', platformDecode: false, mayExceed: () => ledger.bytesOfKind('deck') === 0 })
      .then((admission) => (large = admission))
    await flush()
    expect(large).toBeNull()
    ledger.release('deck-b')
    advance(100)
    await flush()
    expect(large).toMatchObject({ overBudget: true })
  })

  it('checks waiting requests against a new budget at once', async () => {
    const { ledger } = harness(100 * MB)
    let admitted = false
    void ledger.admit(request('big', 200 * MB, { priority: 'analysis' })).then(() => (admitted = true))
    await flush()
    expect(admitted).toBe(false)
    ledger.setBudget({ tier: 'standard', limitBytes: 300 * MB, systemMemoryBytes: null, forced: false })
    await flush()
    expect(admitted).toBe(true)
  })

  it('drops a cancelled request from the queue and lets the next one through', async () => {
    const { ledger, polling } = harness()
    const holder = await ledger.admit(request('holder', 0))
    const abort = new AbortController()
    const cancelled = ledger.admit(request('cancelled', 0, { signal: abort.signal }))
    let next = false
    void ledger.admit(request('next', 0)).then(() => (next = true))
    abort.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    holder.done()
    await flush()
    expect(next).toBe(true)
    expect(polling()).toBe(false)
    await expect(ledger.admit(request('late', 0, { signal: abort.signal }))).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('logs to every listener, and a failing listener stops nobody', () => {
    const { ledger } = harness()
    const lines: string[] = []
    ledger.onLog(() => {
      throw new Error('boom')
    })
    const off = ledger.onLog((line) => lines.push(line))
    ledger.log('one')
    off()
    ledger.log('two')
    expect(lines).toEqual(['one'])
  })
})

describe('waitedForText', () => {
  it('says what a wait was for in the session log’s words', () => {
    expect(waitedForText(['blend'])).toBe('the transition to finish')
    expect(waitedForText(['slot', 'memory'])).toBe('another record to finish loading, then memory')
    expect(waitedForText([])).toBe('nothing')
  })
})
