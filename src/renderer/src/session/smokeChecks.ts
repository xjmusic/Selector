/**
 * Smoke check of the session controller, run inside the built app by
 * `pnpm smoke`: a real session on synthesized records that went through the
 * real bridge, the real planner, the real engine and (when the machine has an
 * audio output) a real AudioContext, played at zero master gain.
 */
import { masterBeatOf, primeDropMasterBeat } from '@core/timeline'
import { gainsAt } from '@core/transition'
import type { Play, PlayId, PlaylistId, Settings, Transition } from '@shared/types'
import { createDemoRecords, type DemoSpec } from '../audio/demo'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { deckLive, getPlayContext, masterLevel, sessionActions, sessionClock, sessionLock, sessionNow, useSession } from './store'
import type { SessionView } from './store'

declare global {
  interface Window {
    /** Measurements taken by the session smoke check. */
    __selectorSessionSmoke?: Record<string, unknown>
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Short records, so the first transition comes after 24 beats: one bar of
 * intro, two bars in (the Preprime Break), four of Prime Drop, seven out.
 */
const STRUCTURE: DemoSpec['structure'] = [
  { kind: 'intro', bars: 1 },
  { kind: 'break', bars: 2 },
  { kind: 'drop', bars: 4, prime: true },
  { kind: 'break', bars: 4 },
  { kind: 'drop', bars: 2 },
  { kind: 'outro', bars: 1 },
]
const SPECS: DemoSpec[] = [
  { title: 'Session Smoke One', bpm: 126, keyTonic: 9, mode: 'minor', seed: 21, structure: STRUCTURE },
  { title: 'Session Smoke Two', bpm: 128, keyTonic: 4, mode: 'minor', seed: 22, structure: STRUCTURE },
  { title: 'Session Smoke Three', bpm: 124, keyTonic: 0, mode: 'major', seed: 23, structure: STRUCTURE },
  { title: 'Session Smoke Four', bpm: 130, keyTonic: 2, mode: 'minor', seed: 24, structure: STRUCTURE },
]
const TARGET_BPM = 130
const LOCK_LEAD_BEATS = 4

registerSmokeCheck(
  'session',
  async () => {
    const api = window.selector
    await useLibrary.getState().init()
    const view = (): SessionView => useSession.getState()
    const playOf = (id: PlayId | null): Play => {
      const play = view().session.plays.find((p) => p.id === id)
      smokeAssert(play, `play ${id} is not in the session state`)
      return play
    }
    const transitionInto = (id: PlayId | null): Transition => {
      const transition = view().session.transitions.find((t) => t.toPlayId === id)
      smokeAssert(transition, `there is no transition into play ${id}`)
      return transition
    }
    const settingsInStore = (patch: Partial<Settings>): boolean => {
      const settings = useLibrary.getState().settings
      return (Object.keys(patch) as (keyof Settings)[]).every((key) => settings[key] === patch[key])
    }
    const setSettings = async (patch: Partial<Settings>): Promise<void> => {
      const saved = await api.settings.set(patch)
      for (const key of Object.keys(patch) as (keyof Settings)[]) smokeAssert(saved[key] === patch[key], `settings.set stored ${key} = ${String(saved[key])}, asked for ${String(patch[key])}`)
      await smokeWaitFor(`the settings change ${JSON.stringify(patch)} to reach the store`, () => settingsInStore(patch))
    }

    const original = await api.settings.get()
    const startedAt = performance.now()
    const stamp = Date.now()
    const playlists: PlaylistId[] = []
    const statuses: string[] = []
    const unsubscribe = useSession.subscribe((state) => {
      if (statuses[statuses.length - 1] !== state.status) statuses.push(state.status)
    })
    try {
      // Silent, and with a lock lead short enough that there is time to change the plan before the first transition.
      await setSettings({ masterGain: 0, lockLeadBeats: LOCK_LEAD_BEATS, targetBpm: TARGET_BPM })
      const first = await createDemoRecords({ specs: SPECS, playlistName: `Smoke session ${stamp} A` })
      playlists.push(first)
      // A second crate holding two of the same records (the bridge has no "add this record to that playlist", so they are its own copies).
      const second = await createDemoRecords({ specs: SPECS.slice(1, 3), playlistName: `Smoke session ${stamp} B` })
      playlists.push(second)
      const recordsMadeMs = Math.round(performance.now() - startedAt)
      const secondIds = useLibrary.getState().library.playlists.find((p) => p.id === second)?.recordIds ?? []
      smokeAssert(secondIds.length === 2, `the second playlist holds ${secondIds.length} records, expected 2`)

      // --- start -------------------------------------------------------------------
      const startCalledAt = performance.now()
      const started = await sessionActions.start(first)
      smokeAssert(started.ok, `the session did not start: ${started.ok ? '' : started.reason}`)
      const startMs = Math.round(performance.now() - startCalledAt)
      smokeAssert(view().status === 'playing', `status is ${view().status} after start, expected playing`)
      smokeAssert(statuses.includes('preparing') && statuses[statuses.length - 1] === 'playing', `status went ${statuses.join(' → ')}`)
      smokeAssert(view().targetBpm === TARGET_BPM && view().session.targetBpm === TARGET_BPM, 'the session does not run at the target tempo')
      smokeAssert(view().playlistId === first, 'the session is not on the playlist it was started on')
      smokeAssert(view().lastError === null && view().alert === null, `the session reports a problem: ${view().lastError ?? view().alert?.message}`)

      const currentId = view().currentPlayId
      const current = playOf(currentId)
      smokeAssert(view().upcomingPlayId, 'no upcoming play was planned')
      let upcoming = playOf(view().upcomingPlayId)
      let transition = transitionInto(upcoming.id)
      // README 9f: the Preprime Break of the next record on the Postprime Break of this one.
      smokeAssert(upcoming.anchorMasterBeat === masterBeatOf(current, current.prime.postprimeBreakBeat), 'README 9f: the upcoming Preprime Break is not on the current Postprime Break')
      smokeAssert(transition.startMasterBeat === upcoming.anchorMasterBeat && transition.fromPlayId === current.id, 'the transition does not start on the upcoming anchor')
      // README 9e: everything is over by the Prime Drop, and the outgoing record is cut there at the latest.
      smokeAssert(transition.endMasterBeat <= primeDropMasterBeat(upcoming), 'README 9e: the transition runs into the incoming Prime Drop')
      smokeAssert(masterBeatOf(current, current.endRecordBeat) === transition.endMasterBeat, 'README 9e: the outgoing record is not cut at the end of the transition')
      smokeAssert(transition.startMasterBeat === 24, `the first transition starts on master beat ${transition.startMasterBeat}, expected 24`)

      const firstDeck = view().decks[current.id]
      smokeAssert(firstDeck && (firstDeck.status === 'scheduled' || firstDeck.status === 'ready'), `the first deck is ${firstDeck?.status}`)
      smokeAssert(view().decks[upcoming.id], 'the upcoming play has no deck entry')
      const context = getPlayContext(current.id)
      smokeAssert(context?.record && context.analysis && context.structure?.prime, 'the play context of the current record is incomplete')
      smokeAssert(context.structure.prime.primeDropBeat === current.prime.primeDropBeat, 'the play context disagrees with the play about the Prime Drop')
      await smokeWaitFor('the waveform of the current record', () => getPlayContext(current.id)?.waveform, 5000)
      await smokeWaitFor('the first deck to be on', () => deckLive('current')?.status === 'scheduled', 3000)

      // Does the audio clock run? Without an output device it does not, and the timeline cannot be observed moving.
      const clockAt = sessionClock()
      await wait(400)
      const advanced = sessionClock() - clockAt
      const clockRuns = advanced > 0
      if (clockRuns) {
        smokeAssert(advanced > 0.4 && advanced < 2.5, `the clock advanced ${advanced.toFixed(2)} beats in 0.4 s at ${TARGET_BPM} BPM`)
        await smokeWaitFor('the first deck to sound', () => deckLive('current')?.audible, 3000)
        smokeAssert(Math.abs(sessionNow() - sessionClock()) < 2, 'the audible playhead is nowhere near the scheduling clock')
      }
      const lockBefore = sessionLock()
      smokeAssert(lockBefore && !lockBefore.locked && lockBefore.lockMasterBeat === 24 - LOCK_LEAD_BEATS, `the lock is not where it should be: ${JSON.stringify(lockBefore)}`)

      // --- reroll --------------------------------------------------------------------
      const rerolled = sessionActions.reroll()
      smokeAssert(rerolled.ok, `reroll was refused: ${rerolled.ok ? '' : rerolled.reason}`)
      const afterReroll = playOf(view().upcomingPlayId)
      smokeAssert(afterReroll.id !== upcoming.id && afterReroll.recordId !== upcoming.recordId, 'the reroll did not change the upcoming record')
      smokeAssert(deckLive(upcoming.id) === undefined && view().decks[upcoming.id] === undefined, 'the deck of the rerolled record was not released')
      smokeAssert(deckLive(afterReroll.id) !== undefined, 'the new upcoming record has no deck in the engine')
      smokeAssert(transitionInto(afterReroll.id).id !== transition.id, 'the reroll kept the old transition')
      smokeAssert(view().currentPlayId === currentId, 'the reroll changed the current play')
      upcoming = afterReroll

      // --- manual override -----------------------------------------------------------
      const firstIds = useLibrary.getState().library.playlists.find((p) => p.id === first)?.recordIds ?? []
      const wanted = firstIds.find((id) => id !== current.recordId && id !== upcoming.recordId)
      smokeAssert(wanted, 'no third record to override with')
      const overridden = await sessionActions.overrideNext(wanted)
      smokeAssert(overridden.ok, `the override was refused: ${overridden.ok ? '' : overridden.reason}`)
      const afterOverride = playOf(view().upcomingPlayId)
      smokeAssert(afterOverride.recordId === wanted && afterOverride.selection.mode === 'manual', 'the override did not make the requested record the next one')
      smokeAssert(deckLive(upcoming.id) === undefined && deckLive(afterOverride.id) !== undefined, 'the engine decks do not follow the override')
      upcoming = afterOverride

      // --- lock: pushed live through the settings ---------------------------------------
      await setSettings({ lockLeadBeats: 256 })
      await smokeWaitFor('the lock to be reported', () => sessionLock()?.locked && view().lock?.locked)
      const refused = sessionActions.reroll()
      smokeAssert(!refused.ok && refused.reason.includes('locked'), 'a reroll was accepted although the next record is locked in')
      smokeAssert(view().upcomingPlayId === upcoming.id, 'the refused reroll changed the plan')
      await setSettings({ lockLeadBeats: LOCK_LEAD_BEATS })
      await smokeWaitFor('the lock to be lifted', () => sessionLock()?.locked === false)

      // --- playlist switch (README 11) ----------------------------------------------------
      const switched = await sessionActions.switchPlaylist(second)
      smokeAssert(switched.ok, `the playlist switch was refused: ${switched.ok ? '' : switched.reason}`)
      const afterSwitch = playOf(view().upcomingPlayId)
      smokeAssert(secondIds.includes(afterSwitch.recordId) && afterSwitch.playlistId === second, 'the upcoming record does not come from the new playlist')
      smokeAssert(afterSwitch.selection.mode === 'playlist-switch', `the selection mode is ${afterSwitch.selection.mode}`)
      smokeAssert(view().playlistId === second && playOf(view().currentPlayId).playlistId === first, 'the switch did not mix from the old playlist into the new one')
      smokeAssert(deckLive(upcoming.id) === undefined && deckLive(afterSwitch.id) !== undefined, 'the engine decks do not follow the playlist switch')
      upcoming = afterSwitch
      transition = transitionInto(upcoming.id)

      // --- a dragged move ---------------------------------------------------------------------
      const high = transition.moves.high
      const newInEnd = high.inStart + (high.inEnd - high.inStart) / 2
      const edit = sessionActions.editMove(transition.id, 'high', { inEnd: newInEnd })
      smokeAssert(edit.ok, `the move edit was refused: ${edit.ok ? '' : edit.reason}`)
      transition = transitionInto(upcoming.id)
      smokeAssert(transition.moves.high.inEnd === newInEnd && transition.moves.high.edited === true, 'the edited move is not in the state')
      smokeAssert(view().session.log.some((entry) => entry.kind === 'user' && entry.message.includes('High move edited')), 'the edit was not logged')
      const fader = sessionActions.setFader('current', 0.8)
      smokeAssert(fader && view().decks[current.id].controls.fader === 0.8 && deckLive('current')?.user.fader === 0.8, 'a live control did not reach the deck')
      sessionActions.setFader('current', 1)

      const measurements: Record<string, unknown> = { recordsMadeMs, startMs, clockRuns, statuses: [...statuses] }
      if (clockRuns) {
        // --- the transition itself, on the real clock ------------------------------------------
        smokeAssert(sessionClock() < transition.startMasterBeat - LOCK_LEAD_BEATS, `the plan changes took until master beat ${sessionClock().toFixed(1)}, past the lock`)
        const secPerBeat = 60 / TARGET_BPM
        const msUntil = (beat: number): number => Math.max(0, (beat - sessionClock()) * secPerBeat * 1000)

        // Half-way up the edited fade-in the engine must be where the edited move says, not where the planned one was.
        const probeBeat = high.inStart + (newInEnd - high.inStart) / 2
        await wait(msUntil(probeBeat))
        const beatAtProbe = sessionClock()
        const live = deckLive(upcoming.id)
        smokeAssert(live?.status === 'scheduled', `the incoming deck is ${live?.status ?? 'missing'} half-way into its transition`)
        // Read again: had the deck come on late, the state holds the compressed moves the engine is really playing.
        const playing = transitionInto(upcoming.id)
        const lateBeats = view().decks[upcoming.id].lateBeats
        const expected = gainsAt(playing.moves.high, beatAtProbe).in
        const unedited = gainsAt(high, beatAtProbe).in
        smokeAssert(Math.abs(live.autoGain.high - expected) < 0.12, `the incoming high gain is ${live.autoGain.high.toFixed(2)} on beat ${beatAtProbe.toFixed(2)}; the edited move says ${expected.toFixed(2)} (the unedited one ${unedited.toFixed(2)})`)
        smokeAssert(lateBeats > 0 || Math.abs(expected - unedited) > 0.15, 'the probe cannot tell the edited move from the planned one')
        smokeAssert(view().currentPlayId === upcoming.id, 'the upcoming play was not promoted on its Preprime Break')
        smokeAssert(view().outgoingPlayId === current.id, 'the previous play is not reported as outgoing during the transition')
        smokeAssert(live.audible, 'the incoming deck is not sounding during its transition')
        measurements.incomingLateBeats = lateBeats
        measurements.highGainAtProbe = { beat: Number(beatAtProbe.toFixed(2)), engine: Number(live.autoGain.high.toFixed(3)), edited: Number(expected.toFixed(3)), planned: Number(unedited.toFixed(3)) }
        measurements.holds = Object.values(view().holds).map((hold) => hold.phase)

        // After the transition, on the new record's Prime Drop, it plays alone (README 9e) and the next one is planned.
        await wait(msUntil(primeDropMasterBeat(upcoming) + 1))
        const solo = deckLive(upcoming.id)
        smokeAssert(solo?.audible && solo.autoGain.low === 1 && solo.autoGain.mid === 1 && solo.autoGain.high === 1, 'the new record is not at full level on its Prime Drop')
        await smokeWaitFor('the outgoing deck to end', () => deckLive(current.id) === undefined, 2000)
        smokeAssert(view().outgoingPlayId === null, 'the outgoing play is still reported after its deck ended')
        const next = playOf(view().upcomingPlayId)
        smokeAssert(next.id !== upcoming.id && secondIds.includes(next.recordId), 'the play after the switch was not selected from the new playlist')
        smokeAssert(view().session.history.includes(current.recordId), 'the first record did not go into the history')
        smokeAssert(view().beat >= primeDropMasterBeat(upcoming), `the coarse beat in the store is ${view().beat}`)
        smokeAssert(masterLevel() < 1e-4, 'the master is not silent at zero master gain')
        smokeAssert(view().alert === null || lateBeats > 0, `the session reports: ${view().alert?.message}`)
        measurements.playedToBeat = Number(sessionClock().toFixed(2))
      }

      // --- stop -------------------------------------------------------------------------------
      sessionActions.stop()
      smokeAssert(view().status === 'stopped' && view().session.status === 'stopped', `status is ${view().status} after stop`)
      smokeAssert(view().currentPlayId === null && Object.keys(view().decks).length === 0, 'decks are still listed after stop')
      smokeAssert(deckLive(upcoming.id) === undefined && deckLive(current.id) === undefined, 'the engine still holds decks after stop')
      smokeAssert(view().session.plays.length >= 2, 'the plan is no longer visible after stop')
      smokeAssert(!sessionActions.reroll().ok, 'a reroll was accepted on a stopped session')

      measurements.totalMs = Math.round(performance.now() - startedAt)
      measurements.log = view().session.log.length
      window.__selectorSessionSmoke = measurements
      console.info(`[session-smoke] ${JSON.stringify(measurements)}`)
    } finally {
      unsubscribe()
      sessionActions.stop()
      await api.settings.set({ masterGain: original.masterGain, lockLeadBeats: original.lockLeadBeats, targetBpm: original.targetBpm }).catch(() => undefined)
      const library = await api.library.get()
      for (const playlistId of playlists) {
        for (const id of library.playlists.find((p) => p.id === playlistId)?.recordIds ?? []) await api.library.deleteRecord(id).catch(() => undefined)
        await api.library.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  90000,
)
