/**
 * Smoke check of the Perform screen, run inside the built app by `pnpm smoke`:
 * a real session on synthesized records, the real screen mounted on it, and
 * the human's gestures (a dragged fade corner, a knob, a kill switch, the reset
 * button) sent as real DOM events through the same handlers a pointer uses.
 * Played at zero master gain. Registered when the screen module is loaded
 * (App imports it at start-up).
 */
import type { PlaylistId, Settings, Transition } from '@shared/types'
import { createDemoRecords, type DemoSpec } from '../audio/demo'
import { getPlayContext, sessionActions, sessionClock, useSession } from '../session/store'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { pxPerBeat } from './timelineMath'
import { usePerformUi } from './uiStore'

declare global {
  interface Window {
    /** Measurements taken by the perform smoke check. */
    __selectorPerformSmoke?: Record<string, unknown>
  }
}

/** Four bars in (the Preprime Break), eight of Prime Drop, twelve out: the first transition starts on master beat 48. */
const STRUCTURE: DemoSpec['structure'] = [
  { kind: 'intro', bars: 1 },
  { kind: 'break', bars: 4 },
  { kind: 'drop', bars: 8, prime: true },
  { kind: 'break', bars: 8 },
  { kind: 'drop', bars: 2 },
  { kind: 'outro', bars: 2 },
]
const SPECS: DemoSpec[] = [
  { title: 'Perform Smoke One', bpm: 126, keyTonic: 9, mode: 'minor', seed: 31, structure: STRUCTURE },
  { title: 'Perform Smoke Two', bpm: 128, keyTonic: 4, mode: 'minor', seed: 32, structure: STRUCTURE },
  { title: 'Perform Smoke Three', bpm: 124, keyTonic: 0, mode: 'major', seed: 33, structure: STRUCTURE },
]

const query = <T extends Element>(selector: string): T | null => document.querySelector<T>(selector)

function pointer(target: Element, type: string, clientX: number, clientY: number, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY, ...init }))
}

registerSmokeCheck(
  'perform',
  async () => {
    const api = window.selector
    await useLibrary.getState().init()
    const original = await api.settings.get()
    const nav = useNav.getState()
    const navBefore = { screen: nav.screen, playlistId: nav.playlistId }
    const view = (): ReturnType<typeof useSession.getState> => useSession.getState()
    const setSettings = async (patch: Partial<Settings>): Promise<void> => {
      await api.settings.set(patch)
      await smokeWaitFor('the settings change to reach the store', () => (Object.keys(patch) as (keyof Settings)[]).every((key) => useLibrary.getState().settings[key] === patch[key]))
    }
    let playlistId: PlaylistId | undefined
    try {
      await setSettings({ masterGain: 0, lockLeadBeats: 8, targetBpm: 126 })
      playlistId = await createDemoRecords({ specs: SPECS, playlistName: `Smoke perform ${Date.now()}` })

      // --- pre-flight ---------------------------------------------------------------------
      sessionActions.stop()
      useNav.getState().go('perform', { playlistId })
      const screen = await smokeWaitFor('the pre-flight panel', () => query<HTMLElement>('[data-testid="perform-screen"]'))
      smokeAssert(screen.dataset.state !== 'live', 'the live surface is shown although no session plays')
      await smokeWaitFor('the playlist to be offered with its playable records', () => [...document.querySelectorAll('[data-testid="perform-playlist"]')].some((item) => item.getAttribute('aria-pressed') === 'true' && item.textContent?.includes('3 / 3 playable')))
      const startButton = query<HTMLButtonElement>('[data-testid="perform-start"]')
      smokeAssert(startButton && !startButton.disabled, 'Start is not available for a playlist of three prepared records')
      smokeAssert(query<HTMLInputElement>('[data-testid="perform-target-bpm"]')?.value === '126', 'the target tempo field does not show the setting')

      // --- start, through the controller -----------------------------------------------------
      const started = await sessionActions.start(playlistId)
      smokeAssert(started.ok, `the session did not start: ${started.ok ? '' : started.reason}`)
      usePerformUi.getState().setSideTab('next')
      usePerformUi.getState().setBeatsVisible(96)
      const canvas = await smokeWaitFor('the timeline canvas', () => query<HTMLCanvasElement>('[data-testid="perform-timeline"]'))
      smokeAssert(query<HTMLElement>('[data-testid="perform-screen"]')?.dataset.state === 'live', 'the live surface did not replace the pre-flight panel')
      const probe = await smokeWaitFor('the timeline probe', () => window.__selectorPerform?.timeline)
      const currentId = view().currentPlayId
      const upcomingId = view().upcomingPlayId
      smokeAssert(currentId && upcomingId, 'the session has no current and upcoming play')
      await smokeWaitFor('the waveform of the current record', () => getPlayContext(currentId)?.waveform, 8000)
      await smokeWaitFor('the waveform of the upcoming record', () => getPlayContext(upcomingId)?.waveform, 8000)

      // --- the timeline has drawn -----------------------------------------------------------
      await smokeWaitFor('the canvas to be sized', () => canvas.width > 300 && canvas.height > 150)
      probe.paint()
      const ink = probe.inkRatio()
      smokeAssert(ink > 0.03, `the timeline canvas is blank (ink ratio ${ink.toFixed(4)})`)

      // --- the decision is laid bare ---------------------------------------------------------
      const upcoming = view().session.plays.find((p) => p.id === upcomingId)
      smokeAssert(upcoming, 'the upcoming play is not in the session state')
      const rows = await smokeWaitFor('the candidates table', () => {
        const found = document.querySelectorAll('[data-testid="perform-candidate"]')
        return found.length > 0 ? found : null
      })
      smokeAssert(rows.length === upcoming.selection.candidates.length, `the panel lists ${rows.length} candidates, the decision has ${upcoming.selection.candidates.length}`)
      smokeAssert(query('[data-testid="perform-candidates"] tr.is-chosen'), 'the chosen candidate is not highlighted')
      smokeAssert(query<HTMLButtonElement>('[data-testid="perform-reroll"]')?.disabled === false, 'Reroll is disabled although the next record is not locked in')
      smokeAssert(query('[data-testid="perform-deck-current"]') && query('[data-testid="perform-deck-upcoming"]'), 'the current and upcoming deck strips are not both shown')

      // --- drag a fade corner through the canvas -----------------------------------------------
      const transitionNow = (): Transition => {
        const transition = view().session.transitions.find((t) => t.toPlayId === upcomingId)
        smokeAssert(transition, 'there is no transition into the upcoming play')
        return transition
      }
      const before = transitionNow().moves.high
      probe.paint()
      const handle = probe.handles().find((h) => h.transitionId === transitionNow().id && h.band === 'high' && h.key === 'inEnd')
      smokeAssert(handle && !handle.disabled, `the High fade-in end handle is ${handle ? `disabled (${handle.reason})` : 'missing'}`)
      const rect = canvas.getBoundingClientRect()
      smokeAssert(handle.clientX > rect.left && handle.clientX < rect.right && handle.clientY > rect.top && handle.clientY < rect.bottom, 'the handle is outside the canvas')
      const ppb = pxPerBeat(probe.view())
      const beatsMoved = -2
      smokeAssert(before.inEnd + beatsMoved > before.inStart && before.inEnd + beatsMoved > sessionClock() + 1, `no room to drag the corner: move ${JSON.stringify(before)}, clock ${sessionClock().toFixed(1)}`)
      pointer(canvas, 'pointerdown', handle.clientX + 1, handle.clientY - 1)
      pointer(canvas, 'pointermove', handle.clientX + (beatsMoved * ppb) / 2, handle.clientY)
      pointer(canvas, 'pointermove', handle.clientX + beatsMoved * ppb, handle.clientY + 3)
      pointer(canvas, 'pointerup', handle.clientX + beatsMoved * ppb, handle.clientY + 3)
      const after = transitionNow().moves.high
      smokeAssert(after.inEnd === before.inEnd + beatsMoved, `the drag moved the corner from beat ${before.inEnd} to ${after.inEnd}, expected ${before.inEnd + beatsMoved}`)
      smokeAssert(after.edited === true && after.inStart === before.inStart && after.outStart === before.outStart, 'the drag did not mark the move as edited, or moved other corners')
      // After release nothing follows the pointer any more.
      pointer(canvas, 'pointermove', handle.clientX + 6 * ppb, handle.clientY)
      smokeAssert(transitionNow().moves.high.inEnd === after.inEnd, 'the corner kept following the pointer after release')

      const reset = await smokeWaitFor('"Reset to auto" to become available', () => {
        const button = query<HTMLButtonElement>('[data-testid="perform-reset-moves"]')
        return button && !button.disabled ? button : null
      })
      reset.click()
      smokeAssert(transitionNow().moves.high.inEnd === before.inEnd && !transitionNow().moves.high.edited, 'reset to auto did not restore the automatic move')

      // --- knobs and switches -----------------------------------------------------------------
      const controls = (): NonNullable<ReturnType<typeof view>['decks'][string]>['controls'] => {
        const deck = view().decks[currentId]
        smokeAssert(deck, 'the current play has no deck')
        return deck.controls
      }
      const knob = query<HTMLElement>('[data-testid="perform-eq-current-low"]')
      smokeAssert(knob, 'the Low EQ knob of the current deck is missing')
      const knobRect = knob.getBoundingClientRect()
      const kx = knobRect.left + knobRect.width / 2
      const ky = knobRect.top + knobRect.height / 2
      pointer(knob, 'pointerdown', kx, ky)
      pointer(knob, 'pointermove', kx, ky + 60)
      pointer(knob, 'pointerup', kx, ky + 60)
      const turned = controls().eq.low
      smokeAssert(turned < 0.75 && turned > 0, `dragging the Low EQ knob down left it at ${turned}`)
      knob.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      smokeAssert(controls().eq.low === 1, 'double-click did not reset the Low EQ knob')

      const kill = query<HTMLButtonElement>('[data-testid="perform-kill-current-high"]')
      smokeAssert(kill, 'the High kill switch of the current deck is missing')
      kill.click()
      smokeAssert(controls().kill.high === true, 'the kill switch did not engage')
      kill.click()
      smokeAssert(controls().kill.high === false, 'the kill switch did not release')

      const dip = query<HTMLButtonElement>('[data-testid="perform-dip-current"]')
      smokeAssert(dip, 'the pitch-dip pad of the current deck is missing')
      const dipRect = dip.getBoundingClientRect()
      pointer(dip, 'pointerdown', dipRect.left + 4, dipRect.top + 4)
      smokeAssert((controls().pitch ?? 1) < 1, 'holding the pitch-dip pad did not dip the deck')
      // The pointer leaves the pad while held and is released elsewhere: the dip must still end.
      pointer(dip, 'pointerout', dipRect.left - 40, dipRect.top - 40, { relatedTarget: document.body })
      smokeAssert(controls().pitch === null, 'the pitch dip stuck after the pointer left the pad')

      // --- keyboard ---------------------------------------------------------------------------
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4', key: '4', bubbles: true }))
      smokeAssert(controls().loopRoll === 1, 'the loop-roll shortcut did not engage')
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit4', key: '4', bubbles: true }))
      smokeAssert(controls().loopRoll === null, 'the loop roll stuck after the key was released')

      probe.paint()
      const measurements = { ink: Number(ink.toFixed(4)), candidates: rows.length, canvas: [canvas.width, canvas.height], draggedTo: after.inEnd, clockBeat: Number(sessionClock().toFixed(2)) }
      window.__selectorPerformSmoke = measurements
      console.info(`[perform-smoke] ${JSON.stringify(measurements)}`)

      // --- stop ---------------------------------------------------------------------------------
      sessionActions.stop()
      await smokeWaitFor('the pre-flight panel to come back', () => query<HTMLElement>('[data-testid="perform-screen"]')?.dataset.state === 'stopped')
      smokeAssert(!query('[data-testid="perform-timeline"]'), 'the timeline is still mounted after stop')
    } finally {
      sessionActions.stop()
      useNav.getState().go(navBefore.screen, { playlistId: navBefore.playlistId })
      await api.settings.set({ masterGain: original.masterGain, lockLeadBeats: original.lockLeadBeats, targetBpm: original.targetBpm }).catch(() => undefined)
      if (playlistId) {
        const library = await api.library.get()
        for (const id of library.playlists.find((p) => p.id === playlistId)?.recordIds ?? []) await api.library.deleteRecord(id).catch(() => undefined)
        await api.library.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  60000,
)
