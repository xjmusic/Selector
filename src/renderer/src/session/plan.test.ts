import { describe, expect, it } from 'vitest'
import { gainsAt, planTransition } from '@core/transition'
import { audioEndMasterBeat } from '@core/timeline'
import { buildRecord, libraryOf, makePlaylist, playOf, standardSpec } from '@core/testing/fixtures'
import { BANDS } from '@shared/types'
import type { Transition } from '@shared/types'
import { LATE_FADE_IN_BEATS, MIN_LATE_WINDOW_BEATS, choiceWindowSec, coarseLock, delayTransition, describeUnplayablePlaylist, lockInfoOf, playlistReadiness } from './plan'

function plannedTransition(): { transition: Transition; outgoingAudioEnd: number } {
  const a = buildRecord(standardSpec('a'))
  const b = buildRecord(standardSpec('b', { tonic: 4 }))
  const outgoing = playOf(a, 0)
  const incoming = playOf(b, 96)
  const transition = planTransition({ id: 't', outgoing, incoming, outgoingAnalysis: a.analysis, incomingAnalysis: b.analysis, beatsPerBar: 4 })
  return { transition, outgoingAudioEnd: audioEndMasterBeat(outgoing) }
}

const points = (transition: Transition): number[] => BANDS.flatMap((band) => [transition.moves[band].outStart, transition.moves[band].outEnd, transition.moves[band].inStart, transition.moves[band].inEnd])

describe('delayTransition', () => {
  it('leaves a transition alone when the deck was on in time', () => {
    const { transition, outgoingAudioEnd } = plannedTransition()
    expect(delayTransition(transition, transition.startMasterBeat, outgoingAudioEnd)).toBe(transition)
    expect(delayTransition(transition, transition.startMasterBeat - 3, outgoingAudioEnd)).toBe(transition)
  })

  it('compresses the planned moves into what is left of the window, keeping their order', () => {
    const { transition, outgoingAudioEnd } = plannedTransition()
    expect(transition.startMasterBeat).toBe(96)
    expect(transition.endMasterBeat).toBe(128)
    const join = 110.5
    const delayed = delayTransition(transition, join, outgoingAudioEnd)
    expect(delayed.id).toBe(transition.id)
    expect(delayed.startMasterBeat).toBe(96)
    expect(delayed.endMasterBeat).toBe(128)
    for (const beat of points(delayed)) {
      expect(beat).toBeGreaterThanOrEqual(join)
      expect(beat).toBeLessThanOrEqual(128)
    }
    for (const band of BANDS) {
      const before = transition.moves[band]
      const after = delayed.moves[band]
      expect(Math.sign(after.outEnd - after.inStart)).toBe(Math.sign(before.outEnd - before.inStart))
      expect(after.outStart).toBeLessThanOrEqual(after.outEnd)
      expect(after.inStart).toBeLessThanOrEqual(after.inEnd)
      expect(gainsAt(after, 128)).toEqual({ out: 0, in: 1 })
    }
    // README 9i: still never two basses at once.
    for (let beat = 96; beat <= 128; beat += 0.125) {
      const low = gainsAt(delayed.moves.low, beat)
      expect(Math.min(low.out, low.in)).toBe(0)
    }
    expect(delayed.lowSwapMasterBeat).toBe(delayed.moves.low.outEnd)
    expect(delayed.rationale.length).toBe(transition.rationale.length + 1)
    expect(delayed.rationale[delayed.rationale.length - 1]).toContain('14.5 beats late')
  })

  it('borrows from the outgoing audio when almost nothing of the window is left', () => {
    const { transition, outgoingAudioEnd } = plannedTransition()
    const delayed = delayTransition(transition, 127, outgoingAudioEnd)
    expect(delayed.endMasterBeat).toBe(127 + MIN_LATE_WINDOW_BEATS)
    expect(Math.min(...points(delayed))).toBe(127)
    expect(Math.max(...points(delayed))).toBe(127 + MIN_LATE_WINDOW_BEATS)

    const past = delayTransition(transition, 140, outgoingAudioEnd)
    expect(past.endMasterBeat).toBe(144)
    // …but never beyond the audio the outgoing record has.
    const tight = delayTransition(transition, 127, 129)
    expect(tight.endMasterBeat).toBe(129)
    expect(Math.max(...points(tight))).toBe(129)
  })

  it('fades the record in on its own when the outgoing one is over', () => {
    const { transition, outgoingAudioEnd } = plannedTransition()
    const delayed = delayTransition(transition, outgoingAudioEnd + 3, outgoingAudioEnd)
    for (const band of BANDS) {
      expect(delayed.moves[band]).toMatchObject({ inStart: outgoingAudioEnd + 3, inEnd: outgoingAudioEnd + 3 + LATE_FADE_IN_BEATS })
      expect(gainsAt(delayed.moves[band], outgoingAudioEnd + 3 + LATE_FADE_IN_BEATS).in).toBe(1)
    }
    expect(delayed.endMasterBeat).toBe(outgoingAudioEnd + 3 + LATE_FADE_IN_BEATS)
    const neverSounded = delayTransition(transition, 100, Number.NEGATIVE_INFINITY)
    expect(neverSounded.moves.low.inStart).toBe(100)
  })

  it('keeps the mark of a move a human placed', () => {
    const { transition, outgoingAudioEnd } = plannedTransition()
    const edited: Transition = { ...transition, moves: { ...transition.moves, high: { ...transition.moves.high, edited: true } } }
    const delayed = delayTransition(edited, 100, outgoingAudioEnd)
    expect(delayed.moves.high.edited).toBe(true)
    expect(delayed.moves.low.edited).toBeUndefined()
  })
})

describe('lockInfoOf', () => {
  const upcoming = { id: 'play-2' }
  const transition = { id: 'tr-1', startMasterBeat: 96 }

  it('counts down to the lock and to the transition', () => {
    const lock = lockInfoOf(upcoming, transition, 32, 40.5, 120)
    expect(lock).toEqual({
      playId: 'play-2',
      transitionId: 'tr-1',
      locked: false,
      choiceClosed: false,
      lockMasterBeat: 64,
      startMasterBeat: 96,
      beatsUntilLock: 23.5,
      secondsUntilLock: 11.75,
      beatsUntilStart: 55.5,
      secondsUntilStart: 27.75,
    })
    expect(coarseLock(lock)).toMatchObject({ beatsUntilLock: 24, secondsUntilLock: 12, beatsUntilStart: 56, secondsUntilStart: 28 })
  })

  it('closes the choice loadLeadBeats before the lock, without moving the lock (#16)', () => {
    expect(lockInfoOf(upcoming, transition, 32, 47.9, 120, 16)).toMatchObject({ locked: false, choiceClosed: false, lockMasterBeat: 64 })
    expect(lockInfoOf(upcoming, transition, 32, 48, 120, 16)).toMatchObject({ locked: false, choiceClosed: true, lockMasterBeat: 64, beatsUntilLock: 16 })
    expect(lockInfoOf(upcoming, transition, 32, 64, 120, 16)).toMatchObject({ locked: true, choiceClosed: true })
    expect(lockInfoOf(upcoming, transition, 32, 63, 120)).toMatchObject({ locked: false, choiceClosed: false })
  })

  it('is locked from the lock beat on, and has nothing to say without a plan', () => {
    expect(lockInfoOf(upcoming, transition, 32, 64, 120)).toMatchObject({ locked: true, beatsUntilLock: 0, beatsUntilStart: 32 })
    expect(lockInfoOf(upcoming, transition, 32, 100, 120)).toMatchObject({ locked: true, beatsUntilLock: 0, beatsUntilStart: 0, secondsUntilStart: 0 })
    expect(lockInfoOf(undefined, transition, 32, 0, 120)).toBeNull()
    expect(lockInfoOf(upcoming, undefined, 32, 0, 120)).toBeNull()
    expect(coarseLock(null)).toBeNull()
  })
})

describe('describeUnplayablePlaylist', () => {
  it('counts how far each record is and says what to do next', () => {
    const lib = libraryOf(['a', 'b', 'c', 'd'].map((id) => buildRecord(standardSpec(id))))
    delete lib.records[0].audio
    delete lib.records[1].audio
    lib.records[2].prep = { ...lib.records[2].prep, confirmed: false }
    const all = playlistReadiness(lib.playlist, lib.records, (id) => lib.analyses.get(id))
    expect(all).toEqual({ total: 4, wanted: 2, acquired: 1, prepared: 1, preparedWithoutAnalysis: 0 })

    const unprepared = makePlaylist('p2', ['a', 'b', 'c', 'ghost'])
    const readiness = playlistReadiness(unprepared, lib.records, (id) => lib.analyses.get(id))
    expect(readiness).toEqual({ total: 3, wanted: 2, acquired: 1, prepared: 0, preparedWithoutAnalysis: 0 })
    const message = describeUnplayablePlaylist({ name: 'Friday' }, readiness)
    expect(message).toContain('"Friday" has no playable record')
    expect(message).toContain('of 3 records, 2 wanted (no audio yet), 1 acquired (audio, but not prepared), 0 prepared')
    expect(message).toContain('Open an acquired record in Prepare')

    const onlyWanted = playlistReadiness(makePlaylist('p3', ['a']), lib.records, () => null)
    expect(describeUnplayablePlaylist({ name: 'Wishlist' }, onlyWanted)).toContain('Get the audio for a record first')
    expect(describeUnplayablePlaylist({ name: 'Empty' }, playlistReadiness(makePlaylist('p4', []), lib.records, () => null))).toContain('is empty')

    const noAnalysis = playlistReadiness(makePlaylist('p5', ['d']), lib.records, () => null)
    expect(noAnalysis.preparedWithoutAnalysis).toBe(1)
    expect(describeUnplayablePlaylist({ name: 'Cold' }, noAnalysis)).toContain('its analysis is missing or out of date')
  })
})

describe('choiceWindowSec', () => {
  it('counts from the moment the record plays alone to the lock', () => {
    // 32 beats at 128 BPM = 15 s: a short record.
    expect(choiceWindowSec(132, 100, 128)).toBeCloseTo(15, 9)
    expect(choiceWindowSec(90, 100, 128)).toBe(0)
    expect(choiceWindowSec(132, undefined, 128)).toBeNull()
  })
})
