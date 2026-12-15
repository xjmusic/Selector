import { afterEach, describe, expect, it, vi } from 'vitest'
import { gainsAt } from '@core/transition'
import { sessionBarBeat } from '@core/session'
import { LATE_RUNWAY_BEATS, audioEndMasterBeat, audioEndRecordBeat, masterBeatOf, playStartMasterBeat, mixOutEndMasterBeat, playableEndMasterBeat, playableEndRecordBeat, primeDropMasterBeat, recordBeatOf } from '@core/timeline'
import { buildRecord, libraryOf, makePlaylist, randomLibrary, seededRng, standardSpec } from '@core/testing/fixtures'
import type { TestLibrary } from '@core/testing/fixtures'
import { BANDS, DEFAULT_SETTINGS } from '@shared/types'
import type { Play, PlayId, RecordId, Settings, Transition } from '@shared/types'
import { CHOICE_LOAD_LEAD_SEC, SessionController, type SessionView } from './controller'
import { HOLD_MARGIN_BEATS } from './plan'
import { FakeEngine } from './testing/fakeEngine'

interface Rig {
  lib: TestLibrary
  engine: FakeEngine
  controller: SessionController
  loaded: RecordId[][]
  settings: { current: Settings }
  view(): SessionView
  play(id: PlayId | null): Play
  transitionInto(id: PlayId | null): Transition
}

function rig(lib: TestLibrary, options: { seed?: number; settings?: Partial<Settings>; engineStartTimeoutMs?: number } = {}): Rig {
  const engine = new FakeEngine()
  const settings = { current: { ...DEFAULT_SETTINGS, ...options.settings } }
  const loaded: RecordId[][] = []
  const controller = new SessionController({
    engine,
    getLibrary: () => lib,
    getSettings: () => settings.current,
    getAnalysis: (id) => lib.analyses.get(id) ?? null,
    loadAnalyses: async (ids) => {
      loaded.push([...ids])
    },
    rng: seededRng(options.seed ?? 1),
    tickMs: 0,
    ...(options.engineStartTimeoutMs !== undefined ? { engineStartTimeoutMs: options.engineStartTimeoutMs } : {}),
  })
  const view = (): SessionView => controller.getView()
  return {
    lib,
    engine,
    controller,
    loaded,
    settings,
    view,
    play(id) {
      const play = view().session.plays.find((p) => p.id === id)
      if (!play) throw new Error(`play ${id} is not in the session`)
      return play
    },
    transitionInto(id) {
      const transition = view().session.transitions.find((t) => t.toPlayId === id)
      if (!transition) throw new Error(`no transition into ${id}`)
      return transition
    },
  }
}

/** Lets promise chains (prepare → schedule → reconcile) run to completion. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** Moves the clock in small steps, ticking the controller like its timer would. */
async function run(r: Rig, toBeat: number, each?: () => void, step = 0.25): Promise<void> {
  while (r.engine.beat < toBeat) {
    r.engine.advanceTo(Math.min(toBeat, r.engine.beat + step))
    r.controller.tick()
    await settle()
    each?.()
  }
}

/** Four records with the same generous structure: 32 beats in, 64 of Prime Drop, 128 out. */
function standardLibrary(ids: string[] = ['a', 'b', 'c', 'd']): TestLibrary {
  return libraryOf(ids.map((id, index) => buildRecord(standardSpec(id, { tonic: (9 + index * 7) % 12, title: `Track ${id.toUpperCase()}` }))))
}

/**
 * Four extended mixes whose decks are cut short (#16, step 3): a labelled Drop 32 beats after the Postprime Break,
 * then 256 beats of outro, twice the late runway. Preprime Break at 96, Prime Drop at 160, Postprime Break at 224,
 * the Drop at 256, the audio to 576; the deck holds up to 256 + LATE_RUNWAY_BEATS = 384.
 */
function windowedLibrary(ids: string[] = ['a', 'b', 'c', 'd']): TestLibrary {
  return libraryOf(
    ids.map((id, index) =>
      buildRecord(
        standardSpec(id, {
          tonic: (9 + index * 7) % 12,
          title: `Track ${id.toUpperCase()}`,
          sections: [
            { kind: 'drop', beats: 64 },
            { kind: 'break', beats: 64 },
            { kind: 'drop', beats: 64, prime: true },
            { kind: 'break', beats: 32 },
            { kind: 'drop', beats: 64 },
            { kind: 'break', beats: 256 },
          ],
        }),
      ),
    ),
  )
}

const count = <T,>(items: readonly T[], item: T): number => items.filter((other) => other === item).length

afterEach(() => {
  vi.useRealTimers()
})

describe('SessionController.start', () => {
  it('prepares the first two decks, starts the clock and schedules them once each', async () => {
    const r = rig(standardLibrary())
    const seen: string[] = []
    r.controller.subscribe((view) => {
      if (seen[seen.length - 1] !== view.status) seen.push(view.status)
    })
    const result = await r.controller.start(r.lib.playlist.id)
    await settle()
    expect(result).toEqual({ ok: true })
    expect(seen).toEqual(['preparing', 'playing'])

    const view = r.view()
    expect(view.status).toBe('playing')
    expect(view.targetBpm).toBe(126)
    expect(view.currentPlayId).not.toBeNull()
    expect(view.upcomingPlayId).not.toBeNull()
    expect(view.outgoingPlayId).toBeNull()
    expect(view.session.plays.map((p) => p.id)).toEqual([view.currentPlayId, view.upcomingPlayId])
    expect(r.loaded[0].sort()).toEqual(['a', 'b', 'c', 'd'])

    expect(r.engine.calls.started).toBe(1)
    expect(r.engine.targetBpm).toBe(126)
    expect(r.engine.calls.prepare).toEqual([view.currentPlayId, view.upcomingPlayId])
    expect(r.engine.calls.schedule.sort()).toEqual([view.currentPlayId, view.upcomingPlayId].sort())
    expect(r.engine.scheduled.get(view.currentPlayId as string)?.late).toBe(false)
    expect(view.decks[view.currentPlayId as string]).toMatchObject({ status: 'scheduled', progress: 1, late: false })
    expect(view.decks[view.upcomingPlayId as string]).toMatchObject({ status: 'scheduled', late: false })

    // README 9f / 9e in the state the screen renders from.
    const current = r.play(view.currentPlayId)
    const upcoming = r.play(view.upcomingPlayId)
    const transition = r.transitionInto(upcoming.id)
    expect(upcoming.anchorMasterBeat).toBe(masterBeatOf(current, current.prime.postprimeBreakBeat))
    expect(transition.startMasterBeat).toBe(upcoming.anchorMasterBeat)
    expect(transition.endMasterBeat).toBeLessThanOrEqual(primeDropMasterBeat(upcoming))
    expect(r.engine.calls.applied).toEqual([transition])
    expect(r.engine.outgoing.get(current.id)).toBe(transition)
    expect(r.engine.incoming.get(upcoming.id)).toBe(transition)

    // More ticks change nothing on the engine.
    await run(r, 8)
    expect(r.engine.calls.prepare).toHaveLength(2)
    expect(r.engine.calls.schedule).toHaveLength(2)
    expect(r.engine.calls.applied).toHaveLength(1)
    expect(r.engine.calls.release).toHaveLength(0)
    expect(r.view().beat).toBe(8)
  })

  it('explains what is missing when the playlist has nothing playable', async () => {
    const lib = standardLibrary(['a', 'b', 'c'])
    delete lib.records[0].audio
    lib.records[1].prep = { ...lib.records[1].prep, confirmed: false }
    lib.records[2].prep = { ...lib.records[2].prep, confirmed: false }
    const r = rig(lib)
    const result = await r.controller.start(lib.playlist.id)
    expect(result.ok).toBe(false)
    const view = r.view()
    expect(view.status).toBe('error')
    expect(view.lastError).toContain('no playable record')
    expect(view.lastError).toContain('1 wanted')
    expect(view.lastError).toContain('2 acquired')
    expect(view.lastError).toContain('0 prepared')
    expect(view.lastError).toContain('Prepare')
    expect(r.engine.calls.started).toBe(0)
    expect(r.engine.getDeckIds()).toEqual([])
  })

  it('says so when the playlist is empty, missing, or prepared without analyses', async () => {
    const lib = standardLibrary(['a'])
    lib.playlists.push(makePlaylist('empty', []))
    const r = rig(lib)
    expect(await r.controller.start('empty')).toMatchObject({ ok: false })
    expect(r.view().lastError).toContain('is empty')
    expect(await r.controller.start('nope')).toMatchObject({ ok: false })
    expect(r.view().lastError).toContain('no longer exists')
    lib.analyses.clear()
    expect(await r.controller.start(lib.playlist.id)).toMatchObject({ ok: false })
    expect(r.view().lastError).toContain('analysis is missing or out of date')
  })

  it('reports an audio output that does not start instead of waiting for ever', async () => {
    const r = rig(standardLibrary(), { engineStartTimeoutMs: 20 })
    r.engine.hangOnStart = true
    const result = await r.controller.start(r.lib.playlist.id)
    expect(result.ok).toBe(false)
    expect(r.view().status).toBe('error')
    expect(r.view().lastError).toContain('audio output did not start')
    expect(r.engine.getDeckIds()).toEqual([])
  })

  it('can be stopped while it is still preparing', async () => {
    const r = rig(standardLibrary())
    r.engine.autoPrepare = false
    const starting = r.controller.start(r.lib.playlist.id)
    await settle()
    expect(r.view().status).toBe('preparing')
    expect(r.engine.getDeckIds()).toHaveLength(2)
    r.engine.reportProgress(r.engine.getDeckIds()[0], 0.42)
    expect(r.view().startProgress).toBe(0.42)
    r.controller.stop()
    expect(await starting).toMatchObject({ ok: false })
    expect(r.view().status).toBe('stopped')
    expect(r.engine.getDeckIds()).toEqual([])
    expect(r.engine.calls.started).toBe(0)
  })

  it('says so in the log when the engine runs on a simulated clock, and only then', async () => {
    const lib = standardLibrary()
    const audible = rig(lib)
    await audible.controller.start(lib.playlist.id)
    expect(audible.view().session.log.some((entry) => entry.message.includes('simulated clock'))).toBe(false)

    const silent = rig(lib)
    silent.engine.clockMode = 'simulated'
    await silent.controller.start(lib.playlist.id)
    const notes = silent.view().session.log.filter((entry) => entry.message.includes('simulated clock'))
    expect(notes).toHaveLength(1)
    expect(notes[0].kind).toBe('warning')
    expect(silent.view().status).toBe('playing')
  })

  it('starts with another record when the first one cannot be prepared', async () => {
    const lib = standardLibrary()
    const r = rig(lib)
    for (const id of ['a', 'b', 'c']) r.engine.failRecords.set(id, 'the file is damaged')
    const result = await r.controller.start(lib.playlist.id)
    await settle()
    // Up to three first picks may fail; with three bad records out of four the last try must land on the good one, or give up cleanly.
    if (result.ok) {
      expect(r.play(r.view().currentPlayId).recordId).toBe('d')
      // What went wrong in the attempts before is still in the log of the session that did start.
      expect(r.view().session.log.some((entry) => entry.kind === 'warning' && entry.message.includes('left out of the selection'))).toBe(true)
      // The decision that picked 'd' says why the others were not candidates: the real reason, not "analysis missing".
      const decision = r.play(r.view().currentPlayId).selection
      expect(decision.excludedOther.length).toBeGreaterThan(0)
      for (const excluded of decision.excludedOther) expect(excluded.reason).toContain('the file is damaged')
      expect(r.view().session.status).toBe('playing')
    } else {
      expect(r.view().session.status).not.toBe('playing')
      expect(r.view().status).toBe('error')
      expect(r.view().lastError).toContain('the file is damaged')
      expect(r.engine.getDeckIds()).toEqual([])
    }
  })
})

describe('loading the first records ahead of Start', () => {
  it('opens the output and loads the two records the session then starts with', async () => {
    const r = rig(randomLibrary(7, 8), { seed: 3 })
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.init).toBeGreaterThan(0)
    expect(r.view().status).toBe('idle')
    expect(r.view().primed).toEqual({ playlistId: r.lib.playlist.id, total: 2, ready: 2, progress: 1, settled: true, firstRecordId: expect.any(String) })
    const primedRecords = r.engine.preparedRecords.map((p) => p.recordId)
    const primedPlays = r.engine.preparedRecords.map((p) => p.playId)
    expect(primedRecords).toHaveLength(2)
    expect(r.view().primed?.firstRecordId).toBe(primedRecords[0])

    expect(await r.controller.start(r.lib.playlist.id)).toEqual({ ok: true })
    await settle()
    const view = r.view()
    // The random first pick (README 9b) was made when the records were loaded; Start makes the same one.
    expect(view.session.plays.map((p) => p.recordId)).toEqual(primedRecords)
    expect(r.engine.calls.started).toBe(1)
    // What was loaded ahead is let go once the session's own decks hold the audio, and is no longer shown.
    for (const playId of primedPlays) expect(r.engine.calls.release).toContain(playId)
    expect(view.primed).toBeNull()
    expect([...r.engine.decks.keys()].sort()).toEqual([view.currentPlayId, view.upcomingPlayId].sort())
  })

  it('draws another opener on request, and Start opens with that one', async () => {
    const r = rig(randomLibrary(7, 8), { seed: 3 })
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    const before = r.view().primed?.firstRecordId
    expect(before).toBeTruthy()
    await r.controller.rerollOpener(r.lib.playlist.id)
    await settle()
    const after = r.view().primed?.firstRecordId
    expect(after).toBeTruthy()
    expect(after).not.toBe(before)
    expect(await r.controller.start(r.lib.playlist.id)).toEqual({ ok: true })
    await settle()
    expect(r.view().session.plays[0].recordId).toBe(after)
  })

  it('reports honest progress while it loads, and a record that could not be loaded', async () => {
    const r = rig(standardLibrary(), { seed: 2 })
    r.engine.autoPrepare = false
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.view().primed).toMatchObject({ total: 2, ready: 0, progress: 0, settled: false })
    const [first, second] = r.engine.preparedRecords.map((p) => p.playId)
    r.engine.reportProgress(first, 0.5)
    expect(r.view().primed).toMatchObject({ ready: 0, progress: 0.25, settled: false })
    r.engine.finishPrepare(first)
    await settle()
    expect(r.view().primed).toMatchObject({ ready: 1, progress: 0.5, settled: false })
    r.engine.failPrepare(second, 'the file is damaged')
    await settle()
    expect(r.view().primed).toMatchObject({ total: 2, ready: 1, settled: true })
    // Nothing is reported as an error before the human has asked for anything.
    expect(r.view().status).toBe('idle')
    expect(r.view().lastError).toBeNull()
  })

  it('lets everything go when the human leaves without starting', async () => {
    const r = rig(standardLibrary())
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    const primedPlays = r.engine.preparedRecords.map((p) => p.playId)
    r.controller.cancelPrime()
    expect(r.engine.calls.release.sort()).toEqual([...primedPlays].sort())
    expect(r.engine.calls.dropSpare).toBe(1)
    expect(r.engine.decks.size).toBe(0)
    expect(r.view().primed).toBeNull()
  })

  it('is left alone when asked again for the same playlist and tempo, and replaced when the tempo changes', async () => {
    const r = rig(standardLibrary())
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.prepare).toHaveLength(2)
    expect(r.engine.calls.release).toHaveLength(0)

    r.settings.current = { ...r.settings.current, targetBpm: 130 }
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.prepare).toHaveLength(4)
    expect(r.engine.calls.release).toHaveLength(2)
    expect(r.engine.decks.size).toBe(2)
  })

  it('draws the opener again when more records become playable before Start (suggestions accepted one by one)', async () => {
    const r = rig(standardLibrary(), { seed: 4 })
    const confirmed = new Map(r.lib.records.map((record) => [record.id, record.prep.confirmed]))
    // Only the first record is playable yet: the opener can be nothing else.
    r.lib.records.forEach((record, index) => {
      if (index > 0) record.prep.confirmed = false
    })
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.view().primed?.firstRecordId).toBe(r.lib.records[0].id)
    const firstPrepares = r.engine.calls.prepare.length

    // The same records still: left alone.
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.prepare).toHaveLength(firstPrepares)

    // The others are accepted: what was loaded is let go and the picks are drawn again from all of them.
    for (const record of r.lib.records) record.prep.confirmed = confirmed.get(record.id) ?? true
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.prepare.length).toBeGreaterThan(firstPrepares)
    expect(r.engine.calls.release.length).toBeGreaterThan(0)
    expect(r.view().primed?.total).toBe(2)
  })

  it('does nothing while a session is playing, and nothing for a playlist with nothing to play', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const prepared = r.engine.calls.prepare.length
    await r.controller.prime(r.lib.playlist.id)
    await settle()
    expect(r.engine.calls.prepare).toHaveLength(prepared)
    expect(r.view().primed).toBeNull()

    const empty = rig(libraryOf([]))
    await empty.controller.prime(empty.lib.playlist.id)
    await settle()
    expect(empty.engine.calls.prepare).toHaveLength(0)
    expect(empty.view().primed).toBeNull()
  })

  it('starts normally when the library changed between loading and Start', async () => {
    const lib = standardLibrary()
    const r = rig(lib, { seed: 5 })
    await r.controller.prime(lib.playlist.id)
    await settle()
    const primedFirst = r.engine.preparedRecords[0].recordId
    // The record that was going to open the session is deleted while pre-flight is on screen.
    lib.records = lib.records.filter((record) => record.id !== primedFirst)
    lib.playlists = lib.playlists.map((playlist) => ({ ...playlist, recordIds: playlist.recordIds.filter((id) => id !== primedFirst) }))
    expect(await r.controller.start(lib.playlist.id)).toEqual({ ok: true })
    await settle()
    const view = r.view()
    expect(view.status).toBe('playing')
    expect(view.session.plays.map((p) => p.recordId)).not.toContain(primedFirst)
    // Nothing of what was loaded ahead is left on a deck.
    expect([...r.engine.decks.keys()].sort()).toEqual([view.currentPlayId, view.upcomingPlayId].sort())
  })
})

describe('memory while playing', () => {
  it('drops spare prepared audio once, when the next record locks in', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const upcoming = r.play(r.view().upcomingPlayId)
    const transition = r.transitionInto(upcoming.id)
    const lockBeat = transition.startMasterBeat - r.settings.current.lockLeadBeats
    await run(r, lockBeat - 1)
    expect(r.engine.calls.dropSpare).toBe(0)
    await run(r, lockBeat + 2)
    expect(r.engine.calls.dropSpare).toBe(1)
    await run(r, lockBeat + 8)
    expect(r.engine.calls.dropSpare).toBe(1)
  })

  it('writes what the engine did to the output into the session log', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    r.engine.notice('Audio output: "DDJ-400" was disconnected. Playing on the system default.')
    expect(r.view().session.log.some((entry) => entry.kind === 'engine' && entry.message.includes('DDJ-400'))).toBe(true)
  })
})

describe('changes to the plan', () => {
  it('replaces the upcoming deck on a reroll and re-applies the automation', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const before = r.view()
    const oldUpcoming = before.upcomingPlayId as string
    const oldTransition = r.transitionInto(oldUpcoming)

    expect(r.controller.reroll()).toEqual({ ok: true })
    await settle()
    const after = r.view()
    const newUpcoming = after.upcomingPlayId as string
    expect(newUpcoming).not.toBe(oldUpcoming)
    expect(r.play(newUpcoming).recordId).not.toBe(before.session.plays[1].recordId)
    expect(after.currentPlayId).toBe(before.currentPlayId)

    expect(r.engine.calls.release).toEqual([oldUpcoming])
    expect(r.engine.getDeckIds().sort()).toEqual([after.currentPlayId as string, newUpcoming].sort())
    expect(count(r.engine.calls.prepare, newUpcoming)).toBe(1)
    expect(count(r.engine.calls.schedule, newUpcoming)).toBe(1)
    expect(count(r.engine.calls.prepare, after.currentPlayId)).toBe(1)
    expect(after.decks[oldUpcoming]).toBeUndefined()
    expect(after.decks[newUpcoming].status).toBe('scheduled')

    const transition = r.transitionInto(newUpcoming)
    expect(transition.id).not.toBe(oldTransition.id)
    expect(r.engine.calls.applied).toEqual([oldTransition, transition])
    expect(r.engine.outgoing.get(after.currentPlayId as string)).toBe(transition)
    expect(r.engine.incoming.has(oldUpcoming)).toBe(false)
    expect(after.session.log.some((entry) => entry.kind === 'user' && entry.message.includes('Reroll'))).toBe(true)
  })

  it('takes a manual override and refuses an unplayable one', async () => {
    const lib = standardLibrary()
    lib.records.push({ ...buildRecord(standardSpec('x')).record, audio: undefined })
    const r = rig(lib)
    await r.controller.start(lib.playlist.id)
    await settle()
    const current = r.play(r.view().currentPlayId)
    const upcoming = r.play(r.view().upcomingPlayId)
    const wanted = lib.records.find((record) => record.id !== current.recordId && record.id !== upcoming.recordId && record.id !== 'x')
    if (!wanted) throw new Error('fixture has no third record')

    expect(await r.controller.overrideNext(wanted.id)).toEqual({ ok: true })
    await settle()
    const next = r.play(r.view().upcomingPlayId)
    expect(next.recordId).toBe(wanted.id)
    expect(next.selection.mode).toBe('manual')
    expect(r.engine.getDeckIds().sort()).toEqual([current.id, next.id].sort())
    expect(r.engine.calls.release).toEqual([upcoming.id])
    expect(r.engine.outgoing.get(current.id)?.toPlayId).toBe(next.id)

    const refused = await r.controller.overrideNext('x')
    expect(refused.ok).toBe(false)
    expect(r.view().upcomingPlayId).toBe(next.id)
    expect(r.engine.calls.prepare).toHaveLength(3)
  })

  it('switches playlist after loading its analyses, mixing into a record from the new one', async () => {
    const lib = libraryOf(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => buildRecord(standardSpec(id))))
    lib.playlist.recordIds = ['a', 'b', 'c']
    lib.playlists.push(makePlaylist('second', ['e', 'f']))
    const r = rig(lib)
    await r.controller.start(lib.playlist.id)
    await settle()
    const oldUpcoming = r.view().upcomingPlayId as string
    expect(r.loaded).toHaveLength(1)

    expect(await r.controller.switchPlaylist('second')).toEqual({ ok: true })
    await settle()
    expect(r.loaded[1].sort()).toEqual(['e', 'f'])
    const view = r.view()
    expect(view.playlistId).toBe('second')
    const next = r.play(view.upcomingPlayId)
    expect(['e', 'f']).toContain(next.recordId)
    expect(next.playlistId).toBe('second')
    expect(next.selection.mode).toBe('playlist-switch')
    expect(r.play(view.currentPlayId).playlistId).toBe(lib.playlist.id)
    expect(r.engine.calls.release).toEqual([oldUpcoming])
    expect(r.engine.getDeckIds().sort()).toEqual([view.currentPlayId as string, next.id].sort())
    expect(r.engine.incoming.get(next.id)?.fromPlayId).toBe(view.currentPlayId)

    expect(await r.controller.switchPlaylist('missing')).toMatchObject({ ok: false })
  })

  it('re-applies the automation, and only that, when a move is edited or reset', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const upcomingId = r.view().upcomingPlayId
    const planned = r.transitionInto(upcomingId)
    const highIn = planned.moves.high.inEnd - 8

    expect(r.controller.editMove(planned.id, 'high', { inEnd: highIn })).toEqual({ ok: true })
    const edited = r.transitionInto(upcomingId)
    expect(edited.id).toBe(planned.id)
    expect(edited.moves.high.inEnd).toBe(highIn)
    expect(edited.moves.high.edited).toBe(true)
    expect(r.engine.calls.applied).toHaveLength(2)
    expect(r.engine.calls.applied[1]).toBe(edited)
    expect(r.engine.incoming.get(upcomingId as string)).toBe(edited)

    expect(r.controller.resetMoves(planned.id)).toEqual({ ok: true })
    const reset = r.transitionInto(upcomingId)
    expect(reset.moves).toEqual(planned.moves)
    expect(r.engine.calls.applied).toHaveLength(3)
    expect(r.engine.calls.applied[2]).toBe(reset)

    expect(r.engine.calls.prepare).toHaveLength(2)
    expect(r.engine.calls.schedule).toHaveLength(2)
    expect(r.engine.calls.release).toHaveLength(0)
    expect(r.controller.editMove('nope', 'low', { outEnd: 1 }).ok).toBe(false)
  })

  it('logs a fade drag once, where it ended, not once per step', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const planned = r.transitionInto(r.view().upcomingPlayId)
    const edits = (): string[] => r.view().session.log.filter((entry) => entry.message.includes('move edited')).map((entry) => entry.message)

    for (let step = 1; step <= 5; step++) {
      expect(r.controller.editMove(planned.id, 'high', { inEnd: planned.moves.high.inEnd - step }).ok).toBe(true)
    }
    expect(edits()).toHaveLength(1)
    expect(edits()[0]).toContain(`–${sessionBarBeat(planned.moves.high.inEnd - 5)} (was`)

    // Another band, or the same band after something else was logged, is a new entry.
    expect(r.controller.editMove(planned.id, 'mid', { inEnd: planned.moves.mid.inEnd + 1 }).ok).toBe(true)
    expect(r.controller.editMove(planned.id, 'high', { inEnd: planned.moves.high.inEnd - 6 }).ok).toBe(true)
    expect(edits()).toHaveLength(3)
  })

  it('refuses commands when nothing is playing', async () => {
    const r = rig(standardLibrary())
    expect(r.controller.reroll().ok).toBe(false)
    expect((await r.controller.overrideNext('a')).ok).toBe(false)
    expect((await r.controller.switchPlaylist(r.lib.playlist.id)).ok).toBe(false)
    expect(r.controller.editMove('t', 'low', {}).ok).toBe(false)
    expect(r.controller.setFader('current', 0.5)).toBe(false)
    r.controller.stop()
    expect(r.view().status).toBe('idle')
  })
})

describe('playing through a transition', () => {
  it('locks the upcoming record in, promotes it on its Preprime Break and lets the old deck end', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const first = r.play(r.view().currentPlayId)
    const second = r.play(r.view().upcomingPlayId)
    const transition = r.transitionInto(second.id)
    expect(transition.startMasterBeat).toBe(96)

    await run(r, 40)
    expect(r.view().lock).toMatchObject({ playId: second.id, transitionId: transition.id, locked: false, lockMasterBeat: 64, beatsUntilLock: 24, beatsUntilStart: 56 })
    expect(r.controller.getLock()?.secondsUntilLock).toBeCloseTo((24 * 60) / 126, 6)

    await run(r, 70)
    expect(r.view().lock).toMatchObject({ locked: true, beatsUntilLock: 0, beatsUntilStart: 26 })
    expect(r.controller.reroll().ok).toBe(false)
    expect(r.view().upcomingPlayId).toBe(second.id)
    expect(r.view().session.log.some((entry) => entry.kind === 'lock')).toBe(true)

    await run(r, 100)
    const view = r.view()
    expect(view.currentPlayId).toBe(second.id)
    expect(view.outgoingPlayId).toBe(first.id)
    const third = r.play(view.upcomingPlayId)
    expect(third.anchorMasterBeat).toBe(96 + 96)
    expect(view.holds).toEqual({})
    expect(view.alert).toBeNull()
    expect(r.engine.sounding().sort()).toEqual([first.id, second.id].sort())
    expect(r.engine.getDeckIds().sort()).toEqual([first.id, second.id, third.id].sort())
    // The first record's end was known before its deck existed; the second one's became known with the third record.
    expect(r.engine.calls.playEnds).toEqual([r.play(second.id)])
    expect(r.play(second.id).endRecordBeat).toBe(recordBeatOf(second, r.transitionInto(third.id).endMasterBeat))
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(recordBeatOf(first, transition.endMasterBeat))

    await run(r, 130)
    expect(r.engine.ended).toEqual([first.id])
    expect(r.engine.sounding()).toEqual([second.id])
    expect(r.view().outgoingPlayId).toBeNull()
    expect(r.view().decks[first.id].status).toBe('ended')
    expect(r.engine.getDeckIds().sort()).toEqual([second.id, third.id].sort())
    for (const id of [first.id, second.id, third.id]) {
      expect(count(r.engine.calls.prepare, id)).toBe(1)
      expect(count(r.engine.calls.schedule, id)).toBe(1)
    }
  })

  it('pushes changed settings into the running session, except the tempo', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    await run(r, 10)
    expect(r.view().lock?.locked).toBe(false)

    r.settings.current = { ...r.settings.current, lockLeadBeats: 200, masterGain: 0.4, targetBpm: 130 }
    r.controller.applySettings(r.settings.current)
    expect(r.engine.masterGain).toBe(0.4)
    expect(r.view().lock?.locked).toBe(true)
    expect(r.controller.reroll().ok).toBe(false)
    expect(r.view().targetBpm).toBe(126)
    expect(r.view().session.targetBpm).toBe(126)
    expect(r.view().pendingTargetBpm).toBe(130)
    expect(r.view().tempoNote).toContain('next session start')

    r.settings.current = { ...r.settings.current, lockLeadBeats: 8 }
    r.controller.applySettings(r.settings.current)
    expect(r.view().lock?.locked).toBe(false)
    expect(r.controller.reroll().ok).toBe(true)

    r.controller.stop()
    await r.controller.start(r.lib.playlist.id)
    expect(r.view().targetBpm).toBe(130)
    expect(r.engine.targetBpm).toBe(130)
    expect(r.view().pendingTargetBpm).toBeNull()
  })

  it('stops cleanly and keeps the plan visible', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    await run(r, 20)
    r.controller.stop()
    const view = r.view()
    expect(view.status).toBe('stopped')
    expect(view.session.status).toBe('stopped')
    expect(view.session.plays).toHaveLength(2)
    expect(view.currentPlayId).toBeNull()
    expect(view.lock).toBeNull()
    expect(view.decks).toEqual({})
    expect(view.session.log[view.session.log.length - 1].message).toContain('stopped')
    // Stamped with where the clock was, not with the beat of whatever was logged before it.
    expect(view.session.log[view.session.log.length - 1].masterBeat).toBe(20)
    expect(r.engine.getDeckIds()).toEqual([])
    expect(r.engine.running).toBe(false)
    r.controller.tick()
    expect(r.view()).toBe(view)
  })
})

describe('a deck that started on time', () => {
  it('is not called late because the controller heard about it late', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    // The clock moves on before the scheduling promises resolve, as it does while the screen renders.
    r.engine.advanceTo(0.4)
    await settle()
    const view = r.view()
    expect(view.decks[view.currentPlayId as string]).toMatchObject({ status: 'scheduled', late: false, lateBeats: 0 })
  })
})

describe.each([
  ['records prepared to the end of their audio', standardLibrary],
  ['decks cut at the window end (#16)', windowedLibrary],
])('a record that is not ready in time, %s', (_, library) => {
  /** A session whose upcoming record (rerolled right after the start) is still being prepared. */
  async function withPendingUpcoming(): Promise<{ r: Rig; first: Play; late: Play; planned: Transition }> {
    const r = rig(library())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    r.engine.autoPrepare = false
    expect(r.controller.reroll().ok).toBe(true)
    await settle()
    const first = r.play(r.view().currentPlayId)
    const late = r.play(r.view().upcomingPlayId)
    expect(r.view().decks[late.id].status).toBe('preparing')
    return { r, first, late, planned: r.transitionInto(late.id) }
  }

  it('keeps the current record playing, then brings the late one in, in phase, with what is left of the transition', async () => {
    const { r, first, late, planned } = await withPendingUpcoming()
    const start = planned.startMasterBeat

    await run(r, start - HOLD_MARGIN_BEATS - 0.25)
    expect(r.view().holds).toEqual({})
    expect(r.engine.outgoing.get(first.id)).toBe(planned)

    await run(r, start + 1)
    let view = r.view()
    expect(view.holds[planned.id]).toMatchObject({ phase: 'waiting' })
    expect(view.alert).toMatchObject({ severity: 'warning', code: 'deck-late' })
    expect(view.currentPlayId).toBe(late.id)
    expect(view.session.log.some((entry) => entry.kind === 'warning' && entry.message.includes('not ready for its transition'))).toBe(true)
    // The engine no longer fades the first record out, and plays it to the end of what its deck holds.
    expect(r.engine.outgoing.has(first.id)).toBe(false)
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(playableEndRecordBeat(first))
    expect(r.play(first.id).endRecordBeat).toBe(playableEndRecordBeat(first))
    expect(r.engine.sounding()).toEqual([first.id])
    expect(r.controller.editMove(planned.id, 'high', { inEnd: start + 20 }).ok).toBe(false)

    await run(r, start + 6)
    expect(r.engine.sounding()).toEqual([first.id])
    r.engine.finishPrepare(late.id)
    await settle()

    view = r.view()
    expect(r.engine.scheduled.get(late.id)).toEqual({ late: true, atBeat: start + 6 })
    expect(view.decks[late.id]).toMatchObject({ status: 'scheduled', late: true, lateBeats: 6 })
    expect(view.holds[planned.id]).toMatchObject({ phase: 'delayed' })
    expect(view.alert).toBeNull()
    const joinBeat = view.holds[planned.id].joinBeat as number
    expect(joinBeat).toBeGreaterThan(start + 6)
    expect(joinBeat).toBeLessThan(start + 6.5)

    const applied = r.engine.calls.applied[r.engine.calls.applied.length - 1]
    expect(applied.id).toBe(planned.id)
    expect(r.engine.outgoing.get(first.id)).toBe(applied)
    expect(r.engine.incoming.get(late.id)).toBe(applied)
    expect(applied.endMasterBeat).toBe(planned.endMasterBeat)
    for (const band of BANDS) {
      const move = applied.moves[band]
      for (const beat of [move.outStart, move.outEnd, move.inStart, move.inEnd]) {
        expect(beat).toBeGreaterThanOrEqual(joinBeat)
        expect(beat).toBeLessThanOrEqual(planned.endMasterBeat)
      }
      // Nothing of the incoming record is let through before it is actually on.
      expect(gainsAt(move, joinBeat).in).toBe(0)
      expect(gainsAt(move, joinBeat).out).toBe(1)
      expect(gainsAt(move, applied.endMasterBeat)).toEqual({ out: 0, in: 1 })
    }
    for (let beat = start; beat <= applied.endMasterBeat; beat += 0.25) {
      const low = gainsAt(applied.moves.low, beat)
      expect(Math.min(low.out, low.in)).toBe(0)
    }
    // The screen is shown what the engine plays.
    expect(r.transitionInto(late.id).moves).toEqual(applied.moves)
    expect(r.play(first.id).endRecordBeat).toBe(recordBeatOf(first, applied.endMasterBeat))
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(recordBeatOf(first, applied.endMasterBeat))
    expect(view.session.log.filter((entry) => entry.kind === 'engine' && entry.message.includes('late, in phase'))).toHaveLength(1)
    // The re-timed transition is part of the plan: the planner's own state carries it, marked as delayed.
    // The blend may run on into the outgoing audio, but never past the late record's Prime Drop (README 9e).
    expect(r.transitionInto(late.id).delayed).toMatchObject({ joinMasterBeat: joinBeat, blendUntilMasterBeat: Math.min(mixOutEndMasterBeat(first), primeDropMasterBeat(late)) })
    // While its transition was withheld the engine was told to bring the deck on silent, before the deck came on.
    expect(r.engine.calls.heldSilent).toEqual([late.id])

    // …so it can be edited again, from the join on, and the engine follows.
    const highBefore = applied.moves.high
    const target = Math.floor(highBefore.outEnd) - 2
    expect(target).toBeGreaterThan(joinBeat)
    expect(r.controller.editMove(planned.id, 'high', { outEnd: target })).toEqual({ ok: true })
    const reapplied = r.engine.calls.applied[r.engine.calls.applied.length - 1]
    expect(reapplied.moves.high.outEnd).toBe(target)
    expect(reapplied.moves.high.edited).toBe(true)
    expect(r.engine.outgoing.get(first.id)).toBe(reapplied)
    expect(r.transitionInto(late.id).moves.high.outEnd).toBe(target)
    // Nothing can be dragged to before the record was on.
    expect(r.controller.editMove(planned.id, 'mid', { inStart: start }).ok).toBe(true)
    expect(r.transitionInto(late.id).moves.mid.inStart).toBeGreaterThanOrEqual(joinBeat)
    // Reset restores the re-timed automatic plan, not the one made before the deck was late.
    expect(r.controller.resetMoves(planned.id)).toEqual({ ok: true })
    const restored = r.transitionInto(late.id)
    expect(restored.delayed).toBeDefined()
    expect(restored.endMasterBeat).toBe(applied.endMasterBeat)
    expect(restored.moves.high.outEnd).toBe(highBefore.outEnd)
    for (const band of BANDS) {
      for (const beat of [restored.moves[band].outStart, restored.moves[band].outEnd, restored.moves[band].inStart, restored.moves[band].inEnd]) expect(beat).toBeGreaterThanOrEqual(joinBeat)
    }
    expect(r.engine.outgoing.get(first.id)?.moves).toEqual(restored.moves)

    await run(r, planned.endMasterBeat + 1)
    expect(r.engine.sounding()).toEqual([late.id])
    expect(r.engine.ended).toEqual([first.id])
    expect(count(r.engine.calls.prepare, late.id)).toBe(1)
    expect(count(r.engine.calls.schedule, late.id)).toBe(1)
  })

  it('brings a deck made 20 s late in, in phase, inside the runway, with no silence on the way', async () => {
    const { r, first, late, planned } = await withPendingUpcoming()
    const start = planned.startMasterBeat
    // The test-only delay: the preparation is held back for 20 s of the session (42 beats at 126 BPM).
    const delayBeats = Math.ceil((20 * r.view().targetBpm) / 60)
    const joinAt = start + delayBeats
    // The whole wait fits in what the first deck holds: the late runway past its mix-out (or its audio, if shorter).
    expect(joinAt).toBeLessThan(playableEndMasterBeat(first) - 8)
    expect(joinAt).toBeGreaterThan(mixOutEndMasterBeat(first))
    const codes = new Set<string>()
    const silentAt: number[] = []
    const watch = (): void => {
      if (r.engine.beat >= playStartMasterBeat(first) && r.engine.sounding().length === 0) silentAt.push(r.engine.beat)
      const alert = r.view().alert
      if (alert) codes.add(alert.code)
    }
    await run(r, joinAt, watch)
    expect(r.engine.sounding()).toEqual([first.id])
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(playableEndRecordBeat(first))

    r.engine.finishPrepare(late.id)
    await settle()
    r.controller.tick()
    await settle()
    // In phase: the record comes on where the plan has its beats, not from its start.
    expect(r.engine.scheduled.get(late.id)).toEqual({ late: true, atBeat: joinAt })
    expect(r.engine.decks.get(late.id)?.play.anchorMasterBeat).toBe(late.anchorMasterBeat)
    expect(r.engine.decks.get(late.id)?.play.startRecordBeat).toBe(late.startRecordBeat)
    expect(r.view().decks[late.id]).toMatchObject({ status: 'scheduled', late: true, lateBeats: delayBeats })
    const applied = r.engine.incoming.get(late.id) as Transition
    expect(applied.id).toBe(planned.id)
    expect(applied.delayed).toBeDefined()
    // The first record ends inside what its deck holds, never on audio it does not have.
    const firstEnd = r.engine.decks.get(first.id)?.play.endRecordBeat as number
    expect(firstEnd).toBeLessThanOrEqual(playableEndRecordBeat(first))
    expect(masterBeatOf(first, firstEnd)).toBeGreaterThanOrEqual(joinAt)

    await run(r, Math.max(applied.endMasterBeat, masterBeatOf(first, firstEnd)) + 4, watch)
    expect(r.engine.sounding()).toEqual([late.id])
    expect(r.engine.ended).toContain(first.id)
    // Something played on every tick from the start to here, and nothing worse than "late" was ever shown.
    expect(silentAt).toEqual([])
    expect([...codes]).toEqual(['deck-late'])
    expect(r.view().alert).toBeNull()
  })

  it('does not call a deck late that comes on inside the margin, before the first beat of its transition', async () => {
    for (const before of [0.3, 0.05, 0]) {
      const { r, first, late, planned } = await withPendingUpcoming()
      const start = planned.startMasterBeat
      const appliedCount = (): number => r.engine.calls.applied.filter((transition) => transition.id === planned.id).length
      const applied = appliedCount()
      const logged = r.view().session.log.length

      // Inside the margin the fades are taken out of the engine, in case the deck does not make it…
      await run(r, start - 0.375, undefined, 0.125)
      expect(r.engine.outgoing.has(first.id)).toBe(false)
      expect(r.engine.calls.heldSilent).toEqual([late.id])
      // …but nobody is told the record is late while it can still be on time.
      expect(r.view().holds).toEqual({})
      expect(r.view().alert).toBeNull()

      if (before < 0.375) await run(r, start - before, undefined, 0.025)
      r.engine.finishPrepare(late.id)
      await settle()
      expect(r.engine.scheduled.get(late.id)?.atBeat).toBeCloseTo(start - before, 9)

      // The transition plays exactly as planned: same plan, re-applied, not re-timed.
      expect(appliedCount()).toBe(applied + 1)
      expect(r.engine.outgoing.get(first.id)).toBe(planned)
      expect(r.engine.incoming.get(late.id)).toBe(planned)
      expect(r.transitionInto(late.id)).toBe(planned)
      expect(r.transitionInto(late.id).delayed).toBeUndefined()
      expect(r.play(first.id).endRecordBeat).toBe(recordBeatOf(first, planned.endMasterBeat))
      expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(recordBeatOf(first, planned.endMasterBeat))
      expect(r.controller.editMove(planned.id, 'high', { outEnd: planned.endMasterBeat - 1 }).ok).toBe(true)

      await run(r, start + 2)
      expect(r.view().holds).toEqual({})
      expect(r.view().alert).toBeNull()
      expect(r.view().decks[late.id]).toMatchObject({ status: 'scheduled' })
      const since = r.view().session.log.slice(logged).map((entry) => entry.message).join('\n')
      if (before > 0) {
        expect(since).not.toContain('not ready for its transition')
      } else {
        // The start went by without the deck for an instant, and the log said so; it also says that the record made it.
        expect(since).toContain('came on just in time after all')
      }
      expect(since).not.toContain('could not be re-timed')
      expect(since).not.toContain('late, in phase')
      expect(r.engine.sounding().sort()).toEqual([first.id, late.id].sort())
    }
  })

  it('surfaces the end of what the deck holds as an error, and recovers when a deck finally arrives', async () => {
    const { r, first, late, planned } = await withPendingUpcoming()
    // The deck runs out at its window end: the end of the audio, or the late runway past the mix-out if that is sooner.
    const audioEnd = playableEndMasterBeat(first)
    expect(audioEnd).toBe(Math.min(audioEndMasterBeat(first), mixOutEndMasterBeat(first) + LATE_RUNWAY_BEATS))
    const codes = new Set<string>()
    await run(r, audioEnd - 10, () => {
      const alert = r.view().alert
      if (alert) codes.add(alert.code)
    })
    expect(r.view().alert).toMatchObject({ severity: 'error', code: 'running-out' })
    expect(r.view().alert?.message).toContain('runs out of audio in 10 beats')
    expect(r.engine.sounding()).toEqual([first.id])
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(playableEndRecordBeat(first))

    // By now the late record's own mix-out has come and gone: it is skipped, and the mix waits for the record after it.
    const third = r.play(r.view().currentPlayId)
    expect(third.id).not.toBe(late.id)
    expect(r.view().holds[planned.id]).toMatchObject({ phase: 'skipped' })
    expect(r.view().holds[r.transitionInto(third.id).id]).toMatchObject({ phase: 'waiting' })
    expect(r.view().decks[late.id]?.status ?? 'ended').toBe('ended')
    expect(r.engine.decks.has(late.id)).toBe(false)

    await run(r, audioEnd + 4)
    expect(r.engine.sounding()).toEqual([])
    expect(r.view().alert).toMatchObject({ severity: 'error', code: 'silence' })
    expect([...codes]).toEqual(['deck-late', 'running-out'])

    r.engine.finishPrepare(third.id)
    await settle()
    r.controller.tick()
    await settle()
    expect(r.engine.scheduled.get(third.id)?.late).toBe(true)
    expect(r.engine.sounding()).toEqual([third.id])
    expect(r.view().alert).toBeNull()
    const applied = r.engine.incoming.get(third.id) as Transition
    // Nothing is left to blend with: the record simply fades in from where it joined.
    for (const band of BANDS) {
      expect(applied.moves[band].inStart).toBeGreaterThanOrEqual(audioEnd + 4)
      expect(applied.moves[band].inEnd - applied.moves[band].inStart).toBeLessThanOrEqual(1)
    }
  })

  it('mixes straight into the record after it when the late one misses its whole slot', async () => {
    const { r, first, late, planned } = await withPendingUpcoming()
    // Everything else is prepared as soon as it is asked for; only the late record stays stuck.
    const finishOthers = (): void => {
      for (const [playId, deck] of r.engine.decks) if (playId !== late.id && deck.status === 'preparing') r.engine.finishPrepare(playId)
    }
    await run(r, planned.startMasterBeat + 2, finishOthers)
    const third = r.play(r.view().upcomingPlayId)
    const next = r.transitionInto(third.id)
    expect(next.fromPlayId).toBe(late.id)
    expect(r.view().decks[third.id].status).toBe('scheduled')

    await run(r, next.startMasterBeat + 1, finishOthers)
    const view = r.view()
    expect(view.currentPlayId).toBe(third.id)
    expect(view.holds[planned.id]).toMatchObject({ phase: 'skipped' })
    expect(view.session.log.some((entry) => entry.kind === 'warning' && entry.message.includes('is skipped'))).toBe(true)
    expect(r.engine.decks.has(late.id)).toBe(false)
    // The first record, still playing, is the one faded out by the transition into the third.
    expect(r.engine.outgoing.get(first.id)?.id).toBe(next.id)
    expect(r.engine.outgoing.get(first.id)?.toPlayId).toBe(third.id)
    expect(r.engine.incoming.get(third.id)?.id).toBe(next.id)
    expect(r.engine.sounding().sort()).toEqual([first.id, third.id].sort())
    expect(r.engine.decks.get(first.id)?.play.endRecordBeat).toBe(Math.min(playableEndRecordBeat(first), recordBeatOf(first, next.endMasterBeat)))
    expect(view.alert).toBeNull()

    await run(r, next.endMasterBeat + 1, finishOthers)
    expect(r.engine.sounding()).toEqual([third.id])
    expect(r.engine.getDeckIds()).not.toContain(first.id)
  })
})

describe('a record that cannot be prepared', () => {
  it('is retried once, then left out and replaced automatically', async () => {
    const lib = standardLibrary(['a', 'b', 'c'])
    const r = rig(lib)
    await r.controller.start(lib.playlist.id)
    await settle()
    const current = r.play(r.view().currentPlayId)
    const bad = lib.records.find((record) => record.id !== current.recordId && record.id !== r.play(r.view().upcomingPlayId).recordId)
    if (!bad) throw new Error('fixture has no third record')
    r.engine.failRecords.set(bad.id, 'unsupported codec')

    expect((await r.controller.overrideNext(bad.id)).ok).toBe(true)
    const badPlay = r.play(r.view().upcomingPlayId)
    expect(badPlay.recordId).toBe(bad.id)
    await settle()

    const view = r.view()
    const replacement = r.play(view.upcomingPlayId)
    expect(replacement.recordId).not.toBe(bad.id)
    expect(view.decks[replacement.id].status).toBe('scheduled')
    expect(count(r.engine.calls.prepare, badPlay.id)).toBe(2)
    expect(r.engine.decks.has(badPlay.id)).toBe(false)
    expect(view.lastError).toContain('unsupported codec')
    const messages = view.session.log.map((entry) => entry.message).join('\n')
    expect(messages).toContain('trying once more')
    expect(messages).toContain('left out of the selection')
    expect(messages).toContain('selected automatically')
    // It stays out of the selection, also when a human asks for it, and the reason given is the true one.
    expect(await r.controller.overrideNext(bad.id)).toEqual({ ok: false, reason: expect.stringContaining('unsupported codec') })
    expect(r.engine.outgoing.get(current.id)?.toPlayId).toBe(replacement.id)
    expect(replacement.selection.excludedOther).toContainEqual({ recordId: bad.id, reason: expect.stringContaining('could not be prepared for playback (unsupported codec)') })
    // The replacement is the machine's doing: logged as such, by the planner, once.
    const automatic = view.session.log.filter((entry) => entry.message.includes('selected automatically'))
    expect(automatic).toHaveLength(1)
    expect(automatic[0].kind).toBe('engine')
    // One log: the controller's entries and the planner's are the same list, in the order things happened.
    const kinds = view.session.log.map((entry) => entry.message)
    expect(kinds.findIndex((m) => m.includes('trying once more'))).toBeLessThan(kinds.findIndex((m) => m.includes('left out of the selection')))
    expect(kinds.findIndex((m) => m.includes('left out of the selection'))).toBeLessThan(kinds.findIndex((m) => m.includes('selected automatically')))
    expect(new Set(view.session.log).size).toBe(view.session.log.length)
    for (let i = 1; i < view.session.log.length; i++) expect(view.session.log[i].masterBeat).toBeGreaterThanOrEqual(view.session.log[i - 1].masterBeat)
  })

  it('comes back into the selection when its file is replaced', async () => {
    const lib = standardLibrary(['a', 'b', 'c'])
    const r = rig(lib)
    await r.controller.start(lib.playlist.id)
    await settle()
    const current = r.play(r.view().currentPlayId)
    const bad = lib.records.find((record) => record.id !== current.recordId && record.id !== r.play(r.view().upcomingPlayId).recordId)
    if (!bad) throw new Error('fixture has no third record')
    r.engine.failRecords.set(bad.id, 'unsupported codec')
    await r.controller.overrideNext(bad.id)
    await settle()
    expect((await r.controller.overrideNext(bad.id)).ok).toBe(false)
    // A new file for the same record: the failure was about the old one.
    r.engine.failRecords.delete(bad.id)
    const index = lib.records.indexOf(bad)
    lib.records[index] = { ...bad, audio: bad.audio ? { ...bad.audio, importedAt: '2031-01-01T00:00:00.000Z' } : bad.audio }
    r.controller.onLibraryChanged()
    expect((await r.controller.overrideNext(bad.id)).ok).toBe(true)
    await settle()
    expect(r.view().decks[r.view().upcomingPlayId ?? '']?.status).toBe('scheduled')
  })

  it('is replaced even inside the lock window', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    r.engine.autoPrepare = false
    expect(r.controller.reroll().ok).toBe(true)
    await settle()
    const doomed = r.play(r.view().upcomingPlayId)
    await run(r, 70)
    expect(r.view().lock?.locked).toBe(true)

    r.engine.failPrepare(doomed.id, 'the file is gone')
    await settle()
    expect(r.view().upcomingPlayId).toBe(doomed.id)
    r.engine.failPrepare(doomed.id, 'the file is gone')
    await settle()

    const replacement = r.play(r.view().upcomingPlayId)
    expect(replacement.id).not.toBe(doomed.id)
    expect(replacement.recordId).not.toBe(doomed.recordId)
    expect(r.view().lock?.locked).toBe(true)
    expect(r.view().session.log.some((entry) => entry.message.includes('inside the lock window'))).toBe(true)
    // The lock itself is back in force for the human.
    expect(r.controller.reroll().ok).toBe(false)

    r.engine.finishPrepare(replacement.id)
    await settle()
    await run(r, 100)
    expect(r.view().currentPlayId).toBe(replacement.id)
    expect(r.view().holds).toEqual({})
    expect(r.engine.sounding()).toHaveLength(2)
  })
})

describe('a planned record that is taken away in the library', () => {
  const removeRecord = (lib: TestLibrary, recordId: RecordId): void => {
    lib.records.splice(lib.records.findIndex((record) => record.id === recordId), 1)
  }

  it('replaces the next record when it is deleted, even inside the lock window, and names it in the log', async () => {
    for (const locked of [false, true]) {
      const r = rig(standardLibrary())
      await r.controller.start(r.lib.playlist.id)
      await settle()
      const doomed = r.play(r.view().upcomingPlayId)
      const title = r.lib.records.find((record) => record.id === doomed.recordId)?.title as string
      if (locked) {
        await run(r, r.transitionInto(doomed.id).startMasterBeat - 8)
        expect(r.view().lock?.locked).toBe(true)
      }

      // A record nobody planned goes without a trace in the session.
      const bystander = r.lib.records.find((record) => record.id !== doomed.recordId && record.id !== r.play(r.view().currentPlayId).recordId) as { id: RecordId }
      const logged = r.view().session.log.length
      removeRecord(r.lib, bystander.id)
      r.controller.onLibraryChanged()
      await settle()
      expect(r.view().upcomingPlayId).toBe(doomed.id)
      expect(r.view().session.log.length).toBe(logged)

      removeRecord(r.lib, doomed.recordId)
      r.controller.onLibraryChanged()
      await settle()

      const view = r.view()
      const replacement = r.play(view.upcomingPlayId)
      expect(replacement.id).not.toBe(doomed.id)
      expect(replacement.recordId).not.toBe(doomed.recordId)
      expect(view.session.plays.some((play) => play.id === doomed.id)).toBe(false)
      expect(r.engine.decks.has(doomed.id)).toBe(false)
      expect(r.engine.calls.release).toContain(doomed.id)
      expect(r.engine.outgoing.get(view.currentPlayId as string)?.toPlayId).toBe(replacement.id)
      expect(view.decks[replacement.id].status).toBe('scheduled')
      const entry = view.session.log.find((e) => e.message.includes('selected automatically'))
      expect(entry?.kind).toBe('engine')
      expect(entry?.message).toContain(`"${title}" was removed from the library`)
      // Never a raw record id where the title was known.
      expect(view.session.log.slice(logged).some((e) => e.message.includes(`record ${doomed.recordId}`))).toBe(false)
      if (locked) expect(entry?.message).toContain('inside the lock window')

      // Further library changes do not repeat any of it.
      const after = r.view().session.log.length
      r.controller.onLibraryChanged()
      await settle()
      expect(r.view().session.log.length).toBe(after)
      expect(r.view().upcomingPlayId).toBe(replacement.id)
    }
  })

  it('replaces the next record when it stops being playable', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const doomed = r.play(r.view().upcomingPlayId)
    const index = r.lib.records.findIndex((record) => record.id === doomed.recordId)
    r.lib.records[index] = { ...r.lib.records[index], prep: { ...r.lib.records[index].prep, confirmed: false } }
    r.controller.onLibraryChanged()
    await settle()
    const replacement = r.play(r.view().upcomingPlayId)
    expect(replacement.recordId).not.toBe(doomed.recordId)
    expect(r.engine.decks.has(doomed.id)).toBe(false)
    expect(r.view().session.log.some((e) => e.kind === 'engine' && e.message.includes('is no longer playable (preparation not confirmed)'))).toBe(true)
  })

  it('says so once, and plays on, when the record is already playing or its transition has started', async () => {
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await settle()
    const current = r.play(r.view().currentPlayId)
    const upcoming = r.play(r.view().upcomingPlayId)
    const start = r.transitionInto(upcoming.id).startMasterBeat
    await run(r, start - 4)
    const currentTitle = r.lib.records.find((record) => record.id === current.recordId)?.title as string
    removeRecord(r.lib, current.recordId)
    r.controller.onLibraryChanged()
    r.controller.onLibraryChanged()
    await settle()
    const warnings = (): string[] => r.view().session.log.filter((e) => e.kind === 'warning').map((e) => e.message)
    expect(warnings().filter((m) => m.includes(`"${currentTitle}" was removed from the library while it is playing`))).toHaveLength(1)
    expect(r.view().currentPlayId).toBe(current.id)
    expect(r.view().upcomingPlayId).toBe(upcoming.id)
    expect(r.engine.sounding()).toEqual([current.id])

    // The mix goes on into the next record, and the log still names the one that is gone.
    await run(r, start + 2)
    expect(r.view().currentPlayId).toBe(upcoming.id)
    expect(r.engine.sounding().sort()).toEqual([current.id, upcoming.id].sort())
    expect(r.view().session.log.some((e) => e.message.includes(`record ${current.recordId}`))).toBe(false)
    expect(r.view().session.log.some((e) => e.message.includes(`"${currentTitle}" goes into the history`))).toBe(true)
  })
})

describe('live controls', () => {
  it('reach the deck by role, show in the view, and are logged (knobs once they come to rest)', async () => {
    vi.useFakeTimers()
    const r = rig(standardLibrary())
    await r.controller.start(r.lib.playlist.id)
    await vi.advanceTimersByTimeAsync(0)
    const current = r.view().currentPlayId as string
    const upcoming = r.view().upcomingPlayId as string
    const userLog = (): string[] => r.view().session.log.filter((entry) => entry.kind === 'user').map((entry) => entry.message)

    expect(r.controller.setKill('current', 'low', true)).toBe(true)
    expect(r.view().decks[current].controls.kill.low).toBe(true)
    expect(userLog()).toHaveLength(1)
    expect(userLog()[0]).toContain('Low kill switch')

    for (const value of [0.9, 0.8, 0.7, 0.62]) r.controller.setEq(upcoming, 'mid', value)
    r.controller.setFilter('upcoming', -0.5)
    expect(r.view().decks[upcoming].controls.eq.mid).toBe(0.62)
    expect(r.view().decks[upcoming].controls.filter).toBe(-0.5)
    expect(r.view().decks[current].controls.eq.mid).toBe(1)
    expect(userLog()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(600)
    expect(userLog()).toHaveLength(3)
    expect(userLog().join('\n')).toContain('Mid EQ of')
    expect(userLog().join('\n')).toContain('62%')
    // The same units the knob shows (a cutoff in Hz), not a share of its travel.
    expect(userLog().join('\n')).toMatch(/Filter of "Track B" set to low-pass \d+(\.\d)? k?Hz\./)

    r.controller.pitchDip('current', 0.92)
    r.controller.pitchDip('current', 0.88)
    r.controller.pitchDip('current', null)
    await vi.advanceTimersByTimeAsync(600)
    const pitch = userLog().filter((message) => message.includes('Pitch'))
    expect(pitch).toHaveLength(2)
    expect(pitch[0]).toContain('92%')
    expect(pitch[1]).toContain('released')

    r.controller.loopRoll('current', 0.25)
    r.controller.loopRoll('current', null)
    r.controller.brake('current', true)
    r.controller.brake('current', false)
    r.controller.scratchStart('current')
    expect(r.controller.scratchMove('current', -0.5)).toBe(true)
    r.controller.scratchEnd('current')
    r.controller.setEchoOut('current', true)
    expect(userLog().join('\n')).toContain('Loop roll of 1/4 beat')
    expect(r.view().decks[current].controls.echoOut).toBe(true)

    expect(r.controller.setFader('outgoing', 0.2)).toBe(false)
    expect(r.controller.setFader('play-does-not-exist', 0.2)).toBe(false)
    expect(r.controller.getDeckState('current')?.playId).toBe(current)
    r.controller.stop()
  })
})

describe('a long night', () => {
  it('plays 50 transitions without a gap, a second deck over a Prime Drop, a repeated preparation or a leaked deck', async () => {
    const lib = randomLibrary(7, 14)
    const r = rig(lib, { seed: 5 })
    await r.controller.start(lib.playlist.id)
    await settle()
    const seenCurrent: PlayId[] = [r.view().currentPlayId as string]
    const allPlays = new Map<PlayId, Play>()
    let gaps = 0
    let primeOverlaps = 0
    let maxDecks = 0
    let maxViewDecks = 0

    const check = (): void => {
      const view = r.view()
      for (const play of view.session.plays) allPlays.set(play.id, play)
      if (view.currentPlayId && seenCurrent[seenCurrent.length - 1] !== view.currentPlayId) seenCurrent.push(view.currentPlayId)
      const sounding = r.engine.sounding()
      const beat = r.engine.beat
      if (beat >= 0 && sounding.length === 0) gaps += 1
      for (const playId of sounding) {
        const play = allPlays.get(playId)
        if (!play) continue
        const inPrime = beat >= primeDropMasterBeat(play) && beat < masterBeatOf(play, play.prime.postprimeBreakBeat)
        if (inPrime && sounding.length > 1) primeOverlaps += 1
      }
      maxDecks = Math.max(maxDecks, r.engine.getDeckIds().length)
      maxViewDecks = Math.max(maxViewDecks, Object.keys(view.decks).length)
      expect(view.alert).toBeNull()
    }

    while (seenCurrent.length <= 50) {
      await run(r, r.engine.beat + 16, check, 0.5)
      if (r.engine.beat > 40000) throw new Error('the session stopped advancing')
    }

    expect(gaps).toBe(0)
    expect(primeOverlaps).toBe(0)
    // Outgoing, current and upcoming: never more.
    expect(maxDecks).toBeLessThanOrEqual(3)
    expect(maxViewDecks).toBeLessThanOrEqual(8)
    expect(r.view().holds).toEqual({})
    expect(Object.keys(r.view().session.plays).length).toBeLessThanOrEqual(8)

    // Every play was prepared and scheduled exactly once, and every deck but the live ones ended by itself.
    const prepared = new Set(r.engine.calls.prepare)
    expect(prepared.size).toBe(r.engine.calls.prepare.length)
    expect(new Set(r.engine.calls.schedule).size).toBe(r.engine.calls.schedule.length)
    expect(r.engine.calls.schedule.length).toBe(r.engine.calls.prepare.length)
    expect(prepared.size).toBeGreaterThanOrEqual(51)
    for (const playId of seenCurrent) expect(prepared.has(playId)).toBe(true)
    expect(r.engine.calls.release).toEqual([])
    expect(r.engine.ended.length).toBeGreaterThanOrEqual(49)
    expect(r.engine.calls.applied.length).toBe(prepared.size - 1)

    r.controller.stop()
    expect(r.engine.getDeckIds()).toEqual([])
    expect(r.view().decks).toEqual({})
  })
})

describe('SessionController.setPrepareAhead (#16 step 6b: the spare-deck experiment)', () => {
  it('prepares a deck after the current one only once its transition is near, and every deck is still on time', async () => {
    const r = rig(standardLibrary(['a', 'b', 'c', 'd', 'e', 'f']))
    r.controller.setPrepareAhead(48)
    expect((await r.controller.start(r.lib.playlist.id)).ok).toBe(true)
    await settle()
    const first = r.view()
    // The first two decks are prepared before the clock starts, as always.
    expect(r.engine.calls.prepare).toEqual([first.currentPlayId, first.upcomingPlayId])
    // The lead is the lock lead (32) + 32 here, since that is more than the 48 asked for.
    const lead = Math.max(48, DEFAULT_SETTINGS.lockLeadBeats + 32)
    const preparedAt = new Map<PlayId, number>()
    const plannedAt = new Map<PlayId, number>()
    const startOf = new Map<PlayId, number>()
    let lateEver = false
    await run(r, 1200, () => {
      const view = r.view()
      for (const play of view.session.plays) if (!plannedAt.has(play.id)) plannedAt.set(play.id, r.engine.beat)
      for (const transition of view.session.transitions) startOf.set(transition.toPlayId, transition.startMasterBeat)
      for (const id of r.engine.calls.prepare) if (!preparedAt.has(id)) preparedAt.set(id, r.engine.beat)
      for (const deck of Object.values(view.decks)) if (deck.late) lateEver = true
    })
    const later = [...preparedAt.keys()].filter((id) => id !== first.currentPlayId && id !== first.upcomingPlayId)
    expect(later.length).toBeGreaterThanOrEqual(2)
    let waited = 0
    for (const id of later) {
      const start = startOf.get(id) as number
      // Never before its lead (one tick of slack) ...
      expect(preparedAt.get(id) as number).toBeGreaterThanOrEqual(start - lead - 0.25)
      if ((preparedAt.get(id) as number) > (plannedAt.get(id) as number) + 0.25) waited++
    }
    // ... at least one of them was planned well before that and so waited ...
    expect(waited).toBeGreaterThan(0)
    // ... and no deck was ever late.
    expect(lateEver).toBe(false)
  })
})

describe('the next deck at its lock-in (#16: a reroll made seconds before the lock-in)', () => {
  /**
   * Rerolls as often as the controller takes them (every beat), with every preparation taking `prepareSec` of the
   * session's time, through three lock-ins; returns the status of the upcoming deck at each lock-in. This is what the
   * memory benchmark found: a reroll 1.9–4.4 s before the lock-in, whose preparation took 2.0–4.8 s, left the deck
   * still loading when it locked in.
   */
  async function lockInsUnderRerolls(prepareSec: number): Promise<{ statuses: string[]; refusals: string[]; closedSeen: boolean }> {
    const r = rig(standardLibrary(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']))
    expect((await r.controller.start(r.lib.playlist.id)).ok).toBe(true)
    await settle()
    r.engine.autoPrepare = false
    const bpm = r.view().targetBpm
    const prepareBeats = (prepareSec * bpm) / 60
    const askedAt = new Map<PlayId, number>()
    const statuses: string[] = []
    const refusals: string[] = []
    const seenLock = new Set<PlayId>()
    let closedSeen = false
    let nextReroll = 0
    await run(r, 900, () => {
      const beat = r.engine.beat
      for (const id of r.engine.calls.prepare) if (!askedAt.has(id)) askedAt.set(id, beat)
      for (const [id, at] of askedAt) {
        if (beat >= at + prepareBeats && r.engine.decks.get(id)?.status === 'preparing') r.engine.finishPrepare(id)
      }
      const view = r.view()
      const lock = view.lock
      if (lock && !lock.locked && lock.choiceClosed) closedSeen = true
      if (lock?.locked && !seenLock.has(lock.playId)) {
        seenLock.add(lock.playId)
        statuses.push(view.decks[lock.playId]?.status ?? 'none')
      }
      if (beat >= nextReroll) {
        nextReroll = beat + 1
        const result = r.controller.reroll()
        if (!result.ok) refusals.push(result.reason)
      }
    })
    await settle()
    return { statuses, refusals, closedSeen }
  }

  it('has the deck of the last choice ready at every lock-in, however late the human rerolls', async () => {
    // The slowest preparation any benchmark machine took (4.8 s), well inside the choice's load lead.
    expect(CHOICE_LOAD_LEAD_SEC).toBeGreaterThan(4.8)
    const { statuses, refusals, closedSeen } = await lockInsUnderRerolls(4.8)
    expect(statuses.length).toBeGreaterThanOrEqual(3)
    for (const status of statuses) expect(['ready', 'scheduled']).toContain(status)
    expect(closedSeen).toBe(true)
    // Refused in the last seconds before the lock-in, with the reason, and not only once locked.
    expect(refusals.some((reason) => reason.includes('too soon to load another record'))).toBe(true)
    expect(refusals.some((reason) => reason.includes('locked in'))).toBe(true)
  })

  it('reproduces the miss when a preparation takes longer than the load lead', async () => {
    // The same rerolls with a preparation slower than the load lead: the deck the last reroll asked for is still
    // loading at the lock-in, as every miss in the benchmarks was (the lead must cover the slowest preparation).
    const { statuses } = await lockInsUnderRerolls(CHOICE_LOAD_LEAD_SEC + 2)
    expect(statuses.some((status) => status === 'preparing')).toBe(true)
  })
})
