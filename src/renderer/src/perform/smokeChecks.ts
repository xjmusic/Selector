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
import { getPlayContext, preparedBytes, sessionActions, sessionClock, useSession } from '../session/store'
import { virtualAnchorRect } from '../onboarding/anchorRegistry'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { performLayout } from './layout'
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

      // The numbers are in a DJ's words; the selection rules are there, but folded away.
      const counts = query<HTMLElement>('[data-testid="perform-counts"]')?.textContent ?? ''
      smokeAssert(/3\s*ready to play/.test(counts) && /0\s*still to prepare/.test(counts), `the pre-flight counts read "${counts}"`)
      const advanced = query<HTMLDetailsElement>('[data-testid="perform-advanced"]')
      smokeAssert(advanced && !advanced.open && advanced.textContent?.includes('beats'), 'the selection rules are not behind a closed disclosure')
      smokeAssert(query<HTMLSelectElement>('[data-testid="output-select"]')?.options.length, 'pre-flight offers no audio output')

      // --- the first records are loaded while pre-flight is on screen -------------------------
      const primedLine = (): HTMLElement | null => query<HTMLElement>('[data-testid="perform-primed"]')
      const loadedLine = await smokeWaitFor('the first two records to be loaded ahead of Start', () => (primedLine()?.dataset.settled === 'true' ? primedLine() : null), 20000)
      const loadedWords = loadedLine.firstElementChild?.textContent
      smokeAssert(loadedWords === 'The first 2 records are loaded.', `the loading line reads "${loadedWords}"`)
      smokeAssert(!/stretching\s*\d|\d\s*%\s*stretch/i.test(query('[data-testid="perform-screen"]')?.textContent ?? ''), 'pre-flight reports progress as a percentage of stretching')
      smokeAssert(view().primed?.ready === 2 && view().status !== 'preparing', 'loading ahead changed the session status')
      smokeAssert(preparedBytes() > 0, 'nothing is held prepared although two records were loaded')
      // Start stays on screen at any window height (the guide's "press Start" must never point below the fold).
      const startBox = query<HTMLElement>('[data-testid="perform-start"]')?.getBoundingClientRect()
      smokeAssert(startBox && startBox.bottom <= window.innerHeight && startBox.top >= 0, `Start is off screen (top ${startBox?.top}, bottom ${startBox?.bottom}, window ${window.innerHeight})`)
      // The opener is named before Start, and another can be drawn: the records are let go and loaded again.
      const opener = query<HTMLElement>('[data-testid="perform-opener"]')?.textContent ?? ''
      smokeAssert(SPECS.some((spec) => spec.title === opener), `pre-flight names the opener "${opener}"`)
      smokeAssert(opener === useLibrary.getState().library.records.find((r) => r.id === view().primed?.firstRecordId)?.title, 'the opener named is not the record loaded first')
      query<HTMLButtonElement>('[data-testid="perform-reroll-opener"]')?.click()
      await smokeWaitFor('another opener to be drawn and loaded', () => primedLine()?.dataset.settled === 'true' && view().primed?.ready === 2 && view().primed?.firstRecordId !== undefined, 20000)
      const reopened = query<HTMLElement>('[data-testid="perform-opener"]')?.textContent ?? ''
      smokeAssert(reopened !== opener, `"Another opener" kept "${opener}" although three records are playable`)
      // Leaving without starting gives the memory back; coming back loads again.
      useNav.getState().go('library')
      await smokeWaitFor('the loaded records to be let go on leaving Perform', () => view().primed === null && preparedBytes() === 0)
      useNav.getState().go('perform', { playlistId })
      await smokeWaitFor('the records to be loaded again on returning', () => primedLine()?.dataset.settled === 'true' && view().primed?.ready === 2, 20000)

      // --- start, through the controller -----------------------------------------------------
      const startCalledAt = performance.now()
      const started = await sessionActions.start(playlistId)
      smokeAssert(started.ok, `the session did not start: ${started.ok ? '' : started.reason}`)
      const startMs = Math.round(performance.now() - startCalledAt)
      smokeAssert(view().primed === null, 'what was loaded ahead is still held after Start')
      smokeAssert((await smokeWaitFor('the output picker in the master bar', () => query<HTMLSelectElement>('[data-testid="perform-output"]'))).options.length >= 1, 'the master bar offers no audio output')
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
      // The live surface fits the window: nothing scrolls the whole screen, and every strip shows its kills and roll pads.
      const surface = query<HTMLElement>('[data-testid="perform-screen"]')
      const main = surface?.closest<HTMLElement>('.app-main')
      smokeAssert(surface && main && main.scrollHeight <= main.clientHeight + 1, `the live surface scrolls the screen (${main?.scrollHeight} px in ${main?.clientHeight})`)
      for (const deck of document.querySelectorAll<HTMLElement>('.pf-deck')) {
        smokeAssert(deck.scrollHeight <= deck.clientHeight + 1, `a deck strip scrolls (${deck.scrollHeight} px in ${deck.clientHeight}) at a ${window.innerWidth} x ${window.innerHeight} window`)
        const roll = deck.querySelector<HTMLElement>('.pf-pad-roll')?.getBoundingClientRect()
        smokeAssert(roll && roll.bottom <= window.innerHeight, 'the roll pads are below the bottom of the window')
      }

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
      // A mouse kill cuts on press, not on release (a held press was late by the length of the hold).
      const killRect = kill.getBoundingClientRect()
      pointer(kill, 'pointerdown', killRect.left + 4, killRect.top + 4)
      smokeAssert(controls().kill.high === true, 'the kill switch did not engage the moment it was pressed')
      pointer(kill, 'pointerup', killRect.left + 4, killRect.top + 4)
      kill.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      smokeAssert(controls().kill.high === true, 'releasing the mouse after a press toggled the kill a second time')
      pointer(kill, 'pointerdown', killRect.left + 4, killRect.top + 4)
      smokeAssert(controls().kill.high === false, 'a second press did not release the kill')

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

      // --- shortcuts with the focus on a control that is not typed into ---------------------------
      // "Selecting from" keeps the focus after a choice: the performance keys must still reach the decks,
      // and must not reach the select's type-ahead, which would change the session's playlist.
      const playlistSelect = query<HTMLSelectElement>('[data-testid="perform-playlist-switch"]')
      smokeAssert(playlistSelect, 'the "Selecting from" select is missing')
      const playlistBefore = view().playlistId
      const lowBefore = controls().kill.low
      const passedOn = playlistSelect.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q', bubbles: true, cancelable: true }))
      smokeAssert(controls().kill.low === !lowBefore, 'the Low kill shortcut did nothing while the playlist select had the focus')
      smokeAssert(!passedOn, 'a shortcut key pressed on the playlist select was left to its type-ahead')
      playlistSelect.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ', key: 'q', bubbles: true }))
      playlistSelect.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q', bubbles: true, cancelable: true }))
      smokeAssert(controls().kill.low === lowBefore, 'the Low kill did not toggle back')
      const letterPassedOn = playlistSelect.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', bubbles: true, cancelable: true }))
      smokeAssert(!letterPassedOn, 'a letter typed on the playlist select can still change the playlist by type-ahead')
      smokeAssert(playlistSelect.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true })), 'the playlist select lost its arrow keys')
      smokeAssert(view().playlistId === playlistBefore, 'the session changed playlist during the shortcut check')

      // --- the strips fit their knobs at every window width -----------------------------------------
      // The surface is laid out from its own width, so other window sizes are tried by giving it that width.
      const live = query<HTMLElement>('[data-testid="perform-screen"]')
      smokeAssert(live, 'the live surface is gone')
      const layoutProbe = window.__selectorPerform?.layout
      smokeAssert(layoutProbe, 'the layout probe is missing')
      const RAIL_W = 76
      const fits: Record<string, unknown> = {}
      try {
        live.style.alignSelf = 'flex-start'
        // 1100 is the minimum window; 1515, 1536 and 1600 are where three columns used to squeeze the strips.
        for (const [windowWidth, windowHeight] of [[1100, 700], [1240, 800], [1515, 800], [1536, 864], [1600, 900], [1720, 900], [1920, 1080], [2560, 1440]] as const) {
          const width = windowWidth - RAIL_W
          live.style.width = `${width}px`
          live.style.flex = 'none'
          live.style.height = `${windowHeight}px`
          layoutProbe.measure()
          const expected = performLayout(width)
          const name = expected.wide ? 'wide' : expected.compact ? 'compact' : 'narrow'
          await smokeWaitFor(`the ${name} layout at a ${windowWidth}px window`, () => live.dataset.layout === name)
          const strips = [...live.querySelectorAll<HTMLElement>('.pf-deck[data-play-id]')]
          smokeAssert(strips.length >= 2, `only ${strips.length} deck strips are shown at a ${windowWidth}px window`)
          const measured = strips.map((strip) => {
            const knobs = strip.querySelector<HTMLElement>('.pf-knobs')
            const fader = strip.querySelector<HTMLElement>('.pf-fader')
            smokeAssert(knobs && fader, 'a deck strip has no knob row or fader')
            const stripRect = strip.getBoundingClientRect()
            // Every control of the strip (ROLL, the insights toggle) is on screen, or the strip scrolls to it:
            // at 1100×700 the bottom rows were once cut off with no way to reach them.
            const scrolls = /auto|scroll/.test(getComputedStyle(strip).overflowY)
            const surface = live.getBoundingClientRect()
            const unreachable = [...strip.querySelectorAll<HTMLElement>('button')]
              .filter((button) => button.getBoundingClientRect().width > 0)
              .filter((button) => {
                const box = button.getBoundingClientRect()
                return box.bottom > Math.min(stripRect.bottom, surface.bottom) + 1 && !scrolls
              })
              .map((button) => button.textContent?.trim() || button.getAttribute('aria-label') || '?')
            return {
              strip: Math.round(stripRect.width),
              need: knobs.scrollWidth,
              have: knobs.clientWidth,
              faderInside: Math.round(stripRect.right - fader.getBoundingClientRect().right),
              tall: strip.scrollHeight - strip.clientHeight,
              outside: Math.round(stripRect.bottom - surface.bottom),
              unreachable,
            }
          })
          fits[`${windowWidth}x${windowHeight}`] = { layout: name, strips: measured }
          for (const m of measured) {
            smokeAssert(m.need <= m.have, `at a ${windowWidth}px window (${name}) the knob row needs ${m.need}px and has ${m.have}px in a ${m.strip}px strip: the LEVEL fader is cut off`)
            smokeAssert(m.faderInside >= 1, `at a ${windowWidth}px window (${name}) the LEVEL fader ends ${-m.faderInside}px outside its strip`)
            smokeAssert(m.outside <= 1, `at ${windowWidth}×${windowHeight} (${name}) a deck strip ends ${m.outside}px below the surface`)
            smokeAssert(m.unreachable.length === 0, `at ${windowWidth}×${windowHeight} (${name}) these deck controls are cut off and cannot be scrolled to: ${m.unreachable.join(', ')}`)
          }
        }
      } finally {
        live.style.alignSelf = ''
        live.style.width = ''
        live.style.flex = ''
        live.style.height = ''
        layoutProbe.measure()
      }
      console.info(`[perform-smoke] strips ${JSON.stringify(fits)}`)

      // --- README 10: all of the record's metadata, including the human's labels ----------------------
      const currentRecord = getPlayContext(currentId)?.record
      smokeAssert(currentRecord, 'the current play has no record')
      const currentStrip = query<HTMLElement>(`.pf-deck[data-play-id="${currentId}"]`)
      smokeAssert(currentStrip, 'the strip of the current play is missing')
      const more = currentStrip.querySelector<HTMLButtonElement>('.pf-more')
      smokeAssert(more, 'the strip has no "full metadata" control')
      more.click()
      await smokeWaitFor('the full metadata of the current record', () => currentStrip.querySelector('[data-fact="Record id"]'))
      smokeAssert(currentStrip.querySelector('[data-fact="Record id"] dd')?.textContent === currentRecord.id, 'the metadata panel does not show the record id')
      smokeAssert(currentStrip.querySelector('[data-fact="File"] dd')?.textContent?.includes(currentRecord.audio?.fileName ?? '\u0000'), 'the metadata panel does not show the audio file')
      smokeAssert(currentStrip.querySelector('[data-fact="Downbeat"]'), 'the metadata panel does not show the downbeat offset')
      smokeAssert(
        currentStrip.querySelectorAll('[data-testid="perform-deck-markers"] tbody tr').length === currentRecord.prep.markers.length,
        'the metadata panel does not list every label set in Prepare',
      )
      more.click()

      // --- the help dialog: its title and its button stay in view; the shell's shortcuts wait for it ----
      usePerformUi.getState().setHelpOpen(true)
      const dialog = await smokeWaitFor('the help dialog', () => query<HTMLElement>('.modal'))
      const scrim = query<HTMLElement>('.modal-scrim')
      const dialogBody = dialog.querySelector<HTMLElement>('.modal-body')
      const dialogTitle = dialog.querySelector<HTMLElement>('.modal-header')
      const dialogFooter = dialog.querySelector<HTMLElement>('.modal-footer')
      smokeAssert(scrim && dialogBody && dialogTitle && dialogFooter, 'the help dialog is missing a part')
      try {
        // Less room than the help needs, as in a window at its minimum height.
        scrim.style.bottom = 'auto'
        scrim.style.height = '420px'
        const box = dialog.getBoundingClientRect()
        smokeAssert(dialogBody.scrollHeight > dialogBody.clientHeight, `the help dialog was not made to overflow (${dialogBody.scrollHeight} in ${dialogBody.clientHeight})`)
        smokeAssert(dialog.scrollTop === 0 && dialogBody.scrollTop === 0, 'the help dialog opened scrolled away from its top')
        smokeAssert(dialogTitle.getBoundingClientRect().top >= box.top - 0.5, 'the title of an overflowing dialog is out of view')
        smokeAssert(dialogFooter.getBoundingClientRect().bottom <= box.bottom + 0.5, 'the buttons of an overflowing dialog are out of view')
      } finally {
        scrim.style.bottom = ''
        scrim.style.height = ''
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', key: '1', ctrlKey: true, bubbles: true, cancelable: true }))
      smokeAssert(useNav.getState().screen === 'perform', 'Ctrl+1 left the screen underneath an open dialog')
      usePerformUi.getState().setHelpOpen(false)
      await smokeWaitFor('the help dialog to close', () => !query('.modal'))

      // --- deck strips: a play keeps its strip; a rerolled next record takes the strip of the one it replaces ---
      const stripOf = (playId: string | null): string | undefined => (playId ? query<HTMLElement>(`[data-testid^="perform-deck-"][data-play-id="${playId}"]`)?.dataset.slot : undefined)
      const roles = useSession.getState()
      const currentSlot = stripOf(roles.currentPlayId)
      const upcomingSlot = stripOf(roles.upcomingPlayId)
      smokeAssert(currentSlot === 'A' && upcomingSlot === 'B', `the first record is on deck ${currentSlot} and the next on deck ${upcomingSlot}, expected A and B`)
      const replacedId = roles.upcomingPlayId
      const rerolled = sessionActions.reroll()
      smokeAssert(rerolled.ok, `the reroll was refused: ${rerolled.ok ? '' : rerolled.reason}`)
      await smokeWaitFor('the strip of the rerolled record', () => {
        const next = useSession.getState().upcomingPlayId
        return next !== replacedId && stripOf(next) !== undefined
      })
      smokeAssert(stripOf(useSession.getState().upcomingPlayId) === 'B', 'the rerolled next record did not take the strip of the record it replaced')
      smokeAssert(stripOf(useSession.getState().currentPlayId) === 'A', 'the playing deck changed strip when the next record was rerolled')
      smokeAssert(document.querySelectorAll('[data-testid^="perform-deck-"][data-slot]').length === document.querySelectorAll('.pf-decks > *').length, 'a deck strip has no slot')

      // --- tutorial anchors drawn on the canvas: the JOIN line and a fade handle of the planned transition, from the
      // timeline's own layout, land inside the canvas (the coach ring would otherwise circle empty space) ---------
      const canvasBox = canvas.getBoundingClientRect()
      // The timeline reads the canvas's place on the page at most twice a second (Timeline.tsx), and the layout sweep
      // above has just moved it: an anchor read within that half second can still use the old place. Seen on a slow
      // CI runner (the nightly memory job, issue #16 step 9); the anchor must land inside within a second.
      for (const id of ['perform-join', 'perform-fade-handle'] as const) {
        let last: ReturnType<typeof virtualAnchorRect> = null
        const inside = (): boolean => {
          last = virtualAnchorRect(id)
          if (!last) return false
          const middleX = last.x + last.w / 2
          const middleY = last.y + last.h / 2
          return middleX >= canvasBox.left && middleX <= canvasBox.right && middleY >= canvasBox.top && middleY <= canvasBox.bottom
        }
        await smokeWaitFor(`the ${id} anchor`, () => virtualAnchorRect(id))
        const deadline = performance.now() + 1500
        while (!inside() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
        smokeAssert(inside(), `the ${id} anchor (${JSON.stringify(last)}) is outside the timeline canvas (${JSON.stringify(canvasBox)})`)
      }

      probe.paint()
      const measurements = { ink: Number(ink.toFixed(4)), candidates: rows.length, canvas: [canvas.width, canvas.height], draggedTo: after.inEnd, startAfterLoadingMs: startMs, clockBeat: Number(sessionClock().toFixed(2)) }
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
