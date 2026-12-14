import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { PlayId } from '@shared/types'
import { sessionActions, sessionNow, useSession } from '../session/store'
import { toast } from '../state/toasts'
import { controlKeepsKey, modalIsOpen } from '../components/keyTarget'
import { DecisionPanel } from './DecisionPanel'
import { DeckStrip } from './DeckStrip'
import { assignDeckSlots, keyboardDecks, shownDecks, slotName } from './deckSlots'
import { performDeckAction } from './deckActions'
import { HelpOverlay } from './HelpOverlay'
import { performLayout } from './layout'
import { LogPanel } from './LogPanel'
import { MasterBar } from './MasterBar'
import { shortcutFor } from './shortcuts'
import { Timeline } from './Timeline'
import { zoomStep } from './timelineMath'
import { usePerformUi } from './uiStore'

/**
 * Width of an element, followed as it changes. The surface is laid out by the
 * width it really has (the window less the rail), measured before the first
 * paint so the arrangement does not visibly jump.
 */
function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => setWidth(Math.round(element.getBoundingClientRect().width))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const probe = { measure }
    window.__selectorPerform = { ...window.__selectorPerform, layout: probe }
    return () => {
      observer.disconnect()
      if (window.__selectorPerform?.layout === probe) window.__selectorPerform = { ...window.__selectorPerform, layout: undefined }
    }
  }, [ref])
  return width
}

/**
 * Counts from 1 up to `stages`, one step per painted frame. The live surface
 * is mounted in that many slices instead of in one piece: rendering, laying
 * out and first painting all of it at once held the main thread for 60 to
 * 100 ms just as the session starts (measured in the built app), which shows
 * as a hitch. Sliced, no step is much longer than a frame.
 */
function useStagedMount(stages: number): number {
  const [stage, setStage] = useState(1)
  useEffect(() => {
    if (stage >= stages) return
    let done = false
    const next = (): void => {
      if (done) return
      done = true
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      setStage((current) => current + 1)
    }
    const frame = requestAnimationFrame(next)
    // A window that is not being rendered gets no frames; it must still end up with everything mounted.
    const timer = setTimeout(next, 60)
    return () => {
      done = true
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [stage, stages])
  return stage
}

/** Keyboard shortcuts; a held key holds its effect and every way of letting go releases it. */
function useShortcuts(): void {
  useEffect(() => {
    const held = new Map<string, () => void>()
    const releaseAll = (): void => {
      for (const release of held.values()) release()
      held.clear()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // A text field keeps every key. A focused select, slider or checkbox keeps only the keys it works
      // with: "Selecting from" holds the focus after a choice, and the performance keys must not die with it.
      if (controlKeepsKey(event.target, event.key)) return
      // A dialog owns the keyboard while it is open.
      if (modalIsOpen()) return
      const action = shortcutFor(event)
      if (!action) return
      // Also keeps the key from a focused select's type-ahead, which would change its value.
      event.preventDefault()
      if (event.repeat) return
      const ui = usePerformUi.getState()
      switch (action.type) {
        case 'deck': {
          const view = useSession.getState()
          const targets = keyboardDecks(view, lowSwapOfCurrent(), sessionNow())
          const playId: PlayId | null = action.deck === 'main' ? targets.main : targets.other
          if (!playId || held.has(event.code)) return
          const release = performDeckAction(playId, action.action)
          if (release) held.set(event.code, release)
          return
        }
        case 'reroll': {
          const result = sessionActions.reroll()
          // A refused reroll (locked, or nothing else to offer) is information, not a failure.
          if (!result.ok) toast.info(result.reason)
          return
        }
        case 'zoom':
          ui.setBeatsVisible(zoomStep(ui.beatsVisible, action.direction))
          return
        case 'help':
          ui.setHelpOpen(true)
          return
        case 'side':
          ui.setSideTab(action.tab)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      const release = held.get(event.code)
      if (!release) return
      held.delete(event.code)
      release()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    // A key released while another window has the focus never reports its keyup.
    window.addEventListener('blur', releaseAll)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', releaseAll)
      releaseAll()
    }
  }, [])
}

/** The low swap of the transition into the record playing now, which is when the keys move over to it. */
function lowSwapOfCurrent(): number | null {
  const view = useSession.getState()
  const transition = view.session.transitions.find((t) => t.toPlayId === view.currentPlayId)
  return transition ? transition.lowSwapMasterBeat : null
}

function Decks({ max }: { max: number }) {
  const currentPlayId = useSession((s) => s.currentPlayId)
  const upcomingPlayId = useSession((s) => s.upcomingPlayId)
  const outgoingPlayId = useSession((s) => s.outgoingPlayId)
  // Once a beat is often enough to move the keyboard badge across at the low swap.
  useSession((s) => s.beat)
  const keysOn = keyboardDecks({ outgoingPlayId, currentPlayId, upcomingPlayId }, lowSwapOfCurrent(), sessionNow()).main
  const shown = shownDecks({ outgoingPlayId, currentPlayId, upcomingPlayId }, max)
  // Which strip each play sits in is remembered from render to render: a play stays in its strip for its whole
  // life, only its badge (NEXT, NOW, OUT) changes. The assignment is idempotent, so a repeated render is harmless.
  const slotsRef = useRef<(PlayId | null)[]>([])
  const slots = assignDeckSlots(slotsRef.current, shown.map((deck) => deck.playId), max)
  slotsRef.current = slots
  if (shown.length === 0) {
    return (
      <div className="pf-decks" data-count={0}>
        <p className="pf-note">No deck is loaded.</p>
      </div>
    )
  }
  return (
    <div className="pf-decks" data-count={slots.length}>
      {slots.map((playId, index) => {
        const deck = shown.find((d) => d.playId === playId)
        const name = slotName(index)
        return deck ? (
          <DeckStrip key={deck.playId} playId={deck.playId} role={deck.role} otherPlayId={deck.other} slot={name} keys={deck.playId === keysOn} />
        ) : (
          // A free strip keeps its place, so the decks beside it do not move when a record leaves or arrives.
          <div key={`free-${name}`} className="pf-deck" data-testid="perform-deck-free" data-slot={name}>
            <p className="pf-note">Deck {name} is free. The next record goes here.</p>
          </div>
        )
      })}
    </div>
  )
}

/** The surface shown while a session plays: master strip, timeline, decks, decision and log. */
export function PerformLive() {
  useShortcuts()
  const rootRef = useRef<HTMLDivElement>(null)
  const width = useElementWidth(rootRef)
  // Until it is measured (one layout effect, before paint) the surface takes the arrangement that fits anywhere.
  const { wide, maxDecks, compact } = performLayout(width ?? 0)
  const sideTab = usePerformUi((s) => s.sideTab)
  const setSideTab = usePerformUi((s) => s.setSideTab)
  const helpOpen = usePerformUi((s) => s.helpOpen)
  const setHelpOpen = usePerformUi((s) => s.setHelpOpen)
  const logCount = useSession((s) => s.session.log.length)
  // First what must be in time (the master strip and the timeline), a frame later the decks, then the side panels.
  const stage = useStagedMount(3)

  return (
    <div ref={rootRef} className={`screen pf${wide ? ' pf-wide' : ''}${compact ? ' pf-compact' : ''}`} data-testid="perform-screen" data-state="live" data-layout={wide ? 'wide' : compact ? 'compact' : 'narrow'}>
      <MasterBar />
      <Timeline />
      <div className="pf-bottom">
        {stage >= 2 && <Decks max={maxDecks} />}
        {stage < 3 ? null : wide ? (
          <>
            <DecisionPanel />
            <LogPanel />
          </>
        ) : (
          <div className="pf-side">
            <div className="tabs pf-side-tabs" role="tablist">
              <button type="button" role="tab" className="tab" aria-selected={sideTab === 'next'} onClick={() => setSideTab('next')}>
                Next record
              </button>
              <button type="button" role="tab" className="tab" aria-selected={sideTab === 'log'} onClick={() => setSideTab('log')}>
                Log <span className="num faint">{logCount}</span>
              </button>
            </div>
            {sideTab === 'next' ? <DecisionPanel /> : <LogPanel />}
          </div>
        )}
      </div>
      {helpOpen && <HelpOverlay onClose={() => setHelpOpen(false)} />}
    </div>
  )
}
