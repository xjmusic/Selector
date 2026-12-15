import { describe, expect, it } from 'vitest'
import { BANDS, DEFAULT_SETTINGS } from '@shared/types'
import type { Play, RecordId, SessionState, Settings } from '@shared/types'
import {
  MAX_LOG_ENTRIES,
  MAX_PLAYS,
  OPENING_RUN_UP_BARS,
  SessionPlanner,
  openingStartBeat,
  masterBeatOf,
  playEndMasterBeat,
  playStartMasterBeat,
  primeDropMasterBeat,
  recordBeatOf,
  sessionBarBeat,
  moveEditMessage,
} from './session'
import { LATE_RUNWAY_BEATS, audioEndMasterBeat, audioEndRecordBeat, mixOutEndRecordBeat, playableEndMasterBeat, playableEndRecordBeat } from './timeline'
import { LATE_FADE_IN_BEATS, bandGainsAt, gainsAt, isValidMove } from './transition'
import { buildRecord, libraryOf, makePlaylist, playOf, randomLibrary, seededRng, standardSpec } from './testing/fixtures'
import type { TestLibrary } from './testing/fixtures'

function plannerFor(lib: TestLibrary, seed = 1, settings: Partial<Settings> = {}): SessionPlanner {
  return new SessionPlanner({
    settings: { ...DEFAULT_SETTINGS, ...settings },
    rng: seededRng(seed),
    getLibrary: () => lib,
    getAnalysis: (id) => lib.analyses.get(id),
  })
}

/**
 * Invariants that must hold for every snapshot of a playing session.
 * `fromPlay` limits the per-play checks to the newest plays, for long simulations.
 */
function expectConsistent(state: SessionState, fromPlay = 0): void {
  expect(state.transitions).toHaveLength(Math.max(0, state.plays.length - 1))
  expect(state.plays.length).toBeLessThanOrEqual(MAX_PLAYS)
  expect(state.log.length).toBeLessThanOrEqual(MAX_LOG_ENTRIES)
  state.plays.forEach((play, i) => {
    // A play never runs past what its deck holds: the late runway after its mix-out, or the end of its audio (#16).
    expect(playEndMasterBeat(play)).toBeLessThanOrEqual(playableEndMasterBeat(play))
    // Only the opening record of a session may start inside its Preprime Break (see OPENING_RUN_UP_BARS).
    if (play.id === 'play-1') {
      expect(play.startRecordBeat).toBe(openingStartBeat(play.prime, 4))
      expect(playStartMasterBeat(play)).toBe(0)
    } else {
      expect(play.startRecordBeat).toBe(play.prime.preprimeBreakBeat)
      expect(playStartMasterBeat(play)).toBe(play.anchorMasterBeat)
    }
    expect(play.selection.chosen).toBe(play.recordId)
    if (i === 0 || i < fromPlay) return
    const previous = state.plays[i - 1]
    const transition = state.transitions[i - 1]
    // README 9f: this Preprime Break sits exactly on the previous Postprime Break
    expect(play.anchorMasterBeat).toBe(masterBeatOf(previous, previous.prime.postprimeBreakBeat))
    expect(masterBeatOf(play, play.prime.preprimeBreakBeat)).toBe(masterBeatOf(previous, previous.prime.postprimeBreakBeat))
    expect(transition.fromPlayId).toBe(previous.id)
    expect(transition.toPlayId).toBe(play.id)
    expect(transition.startMasterBeat).toBe(play.anchorMasterBeat)
    // README 9e: nothing else sounds once the Prime Drop arrives, until the next transition starts
    expect(primeDropMasterBeat(play)).toBeGreaterThanOrEqual(transition.endMasterBeat)
    expect(playEndMasterBeat(previous)).toBe(transition.endMasterBeat)
    expect(playEndMasterBeat(previous)).toBeLessThanOrEqual(audioEndMasterBeat(previous))
    expect(playEndMasterBeat(previous)).toBeLessThanOrEqual(primeDropMasterBeat(play))
    // the previous record's own prime drop finished before this transition began
    expect(masterBeatOf(previous, previous.prime.primeDropBeat)).toBeLessThan(transition.startMasterBeat)
    for (const band of BANDS) {
      const move = transition.moves[band]
      expect(isValidMove(transition, band, move)).toBe(true)
      expect(gainsAt(move, transition.endMasterBeat)).toEqual({ out: 0, in: 1 })
    }
    for (let beat = transition.startMasterBeat; beat <= transition.endMasterBeat; beat += 0.5) {
      const g = gainsAt(transition.moves.low, beat)
      expect(Math.min(g.out, g.in)).toBe(0)
    }
  })
}

describe('timeline helpers', () => {
  it('convert between record and master beats around the anchor', () => {
    const play = playOf(buildRecord(standardSpec('a')), 1000)
    expect(masterBeatOf(play, play.prime.preprimeBreakBeat)).toBe(1000)
    expect(primeDropMasterBeat(play)).toBe(1032)
    expect(recordBeatOf(play, 1032)).toBe(play.prime.primeDropBeat)
    expect(recordBeatOf(play, masterBeatOf(play, 77))).toBe(77)
    expect(playEndMasterBeat(play)).toBe(1000 + 32 + 64 + 128)
  })

  it('end what a deck holds at the late runway past the mix-out, or at the end of the audio if that is sooner (#16)', () => {
    // standardSpec: Postprime Break at 192, the next Drop at 224, the audio to 320. The runway reaches past the audio.
    const short = playOf(buildRecord(standardSpec('a')), 0)
    expect(mixOutEndRecordBeat(short)).toBe(224)
    expect(playableEndRecordBeat(short)).toBe(audioEndRecordBeat(short))
    // An extended mix: 512 beats of outro after that Drop. The deck holds 128 beats of it.
    const sections = [...standardSpec('b').sections.slice(0, 5), { kind: 'break' as const, beats: 512 }]
    const long = playOf(buildRecord(standardSpec('b', { sections })), 1000)
    expect(audioEndRecordBeat(long)).toBe(288 + 512)
    expect(playableEndRecordBeat(long)).toBe(224 + LATE_RUNWAY_BEATS)
    expect(playableEndMasterBeat(long)).toBe(masterBeatOf(long, 224 + LATE_RUNWAY_BEATS))
    // Without a Drop labelled after the Postprime Break nothing is cut, however long the record.
    const unlabelled = playOf(buildRecord(standardSpec('c', { sections: [...standardSpec('c').sections.slice(0, 4), { kind: 'break', beats: 600 }] })), 0)
    expect(unlabelled.prime.postprimeBreakBeats).toBeUndefined()
    expect(playableEndRecordBeat(unlabelled)).toBe(audioEndRecordBeat(unlabelled))
  })
})

describe('plays of extended mixes (#16, step 3)', () => {
  it('end at the late runway until a transition takes them out, and a late join is never taken past it', () => {
    const sections = [...standardSpec('x').sections.slice(0, 5), { kind: 'break' as const, beats: 512 }]
    const lib = libraryOf(['a', 'b', 'c'].map((id, index) => buildRecord(standardSpec(id, { tonic: (9 + index * 7) % 12, sections }))))
    const planner = plannerFor(lib)
    expect(planner.start(lib.playlist.id)).toEqual({ ok: true })
    const [first, next] = planner.getState().plays
    expect(playableEndRecordBeat(first)).toBeLessThan(audioEndRecordBeat(first))
    // The upcoming play has no transition out yet: it runs to the end of what its deck will hold, not of its file.
    expect(next.endRecordBeat).toBe(playableEndRecordBeat(next))
    expectConsistent(planner.getState())
    // A join so late that the blend could run on past the runway: the outgoing play still stops inside it.
    const transition = planner.getState().transitions[0]
    const join = transition.startMasterBeat + 8
    planner.advance(join)
    expect(planner.delayTransition(transition.id, join, audioEndMasterBeat(first), join)).toEqual({ ok: true })
    expect(playEndMasterBeat(planner.getState().plays[0])).toBeLessThanOrEqual(playableEndMasterBeat(first))
    expectConsistent(planner.getState())
  })
})

describe('SessionPlanner.start', () => {
  it('starts idle and refuses unknown or unplayable playlists', () => {
    const lib = randomLibrary(1, 5)
    const planner = plannerFor(lib)
    expect(planner.getState().status).toBe('idle')
    expect(planner.getState().plays).toEqual([])
    expect(planner.start('nope')).toEqual({ ok: false, reason: expect.stringContaining('does not exist') })
    lib.playlists.push(makePlaylist('empty', []))
    const result = planner.start('empty')
    expect(result.ok).toBe(false)
    expect(planner.getState().status).toBe('idle')
    expect(planner.reroll(0).ok).toBe(false)
    planner.advance(100)
    expect(planner.getState().plays).toEqual([])
  })

  it('starts the first record on master beat 0 and plans the next record at once', () => {
    const lib = randomLibrary(2, 10)
    const planner = plannerFor(lib)
    expect(planner.start('pl-1')).toEqual({ ok: true })
    const state = planner.getState()
    expect(state.status).toBe('playing')
    expect(state.playlistId).toBe('pl-1')
    expect(state.targetBpm).toBe(DEFAULT_SETTINGS.targetBpm)
    expect(state.plays).toHaveLength(2)
    const [first, next] = state.plays
    expect(playStartMasterBeat(first)).toBe(0)
    expect(first.startRecordBeat).toBe(openingStartBeat(first.prime, 4))
    expect(first.selection.mode).toBe('first-random')
    expect(next.selection.mode).toBe('auto')
    expect(next.recordId).not.toBe(first.recordId)
    expect(state.history).toEqual([])
    expectConsistent(state)
    expect(planner.getCurrentPlay()).toBe(first)
    expect(planner.getUpcomingPlay()).toBe(next)
    expect(planner.getUpcomingTransition()).toBe(state.transitions[0])
    const kinds = state.log.map((e) => e.kind)
    expect(kinds).toContain('selection')
    expect(kinds).toContain('transition')
  })

  it('chooses the first record at random across seeds (README 9b)', () => {
    const lib = randomLibrary(3, 6)
    const firsts = new Set<RecordId>()
    for (let seed = 0; seed < 60; seed++) {
      const planner = plannerFor(lib, seed)
      planner.start('pl-1')
      firsts.add(planner.getState().plays[0].recordId)
    }
    expect(firsts.size).toBe(6)
  })

  it('publishes immutable snapshots to subscribers', () => {
    const lib = randomLibrary(4, 6)
    const planner = plannerFor(lib)
    const seen: SessionState[] = []
    const unsubscribe = planner.subscribe((s) => seen.push(s))
    planner.start('pl-1')
    expect(seen).toHaveLength(1)
    const before = planner.getState()
    expect(seen[0]).toBe(before)
    expect(Object.isFrozen(before)).toBe(true)
    expect(Object.isFrozen(before.plays)).toBe(true)
    planner.advance(1)
    // nothing changed, so no new snapshot
    expect(planner.getState()).toBe(before)
    expect(seen).toHaveLength(1)
    const upcoming = before.plays[1]
    planner.advance(upcoming.anchorMasterBeat)
    expect(planner.getState()).not.toBe(before)
    expect(before.plays).toHaveLength(2)
    expect(before.history).toEqual([])
    const count = seen.length
    unsubscribe()
    planner.stop(upcoming.anchorMasterBeat + 7.5)
    expect(seen).toHaveLength(count)
    expect(planner.getState().status).toBe('stopped')
    const last = planner.getState().log[planner.getState().log.length - 1]
    expect(last).toMatchObject({ kind: 'engine', message: 'Session stopped.', masterBeat: upcoming.anchorMasterBeat + 7.5 })
  })
})

describe('SessionPlanner.advance', () => {
  it('promotes the upcoming play at its anchor and plans the one after', () => {
    const lib = randomLibrary(5, 10)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    const [first, second] = planner.getState().plays
    planner.advance(second.anchorMasterBeat - 0.01)
    expect(planner.getCurrentPlay()?.id).toBe(first.id)
    expect(planner.getState().history).toEqual([])
    planner.advance(second.anchorMasterBeat)
    const state = planner.getState()
    expect(planner.getCurrentPlay()?.id).toBe(second.id)
    expect(state.history).toEqual([first.recordId])
    expect(state.plays).toHaveLength(3)
    expect(state.plays[0].endRecordBeat).toBe(recordBeatOf(first, state.transitions[0].endMasterBeat))
    expect(state.plays[2].recordId).not.toBe(second.recordId)
    expectConsistent(state)
    expect(state.log.some((e) => e.kind === 'engine' && e.message.includes('now the current record'))).toBe(true)
  })

  it('runs 200 advances over many random libraries without breaking an invariant', () => {
    for (let seed = 0; seed < 12; seed++) {
      const size = 3 + (seed % 5) * 4
      const lib = randomLibrary(900 + seed, size)
      const planner = plannerFor(lib, seed)
      planner.start('pl-1')
      const played: RecordId[] = [planner.getState().plays[0].recordId]
      let now = 0
      for (let step = 0; step < 200; step++) {
        const upcoming = planner.getUpcomingPlay()
        expect(upcoming).toBeDefined()
        if (!upcoming) break
        // approach in a few ticks, like an engine would, then cross the anchor
        const mid = now + (upcoming.anchorMasterBeat - now) / 2
        planner.advance(mid)
        expect(planner.getUpcomingPlay()?.id).toBe(upcoming.id)
        now = upcoming.anchorMasterBeat + 0.25
        planner.advance(now)
        expect(planner.getCurrentPlay()?.id).toBe(upcoming.id)
        played.push(upcoming.recordId)
        const state = planner.getState()
        // older plays were checked on earlier steps
        expectConsistent(state, state.plays.length - 2)
        // exactly one upcoming play
        expect(state.plays[state.plays.length - 2].id).toBe(upcoming.id)
        expect(state.history[state.history.length - 1]).toBe(played[played.length - 2])
      }
      expect(played).toHaveLength(201)
      expect(planner.getState().history).toEqual(played.slice(0, -1))
      // README 9c: no record returns while it is among the most recently played half
      const quota = Math.max(1, Math.floor(size * 0.5))
      for (let i = 0; i < played.length; i++) {
        const recent: RecordId[] = []
        for (let j = i - 1; j >= 0 && recent.length < quota; j--) if (!recent.includes(played[j])) recent.push(played[j])
        expect(recent).not.toContain(played[i])
      }
      // rotation: at least the excluded half plus one keeps turning over
      expect(new Set(played).size).toBeGreaterThanOrEqual(quota + 1)
    }
  })

  it('catches up when the playhead jumps several records ahead', () => {
    const lib = randomLibrary(6, 12)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    planner.advance(1500)
    const state = planner.getState()
    expectConsistent(state)
    expect(state.history.length).toBeGreaterThan(3)
    const upcoming = planner.getUpcomingPlay()
    expect(upcoming && upcoming.anchorMasterBeat > 1500).toBe(true)
  })

  it('keeps the log bounded and history sufficient over a long session', () => {
    const lib = randomLibrary(7, 6)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    for (let i = 0; i < 400; i++) {
      const upcoming = planner.getUpcomingPlay()
      if (!upcoming) throw new Error('no upcoming play')
      planner.advance(upcoming.anchorMasterBeat)
    }
    const state = planner.getState()
    expect(state.log).toHaveLength(MAX_LOG_ENTRIES)
    expect(state.plays).toHaveLength(MAX_PLAYS)
    expect(state.history).toHaveLength(400)
    expectConsistent(state)
  })
})

describe('tiny collections', () => {
  it('one record: plays it again and says so', () => {
    const lib = randomLibrary(8, 1)
    const planner = plannerFor(lib)
    expect(planner.start('pl-1').ok).toBe(true)
    for (let i = 0; i < 5; i++) {
      const upcoming = planner.getUpcomingPlay()
      expect(upcoming?.recordId).toBe('r0')
      if (!upcoming) return
      planner.advance(upcoming.anchorMasterBeat)
      expectConsistent(planner.getState())
    }
    expect(planner.getState().history).toEqual(['r0', 'r0', 'r0', 'r0', 'r0'])
    expect(planner.getState().log.some((e) => e.message.includes('has to be played again'))).toBe(true)
    expect(planner.reroll(0)).toEqual({ ok: false, reason: expect.stringContaining('no other candidate') })
  })

  it('two records: alternates', () => {
    const lib = randomLibrary(9, 2)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    const order: RecordId[] = [planner.getState().plays[0].recordId]
    for (let i = 0; i < 6; i++) {
      const upcoming = planner.getUpcomingPlay()
      if (!upcoming) throw new Error('no upcoming play')
      order.push(upcoming.recordId)
      planner.advance(upcoming.anchorMasterBeat)
    }
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1])
  })

  it('three records: never repeats back to back', () => {
    const lib = randomLibrary(10, 3)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    const order: RecordId[] = [planner.getState().plays[0].recordId]
    for (let i = 0; i < 12; i++) {
      const upcoming = planner.getUpcomingPlay()
      if (!upcoming) throw new Error('no upcoming play')
      order.push(upcoming.recordId)
      planner.advance(upcoming.anchorMasterBeat)
    }
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1])
    expect(new Set(order).size).toBeGreaterThanOrEqual(2)
  })

  it('keeps playing and retries when the collection dries up, then recovers', () => {
    const lib = randomLibrary(11, 3)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    const saved = new Map(lib.analyses)
    lib.analyses.clear()
    const upcoming = planner.getUpcomingPlay()
    if (!upcoming) throw new Error('no upcoming play')
    planner.advance(upcoming.anchorMasterBeat)
    expect(planner.getState().status).toBe('playing')
    expect(planner.getUpcomingPlay()).toBeUndefined()
    const warnings = (): number => planner.getState().log.filter((e) => e.kind === 'warning').length
    expect(warnings()).toBe(1)
    planner.advance(upcoming.anchorMasterBeat + 1)
    planner.advance(upcoming.anchorMasterBeat + 2)
    expect(warnings()).toBe(1)
    expect(planner.isLocked(upcoming.anchorMasterBeat + 2)).toBe(false)
    for (const [id, analysis] of saved) lib.analyses.set(id, analysis)
    planner.advance(upcoming.anchorMasterBeat + 3)
    expect(planner.getUpcomingPlay()).toBeDefined()
    expectConsistent(planner.getState())
  })
})

describe('lock-in (README 10)', () => {
  function started(size = 10, lockLeadBeats = 32) {
    const lib = randomLibrary(20, size)
    const planner = plannerFor(lib, 3, { lockLeadBeats })
    planner.start('pl-1')
    const transition = planner.getUpcomingTransition()
    if (!transition) throw new Error('no transition')
    return { lib, planner, transition, lockBeat: transition.startMasterBeat - lockLeadBeats }
  }

  it('locks exactly lockLeadBeats before the transition starts', () => {
    const { planner, lockBeat } = started()
    expect(planner.isLocked(lockBeat - 0.001)).toBe(false)
    expect(planner.isLocked(lockBeat)).toBe(true)
    planner.advance(lockBeat)
    expect(planner.getState().log.filter((e) => e.kind === 'lock')).toHaveLength(1)
    planner.advance(lockBeat + 1)
    expect(planner.getState().log.filter((e) => e.kind === 'lock')).toHaveLength(1)
  })

  it('allows reroll and override before the lock and refuses them after', () => {
    const { planner, lockBeat, lib } = started()
    const original = planner.getUpcomingPlay()
    if (!original) throw new Error('no upcoming play')
    expect(planner.reroll(lockBeat - 1)).toEqual({ ok: true })
    const rerolled = planner.getUpcomingPlay()
    expect(rerolled?.recordId).not.toBe(original.recordId)
    expect(rerolled?.selection.mode).toBe('reroll')
    expect(rerolled?.anchorMasterBeat).toBe(original.anchorMasterBeat)
    expectConsistent(planner.getState())

    const currentId = planner.getCurrentPlay()?.recordId
    const forced = lib.playlist.recordIds.find((id) => id !== currentId && id !== rerolled?.recordId && id !== original.recordId)
    if (!forced) throw new Error('no record to force')
    expect(planner.overrideNext(forced, lockBeat - 1)).toEqual({ ok: true })
    expect(planner.getUpcomingPlay()?.recordId).toBe(forced)
    expect(planner.getUpcomingPlay()?.selection.mode).toBe('manual')
    expect(planner.getState().plays).toHaveLength(2)
    expectConsistent(planner.getState())

    const lockedState = planner.getState()
    const lockNow = (planner.getUpcomingTransition()?.startMasterBeat ?? 0) - 32
    expect(planner.reroll(lockNow)).toEqual({ ok: false, reason: expect.stringContaining('locked in') })
    expect(planner.overrideNext(original.recordId, lockNow)).toEqual({ ok: false, reason: expect.stringContaining('locked in') })
    expect(planner.getUpcomingPlay()?.recordId).toBe(forced)
    expect(planner.getState().plays).toEqual(lockedState.plays)
    expect(planner.getState().log.length).toBeGreaterThan(lockedState.log.length)
  })

  it('closes the choice loadLeadBeats before the lock-in, so a new choice has time to load (#16)', () => {
    const lib = randomLibrary(20, 10)
    const planner = new SessionPlanner({
      settings: { ...DEFAULT_SETTINGS, lockLeadBeats: 32 },
      rng: seededRng(3),
      getLibrary: () => lib,
      getAnalysis: (id) => lib.analyses.get(id),
      loadLeadBeats: 16,
    })
    planner.start('pl-1')
    const transition = planner.getUpcomingTransition()
    if (!transition) throw new Error('no transition')
    const lockBeat = transition.startMasterBeat - 32
    const closeBeat = lockBeat - 16
    expect(planner.choiceClosed(closeBeat - 0.001)).toBe(false)
    expect(planner.choiceClosed(closeBeat)).toBe(true)
    // Closed but not locked: the lock-in itself (and its log line) does not move.
    expect(planner.isLocked(closeBeat)).toBe(false)
    expect(planner.reroll(closeBeat - 1)).toEqual({ ok: true })
    const chosen = planner.getUpcomingPlay()
    const before = planner.getState().plays
    const refused = planner.reroll(closeBeat + 2)
    expect(refused).toEqual({ ok: false, reason: 'Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.' })
    const other = lib.playlist.recordIds.find((id) => !before.some((p) => p.recordId === id))
    if (!other) throw new Error('no record to force')
    expect(planner.overrideNext(other, closeBeat + 2)).toMatchObject({ ok: false, reason: expect.stringContaining('too soon to load') })
    expect(planner.getUpcomingPlay()).toEqual(chosen)
    expect(planner.getState().plays).toEqual(before)
    expect(planner.getState().log.filter((e) => e.kind === 'lock').map((e) => e.message)).toContain(refused.ok ? '' : refused.reason)
    // Inside the lock window the message is still the lock's own.
    expect(planner.reroll(lockBeat)).toMatchObject({ ok: false, reason: expect.stringContaining('locked in') })
    // Without a load lead the choice stays open to the lock-in, as before.
    planner.setLoadLeadBeats(0)
    expect(planner.choiceClosed(lockBeat - 1)).toBe(false)
    expect(planner.reroll(lockBeat - 1)).toEqual({ ok: true })
  })

  it('a playlist switch while the choice is closed applies from the selection after the next record', () => {
    const lib = randomLibrary(20, 10)
    const second = { id: 'pl-2', provider: 'local' as const, name: 'Second', recordIds: lib.playlist.recordIds.slice(0, 5), syncEnabled: false }
    const planner = new SessionPlanner({
      settings: { ...DEFAULT_SETTINGS, lockLeadBeats: 32 },
      rng: seededRng(5),
      getLibrary: () => ({ records: lib.records, playlists: [lib.playlist, second] }),
      getAnalysis: (id) => lib.analyses.get(id),
      loadLeadBeats: 16,
    })
    planner.start('pl-1')
    const transition = planner.getUpcomingTransition()
    if (!transition) throw new Error('no transition')
    const upcoming = planner.getUpcomingPlay()
    const now = transition.startMasterBeat - 32 - 8
    expect(planner.switchPlaylist('pl-2', now)).toEqual({ ok: true })
    expect(planner.getUpcomingPlay()).toEqual(upcoming)
    expect(planner.getState().log.at(-1)?.message).toContain('locks in too soon to load another in its place')
  })

  it('successive rerolls offer distinct records until the candidates run out', () => {
    const { planner, lib } = started(7)
    const offered = new Set<RecordId>([planner.getUpcomingPlay()?.recordId ?? ''])
    // nothing has been played yet, so only the current record is excluded: 6 candidates
    expect(planner.getUpcomingPlay()?.selection.candidates).toHaveLength(6)
    for (let i = 0; i < 5; i++) {
      expect(planner.reroll(0).ok).toBe(true)
      const id = planner.getUpcomingPlay()?.recordId ?? ''
      expect(offered.has(id)).toBe(false)
      offered.add(id)
    }
    expect(offered.size).toBe(6)
    expect(planner.reroll(0).ok).toBe(true)
    expect(offered.has(planner.getUpcomingPlay()?.recordId ?? '')).toBe(true)
    expect(lib.playlist.recordIds).toContain(planner.getUpcomingPlay()?.recordId)
    expectConsistent(planner.getState())
  })

  it('refuses an override to an unplayable record and leaves the plan alone', () => {
    const { planner, lib } = started()
    const before = planner.getState().plays
    const victim = lib.playlist.recordIds.find((id) => !before.some((p) => p.recordId === id))
    if (!victim) throw new Error('no victim')
    lib.analyses.delete(victim)
    expect(planner.overrideNext(victim, 0)).toEqual({ ok: false, reason: expect.stringContaining('analysis missing') })
    expect(planner.overrideNext('ghost', 0).ok).toBe(false)
    expect(planner.getState().plays).toEqual(before)
  })

  it('still allows move edits while locked, freezing only what is already past', () => {
    const { planner, transition } = started()
    const s = transition.startMasterBeat
    const e = transition.endMasterBeat
    expect(planner.isLocked(s - 1)).toBe(true)
    expect(planner.editMove(transition.id, 'high', { inEnd: s + 4 }, s - 1)).toEqual({ ok: true })
    let t = planner.getUpcomingTransition()
    expect(t?.moves.high).toMatchObject({ inStart: s, inEnd: s + 4, edited: true })
    expectConsistent(planner.getState())

    // inside the transition: the incoming high fade-in start is behind the playhead and cannot move
    const now = s + 2
    expect(planner.editMove(transition.id, 'high', { inStart: s + 3 }, now)).toEqual({ ok: false, reason: expect.stringContaining('past') })
    // ...but its end is still ahead, and cannot be dragged behind the playhead
    expect(planner.editMove(transition.id, 'high', { inEnd: s }, now).ok).toBe(true)
    t = planner.getState().transitions[0]
    expect(t.moves.high.inStart).toBe(s)
    expect(t.moves.high.inEnd).toBe(now)

    // low swap dragged by hand moves the marker
    const lowTarget = Math.min(e, Math.max(now + 1, t.moves.low.inStart - 4))
    if (t.moves.low.outEnd >= now) {
      expect(planner.editMove(transition.id, 'low', { outEnd: lowTarget, inStart: lowTarget }, now).ok).toBe(true)
      expect(planner.getState().transitions[0].lowSwapMasterBeat).toBe(lowTarget)
    }
    expectConsistent(planner.getState())

    expect(planner.editMove(transition.id, 'mid', { outEnd: e }, e).ok).toBe(false)
    expect(planner.editMove('nope', 'mid', { outEnd: e }, 0).ok).toBe(false)
    expect(planner.editMove(transition.id, 'mid', { outEnd: Number.NaN }, 0).ok).toBe(false)
    expect(planner.getState().log.some((entry) => entry.kind === 'user' && entry.message.includes('move edited'))).toBe(true)
  })

  it('resetMoves restores the automatic choreography', () => {
    const { planner, transition } = started()
    planner.editMove(transition.id, 'mid', { outEnd: transition.endMasterBeat }, 0)
    planner.editMove(transition.id, 'low', { outEnd: transition.startMasterBeat, inStart: transition.startMasterBeat }, 0)
    expect(planner.getUpcomingTransition()).not.toEqual(transition)
    expect(planner.resetMoves(transition.id, 0)).toEqual({ ok: true })
    expect(planner.getUpcomingTransition()).toEqual(transition)
    expect(planner.resetMoves('nope', 0).ok).toBe(false)
    expect(planner.resetMoves(transition.id, transition.endMasterBeat)).toEqual({ ok: false, reason: expect.stringContaining('finished') })
    const entries = planner.getState().log.filter((entry) => entry.message.includes('reset to the automatic plan'))
    expect(entries).toHaveLength(1)
  })

  it('resetMoves leaves what has already played alone and puts nothing behind the playhead', () => {
    const { planner, transition } = started()
    const s = transition.startMasterBeat
    const e = transition.endMasterBeat
    const auto = transition.moves
    // The automatic high blend: incoming fades in from the window start, outgoing fades out into its end.
    expect(auto.high.inStart).toBe(s)
    expect(auto.high.outEnd).toBe(e)

    // Before the transition, a human delays the incoming highs and pulls the outgoing highs out early.
    expect(planner.editMove(transition.id, 'high', { inStart: s + 1, inEnd: s + 3 }, 0).ok).toBe(true)
    expect(planner.editMove(transition.id, 'high', { outStart: s + 2, outEnd: s + 3 }, 0).ok).toBe(true)
    expect(planner.editMove(transition.id, 'mid', { outStart: s, outEnd: s + 1, inStart: s, inEnd: s + 1 }, 0).ok).toBe(true)
    const edited = planner.getState().transitions[0]

    const now = s + 2.5
    expect(planner.resetMoves(transition.id, now)).toEqual({ ok: true })
    const reset = planner.getState().transitions[0]
    for (const band of BANDS) {
      for (const key of ['outStart', 'outEnd', 'inStart', 'inEnd'] as const) {
        const before = edited.moves[band][key]
        const after = reset.moves[band][key]
        if (before < now) expect(after).toBe(before)
        else expect(after).toBe(Math.max(auto[band][key], now))
      }
      expect(isValidMove(reset, band, reset.moves[band])).toBe(true)
      expect(gainsAt(reset.moves[band], e)).toEqual({ out: 0, in: 1 })
    }
    // high: both starts were heard where the human put them; both ends go back to (or as near as possible to) automatic
    expect(reset.moves.high).toEqual({ outStart: s + 2, outEnd: e, inStart: s + 1, inEnd: Math.max(auto.high.inEnd, now), edited: true })
    // mid was over before the reset: it cannot be taken back at all
    expect(reset.moves.mid).toEqual(edited.moves.mid)
    // low was never touched and is entirely automatic again, with no edited flag
    expect(reset.moves.low).toEqual(auto.low)
    expect(reset.lowSwapMasterBeat).toBe(transition.lowSwapMasterBeat)
    expect(reset.rationale.join(' ')).toMatch(/already played/)
    expectConsistent(planner.getState())
    const last = planner.getState().log.at(-1)
    expect(last).toMatchObject({ masterBeat: now, kind: 'user' })
  })
})

describe('currentPlayId', () => {
  it('is absent while idle, follows every promotion and is cleared on stop', () => {
    const lib = randomLibrary(41, 9)
    const planner = plannerFor(lib, 5)
    expect(planner.getState().currentPlayId).toBeUndefined()
    expect('currentPlayId' in planner.getState()).toBe(false)

    expect(planner.start('pl-1')).toEqual({ ok: true })
    expect(planner.getState().currentPlayId).toBe(planner.getState().plays[0].id)

    for (let i = 0; i < 12; i++) {
      const upcoming = planner.getUpcomingPlay()
      if (!upcoming) throw new Error('no upcoming play')
      planner.advance(upcoming.anchorMasterBeat - 1)
      expect(planner.getState().currentPlayId).toBe(planner.getCurrentPlay()?.id)
      expect(planner.getState().currentPlayId).not.toBe(upcoming.id)
      planner.advance(upcoming.anchorMasterBeat)
      const state = planner.getState()
      expect(state.currentPlayId).toBe(upcoming.id)
      // the upcoming play is always the one right after the current one, even once old plays are trimmed
      expect(state.plays.findIndex((p) => p.id === state.currentPlayId)).toBe(state.plays.length - 2)
    }

    // a reroll replaces the upcoming play, never the current one
    const before = planner.getState().currentPlayId
    planner.reroll(planner.getCurrentPlay()!.anchorMasterBeat)
    expect(planner.getState().currentPlayId).toBe(before)

    planner.stop()
    expect(planner.getState().status).toBe('stopped')
    expect(planner.getState().currentPlayId).toBeUndefined()
    expect(planner.getState().plays.length).toBeGreaterThan(0)

    expect(planner.start('pl-1')).toEqual({ ok: true })
    expect(planner.getState().currentPlayId).toBe(planner.getState().plays[0].id)
  })
})

describe('playlist switch (README 11)', () => {
  function twoPlaylists() {
    const lib = randomLibrary(30, 12)
    lib.playlist.recordIds = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5']
    const other = makePlaylist('pl-2', ['r6', 'r7', 'r8', 'r9', 'r10', 'r11'])
    lib.playlists.push(other)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    return { lib, planner, other }
  }

  it('re-selects the upcoming record from the new playlist when it is not locked', () => {
    const { planner, other } = twoPlaylists()
    const before = planner.getUpcomingPlay()
    expect(planner.switchPlaylist('pl-2', 4)).toEqual({ ok: true })
    const state = planner.getState()
    const upcoming = planner.getUpcomingPlay()
    expect(state.playlistId).toBe('pl-2')
    expect(other.recordIds).toContain(upcoming?.recordId)
    expect(upcoming?.playlistId).toBe('pl-2')
    expect(upcoming?.selection.mode).toBe('playlist-switch')
    expect(upcoming?.anchorMasterBeat).toBe(before?.anchorMasterBeat)
    // the mix goes straight from the old playlist into the new one
    expect(planner.getCurrentPlay()?.playlistId).toBe('pl-1')
    expect(state.plays).toHaveLength(2)
    expectConsistent(state)
    expect(state.log.some((e) => e.kind === 'user' && e.message.includes('Playlist switched'))).toBe(true)
    // and stays there
    for (let i = 0; i < 10; i++) {
      const next = planner.getUpcomingPlay()
      if (!next) throw new Error('no upcoming play')
      expect(other.recordIds).toContain(next.recordId)
      planner.advance(next.anchorMasterBeat)
    }
    expectConsistent(planner.getState())
  })

  it('defers the switch to the following selection when the upcoming record is locked', () => {
    const { lib, planner, other } = twoPlaylists()
    const locked = planner.getUpcomingPlay()
    if (!locked) throw new Error('no upcoming play')
    const now = locked.anchorMasterBeat - 8
    expect(planner.switchPlaylist('pl-2', now)).toEqual({ ok: true })
    expect(planner.getUpcomingPlay()?.id).toBe(locked.id)
    expect(lib.playlist.recordIds).toContain(locked.recordId)
    expect(planner.getState().playlistId).toBe('pl-2')
    expect(planner.getState().log.some((e) => e.message.includes('applies from the selection after it'))).toBe(true)
    planner.advance(locked.anchorMasterBeat)
    expect(planner.getCurrentPlay()?.id).toBe(locked.id)
    expect(other.recordIds).toContain(planner.getUpcomingPlay()?.recordId)
    expectConsistent(planner.getState())
  })

  it('refuses unknown or unplayable playlists and keeps the old one', () => {
    const { lib, planner } = twoPlaylists()
    lib.playlists.push(makePlaylist('empty', []))
    const before = planner.getState().plays
    expect(planner.switchPlaylist('nope', 0).ok).toBe(false)
    expect(planner.switchPlaylist('empty', 0).ok).toBe(false)
    const lockedNow = (planner.getUpcomingPlay()?.anchorMasterBeat ?? 0) - 1
    expect(planner.switchPlaylist('empty', lockedNow).ok).toBe(false)
    expect(planner.getState().playlistId).toBe('pl-1')
    expect(planner.getState().plays).toEqual(before)
    expect(planner.switchPlaylist('pl-1', 0)).toEqual({ ok: true })
  })

  it('sets the playlist for a later start when idle', () => {
    const lib = randomLibrary(31, 4)
    const planner = plannerFor(lib)
    expect(planner.switchPlaylist('pl-1', 0)).toEqual({ ok: true })
    expect(planner.getState().playlistId).toBe('pl-1')
    expect(planner.getState().status).toBe('idle')
  })
})

describe('settings and restart', () => {
  it('applies new settings to future decisions and can restart after a stop', () => {
    const lib = randomLibrary(40, 8)
    const planner = plannerFor(lib)
    planner.start('pl-1')
    const transition = planner.getUpcomingTransition()
    if (!transition) throw new Error('no transition')
    expect(planner.isLocked(transition.startMasterBeat - 40)).toBe(false)
    planner.setSettings({ ...DEFAULT_SETTINGS, lockLeadBeats: 64, targetBpm: 130 })
    expect(planner.isLocked(transition.startMasterBeat - 40)).toBe(true)
    expect(planner.getState().targetBpm).toBe(130)
    planner.stop()
    planner.advance(99999)
    expect(planner.getState().history).toEqual([])
    expect(planner.reroll(0).ok).toBe(false)
    expect(planner.start('pl-1').ok).toBe(true)
    expect(planner.getState().status).toBe('playing')
    expect(planner.getState().plays).toHaveLength(2)
    expect(playStartMasterBeat(planner.getState().plays[0])).toBe(0)
  })
})

describe('the first sound of a session', () => {
  const runUp = OPENING_RUN_UP_BARS * 4
  const withBreak = (id: string, breakBeats: number) =>
    buildRecord(
      standardSpec(id, {
        sections: [
          { kind: 'drop', beats: 64 },
          { kind: 'break', beats: breakBeats },
          { kind: 'drop', beats: 64, prime: true },
          { kind: 'break', beats: 32 },
          { kind: 'drop', beats: 64 },
          { kind: 'break', beats: 32 },
        ],
      }),
    )

  it('openingStartBeat is a whole number of bars before the Prime Drop, never before the Preprime Break', () => {
    expect(openingStartBeat({ preprimeBreakBeat: 96, primeDropBeat: 160 }, 4)).toBe(160 - runUp)
    // A break of exactly the run-up, or shorter, is played whole.
    expect(openingStartBeat({ preprimeBreakBeat: 128, primeDropBeat: 160 }, 4)).toBe(128)
    expect(openingStartBeat({ preprimeBreakBeat: 144, primeDropBeat: 160 }, 4)).toBe(144)
    // Other meters count their own bars; a meter that makes no sense falls back to 4/4.
    expect(openingStartBeat({ preprimeBreakBeat: 0, primeDropBeat: 96 }, 3)).toBe(96 - OPENING_RUN_UP_BARS * 3)
    expect(openingStartBeat({ preprimeBreakBeat: 0, primeDropBeat: 96 }, 0)).toBe(96 - runUp)
    // A Prime Drop off the bar grid still gets whole bars of run-up, so it lands where it was labelled.
    expect(openingStartBeat({ preprimeBreakBeat: 10, primeDropBeat: 75 }, 4)).toBe(75 - runUp)
  })

  it('opens a long Preprime Break on its last bars, on master beat 0, and says so in the log', () => {
    const lib = libraryOf([withBreak('long', 64), withBreak('other', 64)])
    const planner = plannerFor(lib)
    expect(planner.start('pl-1').ok).toBe(true)
    const state = planner.getState()
    const [first, next] = state.plays
    expect(first.prime.mixInBeats).toBe(64)
    expect(first.startRecordBeat).toBe(first.prime.primeDropBeat - runUp)
    expect(playStartMasterBeat(first)).toBe(0)
    // The Prime Drop arrives after exactly the run-up; the Preprime Break lies before the session started.
    expect(primeDropMasterBeat(first)).toBe(runUp)
    expect(first.anchorMasterBeat).toBe(-(64 - runUp))
    const entry = state.log.find((e) => e.message.startsWith('Opening:'))
    expect(entry?.kind).toBe('engine')
    expect(entry?.message).toContain('8 bars before its Prime Drop')
    expect(entry?.message).toContain('skipping the first 8 bars')
    // README 9e/9f hold for the record after it exactly as before: it is heard from the top of its Preprime Break,
    // which sits on the first record's Postprime Break.
    expect(next.startRecordBeat).toBe(next.prime.preprimeBreakBeat)
    expect(next.anchorMasterBeat).toBe(masterBeatOf(first, first.prime.postprimeBreakBeat))
    expect(state.transitions[0].startMasterBeat).toBe(next.anchorMasterBeat)
    expectConsistent(state)
  })

  it('plays a short Preprime Break whole and logs nothing about it', () => {
    const lib = libraryOf([withBreak('short', 16), withBreak('other', 16)])
    const planner = plannerFor(lib)
    expect(planner.start('pl-1').ok).toBe(true)
    const [first] = planner.getState().plays
    expect(first.startRecordBeat).toBe(first.prime.preprimeBreakBeat)
    expect(first.anchorMasterBeat).toBe(0)
    expect(planner.getState().log.some((e) => e.message.startsWith('Opening:'))).toBe(false)
  })

  it('only ever shortens the first play: later records and a record mixed into itself start on the Preprime Break', () => {
    const lib = libraryOf([withBreak('a', 64), withBreak('b', 64), withBreak('c', 64)])
    const planner = plannerFor(lib, 3)
    expect(planner.start('pl-1').ok).toBe(true)
    for (let beat = 0; beat < 2000; beat += 8) planner.advance(beat)
    const state = planner.getState()
    expect(state.history.length).toBeGreaterThan(3)
    for (const play of state.plays) {
      if (play.id === 'play-1') continue
      expect(play.startRecordBeat).toBe(play.prime.preprimeBreakBeat)
    }
    expectConsistent(state)
  })
})

describe('the executing side of the plan', () => {
  function started(size = 10, lockLeadBeats = 32) {
    const lib = randomLibrary(20, size)
    const planner = plannerFor(lib, 3, { lockLeadBeats })
    planner.start('pl-1')
    const transition = planner.getUpcomingTransition()
    const upcoming = planner.getUpcomingPlay()
    if (!transition || !upcoming) throw new Error('no upcoming play')
    return { lib, planner, transition, upcoming }
  }

  it('note() puts the caller\'s entries into the one log, in order, and publishes', () => {
    const { planner } = started()
    const seen: number[] = []
    planner.subscribe((state) => seen.push(state.log.length))
    const before = planner.getState().log.length
    planner.note(3.5, 'warning', 'A deck is slow.')
    planner.note(4, 'user', 'Fader of "X" set to 80%.')
    const log = planner.getState().log
    expect(log.slice(before)).toEqual([
      { masterBeat: 3.5, kind: 'warning', message: 'A deck is slow.' },
      { masterBeat: 4, kind: 'user', message: 'Fader of "X" set to 80%.' },
    ])
    expect(seen).toEqual([before + 1, before + 2])
    // A caller without a usable clock still lands after what is already there.
    planner.note(Number.NaN, 'engine', 'No clock.')
    expect(planner.getState().log[planner.getState().log.length - 1]).toMatchObject({ masterBeat: 4, message: 'No clock.' })
  })

  it('excludeRecord keeps a record out of every selection and shows the true reason', () => {
    const { planner, lib, upcoming } = started()
    const reason = 'its audio could not be prepared for playback (unsupported codec)'
    planner.excludeRecord(upcoming.recordId, reason)
    // The plan already made is not touched…
    expect(planner.getUpcomingPlay()?.id).toBe(upcoming.id)
    // …but every decision from now on leaves it out, and says why.
    for (let i = 0; i < lib.playlist.recordIds.length * 2; i++) {
      expect(planner.reroll(0).ok).toBe(true)
      const decision = planner.getUpcomingPlay()?.selection
      expect(decision?.chosen).not.toBe(upcoming.recordId)
      expect(decision?.candidates.some((c) => c.recordId === upcoming.recordId)).toBe(false)
      expect(decision?.excludedOther).toContainEqual({ recordId: upcoming.recordId, reason })
    }
    // Not even a human reaches it, and the refusal carries the reason.
    expect(planner.overrideNext(upcoming.recordId, 0)).toEqual({ ok: false, reason: expect.stringContaining('unsupported codec') })
    // Lifted again, it is an ordinary record.
    planner.includeRecord(upcoming.recordId)
    expect(planner.overrideNext(upcoming.recordId, 0)).toEqual({ ok: true })
  })

  it('an exclusion made before start also applies to the first record', () => {
    const lib = randomLibrary(21, 3)
    for (let seed = 1; seed <= 12; seed++) {
      const planner = plannerFor(lib, seed)
      planner.excludeRecord(lib.playlist.recordIds[0], 'the file is gone')
      expect(planner.start('pl-1').ok).toBe(true)
      expect(planner.getState().plays.map((p) => p.recordId)).not.toContain(lib.playlist.recordIds[0])
    }
    const none = plannerFor(lib)
    for (const id of lib.playlist.recordIds) none.excludeRecord(id, 'the file is gone')
    expect(none.start('pl-1')).toEqual({ ok: false, reason: expect.stringContaining('the file is gone') })
  })

  it('replaceUpcoming replaces the next record as the machine, lock or no lock', () => {
    const { planner, transition, upcoming } = started()
    const locked = transition.startMasterBeat - 1
    planner.advance(locked)
    expect(planner.isLocked(locked)).toBe(true)
    // A human is refused here…
    expect(planner.reroll(locked).ok).toBe(false)
    planner.excludeRecord(upcoming.recordId, 'the file is gone')
    // …the machine, whose record cannot sound, is not.
    expect(planner.replaceUpcoming(locked, 'its deck failed.')).toEqual({ ok: true })
    const replacement = planner.getUpcomingPlay()
    expect(replacement?.recordId).not.toBe(upcoming.recordId)
    expect(replacement?.anchorMasterBeat).toBe(upcoming.anchorMasterBeat)
    expect(replacement?.selection.mode).toBe('auto')
    expect(replacement?.selection.excludedOther).toContainEqual({ recordId: upcoming.recordId, reason: 'the file is gone' })
    const entry = planner.getState().log.find((e) => e.message.includes('selected automatically'))
    expect(entry).toMatchObject({ kind: 'engine', masterBeat: locked })
    expect(entry?.message).toContain('inside the lock window')
    expect(entry?.message).toContain('its deck failed.')
    expect(planner.getState().log.some((e) => e.kind === 'user')).toBe(false)
    // The lock is still there for the human, and the settings were never touched.
    expect(planner.reroll(locked).ok).toBe(false)
    expectConsistent(planner.getState())
  })

  it('replaceUpcoming is refused once the transition has started, when nothing else can be offered, and when idle', () => {
    const { planner, transition, upcoming } = started()
    // Nothing made the upcoming record unplayable, so the machine would choose it again.
    const same = planner.replaceUpcoming(0, 'just because.')
    expect(same).toEqual({ ok: false, reason: expect.stringContaining('no other record') })
    expect(planner.getUpcomingPlay()?.id).toBe(upcoming.id)
    expect(planner.getState().log[planner.getState().log.length - 1].kind).toBe('warning')
    planner.excludeRecord(upcoming.recordId, 'the file is gone')
    const before = planner.getState()
    expect(planner.replaceUpcoming(transition.startMasterBeat, 'too late.')).toEqual({ ok: false, reason: expect.stringContaining('already started') })
    expect(planner.getState()).toBe(before)
    expect(plannerFor(randomLibrary(20, 4)).replaceUpcoming(0, 'x').ok).toBe(false)
  })

  it('logs one continuous drag as one entry, kept up to date', () => {
    const { planner, transition } = started()
    const s = transition.startMasterBeat
    const edits = (): { masterBeat: number; message: string }[] => planner.getState().log.filter((e) => e.message.includes('move edited'))
    const before = planner.getState().log.length
    for (let step = 1; step <= 6; step++) expect(planner.editMove(transition.id, 'high', { inEnd: s + step }, step / 10).ok).toBe(true)
    expect(edits()).toHaveLength(1)
    expect(planner.getState().log).toHaveLength(before + 1)
    // The entry says where the drag is now, and when.
    expect(edits()[0].masterBeat).toBe(0.6)
    // In the session's bars, with where the fade was before the drag began.
    expect(edits()[0].message).toContain(`incoming fades in over ${sessionBarBeat(transition.moves.high.inStart)}–${sessionBarBeat(s + 6)} (was ${sessionBarBeat(transition.moves.high.inStart)}–${sessionBarBeat(transition.moves.high.inEnd)})`)
    expect(planner.getUpcomingTransition()?.moves.high.inEnd).toBe(s + 6)

    // Another band is another drag…
    planner.editMove(transition.id, 'mid', { outEnd: transition.endMasterBeat }, 1)
    expect(edits()).toHaveLength(2)
    // …and so is the same band again once something else has been logged in between.
    planner.editMove(transition.id, 'high', { inEnd: s + 2 }, 1)
    expect(edits()).toHaveLength(3)
    planner.note(1, 'user', 'Fader moved.')
    planner.editMove(transition.id, 'high', { inEnd: s + 3 }, 1)
    planner.editMove(transition.id, 'high', { inEnd: s + 4 }, 1)
    expect(edits()).toHaveLength(4)
    // Snapshots already handed out are not rewritten behind the reader's back.
    const snapshot = planner.getState().log
    const last = snapshot[snapshot.length - 1]
    planner.editMove(transition.id, 'high', { inEnd: s + 5 }, 2)
    expect(snapshot[snapshot.length - 1]).toBe(last)
    expect(last.message).toContain(`–${sessionBarBeat(s + 4)} (was`)
    // A reroll makes a new transition: its first edit is a new entry even for the same band.
    expect(planner.reroll(2).ok).toBe(true)
    const next = planner.getUpcomingTransition()
    if (!next) throw new Error('no transition after the reroll')
    planner.editMove(next.id, 'high', { inEnd: next.startMasterBeat + 5 }, 2)
    expect(edits()).toHaveLength(5)
  })

  it('stamps "Session stopped." with the playhead it was stopped on', () => {
    const { planner } = started()
    planner.advance(10)
    planner.stop(57.25)
    const log = planner.getState().log
    expect(log[log.length - 1]).toEqual({ masterBeat: 57.25, kind: 'engine', message: 'Session stopped.' })
    // Stopped during the start lead (negative clock): the log still reads in order.
    const early = started().planner
    early.stop(-0.3)
    const earlyLog = early.getState().log
    expect(earlyLog[earlyLog.length - 1].masterBeat).toBe(earlyLog[earlyLog.length - 2].masterBeat)
  })

  it('delayTransition makes a late join part of the plan: compressed, logged once, and still editable', () => {
    const { planner, transition, upcoming } = started()
    const s = transition.startMasterBeat
    const e = transition.endMasterBeat
    expect(e - s).toBeGreaterThanOrEqual(16)
    const first = planner.getCurrentPlay()
    if (!first) throw new Error('no current play')
    planner.advance(s + 1)
    expect(planner.getCurrentPlay()?.id).toBe(upcoming.id)
    const join = s + 5.125
    const blendUntil = audioEndMasterBeat(first)
    expect(planner.delayTransition(transition.id, join, blendUntil, s + 5)).toEqual({ ok: true })

    const state = planner.getState()
    const delayed = state.transitions[0]
    expect(delayed.id).toBe(transition.id)
    // The blend may use the outgoing audio only as far as the incoming Prime Drop (README 9e).
    expect(blendUntil).toBeGreaterThan(primeDropMasterBeat(upcoming))
    expect(delayed.delayed).toEqual({ joinMasterBeat: join, blendUntilMasterBeat: primeDropMasterBeat(upcoming) })
    expect(delayed.startMasterBeat).toBe(s)
    expect(delayed.endMasterBeat).toBe(e)
    for (const band of BANDS) {
      const move = delayed.moves[band]
      for (const beat of [move.outStart, move.outEnd, move.inStart, move.inEnd]) {
        expect(beat).toBeGreaterThanOrEqual(join)
        expect(beat).toBeLessThanOrEqual(e)
      }
      expect(isValidMove(delayed, band, move)).toBe(true)
    }
    // The low hand-over still leads into a kick: the incoming bass is fully open on a whole beat.
    expect(Number.isInteger(delayed.moves.low.inEnd)).toBe(true)
    expect(delayed.lowSwapMasterBeat).toBe(delayed.moves.low.outEnd)
    // The outgoing play ends where the re-timed moves end.
    expect(playEndMasterBeat(state.plays[0])).toBe(delayed.endMasterBeat)
    expect(state.log.filter((entry) => entry.kind === 'engine' && entry.message.includes('late, in phase'))).toHaveLength(1)

    // Editable from the join on: nothing goes ahead of it, whatever is asked.
    const now = s + 6
    expect(planner.editMove(transition.id, 'high', { outEnd: e - 2 }, now)).toEqual({ ok: true })
    expect(planner.getState().transitions[0].moves.high.outEnd).toBe(e - 2)
    expect(planner.getState().transitions[0].delayed).toEqual(delayed.delayed)
    if (delayed.moves.mid.inStart >= now) {
      planner.editMove(transition.id, 'mid', { inStart: s, outStart: s }, s + 5)
      expect(planner.getState().transitions[0].moves.mid.inStart).toBeGreaterThanOrEqual(join)
    }
    // Reset goes back to the re-timed automatic plan, not to the plan made before the deck was late.
    expect(planner.resetMoves(transition.id, s + 5)).toEqual({ ok: true })
    const reset = planner.getState().transitions[0]
    expect(reset.moves).toEqual(delayed.moves)
    expect(reset.delayed).toEqual(delayed.delayed)

    expect(planner.delayTransition('nope', join, blendUntil, now).ok).toBe(false)
    expect(planner.delayTransition(transition.id, s, blendUntil, now).ok).toBe(false)
  })

  it('delayTransition keeps the incoming Prime Drop solo however late the deck joins inside the window (README 9e)', () => {
    const probe = started()
    const s = probe.transition.startMasterBeat
    const primeDrop = primeDropMasterBeat(probe.upcoming)
    // The outgoing record has audio well past the Prime Drop, so only the cap keeps the blend short of it.
    expect(audioEndMasterBeat(probe.planner.getCurrentPlay() as Play)).toBeGreaterThan(primeDrop + 8)
    expect(probe.transition.endMasterBeat).toBe(primeDrop)

    const joins: number[] = []
    for (let join = s + 0.5; join < primeDrop; join += 0.5) joins.push(join)
    // The last beats before the Prime Drop, where the window used to be stretched past it.
    joins.push(primeDrop - 3.9, primeDrop - 2, primeDrop - 0.3, primeDrop - 0.125, primeDrop - 0.01)
    for (const join of joins) {
      const { planner, transition } = started()
      const first = planner.getCurrentPlay() as Play
      planner.advance(join)
      expect(planner.delayTransition(transition.id, join, audioEndMasterBeat(first), join)).toEqual({ ok: true })
      const state = planner.getState()
      const delayed = state.transitions[0]
      expect(delayed.endMasterBeat, `join ${join}`).toBe(primeDrop)
      // The outgoing play stops on the Prime Drop too.
      expect(playEndMasterBeat(state.plays[0]), `join ${join}`).toBe(primeDrop)
      for (const band of BANDS) {
        const move = delayed.moves[band]
        expect(isValidMove(delayed, band, move), `${band} @ join ${join}`).toBe(true)
        expect(Math.min(move.outStart, move.inStart), `${band} @ join ${join}`).toBeGreaterThanOrEqual(join)
        // On the Prime Drop and from then on, nothing of the outgoing record is left and the incoming one is fully in.
        for (const beat of [primeDrop, primeDrop + 0.5, primeDrop + 1, primeDrop + 4]) {
          expect(bandGainsAt(band, move, beat), `${band} @ join ${join}, beat ${beat}`).toEqual({ out: 0, in: 1 })
        }
      }
      // Never two basses at once, right up to the Prime Drop.
      for (let beat = join; beat <= primeDrop; beat += 1 / 64) {
        const low = bandGainsAt('low', delayed.moves.low, beat)
        expect(Math.min(low.out, low.in), `low overlap @ join ${join}, beat ${beat}`).toBeLessThan(1e-9)
      }
      // Reset re-times against the same limit: it does not bring the longer blend back.
      expect(planner.resetMoves(transition.id, join)).toEqual({ ok: true })
      expect(planner.getState().transitions[0].endMasterBeat).toBe(primeDrop)
      expect(planner.getState().transitions[0].moves).toEqual(delayed.moves)
    }
  })

  it('delayTransition cuts the outgoing record on the join when the deck only comes on at or after its Prime Drop', () => {
    for (const late of [0, 0.125, 3]) {
      const { planner, transition, upcoming } = started()
      const first = planner.getCurrentPlay() as Play
      const join = primeDropMasterBeat(upcoming) + late
      planner.advance(join)
      expect(planner.delayTransition(transition.id, join, audioEndMasterBeat(first), join)).toEqual({ ok: true })
      const state = planner.getState()
      const delayed = state.transitions[0]
      expect(delayed.endMasterBeat).toBe(join + LATE_FADE_IN_BEATS)
      for (const band of BANDS) {
        // Nothing of the outgoing record from the join on; the incoming one is all there is.
        expect(bandGainsAt(band, delayed.moves[band], join).out).toBe(0)
        expect(bandGainsAt(band, delayed.moves[band], join + LATE_FADE_IN_BEATS)).toEqual({ out: 0, in: 1 })
      }
      expect(playEndMasterBeat(state.plays[0])).toBeLessThanOrEqual(audioEndMasterBeat(first))
    }
  })
})

describe('moveEditMessage', () => {
  it('says what moved, in bars, and where it was', () => {
    const before = { outStart: 64, outEnd: 96, inStart: 32, inEnd: 64 }
    expect(moveEditMessage('low', before, { ...before, inEnd: 56 })).toBe('Low move edited: incoming fades in over 9.1–15.1 (was 9.1–17.1).')
    expect(moveEditMessage('high', before, { ...before, outStart: 66.5 })).toBe('High move edited: outgoing fades out over 17.3+.50–25.1 (was 17.1–25.1).')
    expect(moveEditMessage('mid', before, before)).toBe('Mid move edited: back where it was.')
  })
})
