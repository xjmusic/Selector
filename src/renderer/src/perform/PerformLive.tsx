import { useEffect, useState } from 'react'
import type { PlayId } from '@shared/types'
import { sessionActions, useSession } from '../session/store'
import { toast } from '../state/toasts'
import { DecisionPanel } from './DecisionPanel'
import { DeckStrip, type DeckRole } from './DeckStrip'
import { performDeckAction } from './deckActions'
import { HelpOverlay } from './HelpOverlay'
import { LogPanel } from './LogPanel'
import { MasterBar } from './MasterBar'
import { shortcutFor } from './shortcuts'
import { Timeline } from './Timeline'
import { zoomStep } from './timelineMath'
import { usePerformUi } from './uiStore'

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) && !(target instanceof HTMLInputElement && target.type === 'range')

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const onChange = (): void => setMatches(list.matches)
    list.addEventListener('change', onChange)
    onChange()
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return matches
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
      if (isTyping(event.target)) return
      // A dialog owns the keyboard while it is open.
      if (document.querySelector('.modal')) return
      const action = shortcutFor(event)
      if (!action) return
      event.preventDefault()
      if (event.repeat) return
      const ui = usePerformUi.getState()
      switch (action.type) {
        case 'deck': {
          const view = useSession.getState()
          const playId: PlayId | null = action.deck === 'main' ? view.currentPlayId : (view.outgoingPlayId ?? view.upcomingPlayId)
          if (!playId || held.has(event.code)) return
          const release = performDeckAction(playId, action.action)
          if (release) held.set(event.code, release)
          return
        }
        case 'reroll': {
          const result = sessionActions.reroll()
          if (!result.ok) toast.error(result.reason)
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

function Decks({ max }: { max: number }) {
  const currentPlayId = useSession((s) => s.currentPlayId)
  const upcomingPlayId = useSession((s) => s.upcomingPlayId)
  const outgoingPlayId = useSession((s) => s.outgoingPlayId)
  const slots: { playId: PlayId; role: DeckRole; other: PlayId | null }[] = []
  // What can be heard comes first: while a transition runs that is the outgoing and the current record.
  if (outgoingPlayId) slots.push({ playId: outgoingPlayId, role: 'outgoing', other: currentPlayId })
  if (currentPlayId) slots.push({ playId: currentPlayId, role: 'current', other: outgoingPlayId ?? upcomingPlayId })
  if (upcomingPlayId) slots.push({ playId: upcomingPlayId, role: 'upcoming', other: currentPlayId })
  const shown = slots.slice(0, max)
  return (
    <div className="pf-decks" data-count={shown.length}>
      {shown.map((slot) => (
        <DeckStrip key={slot.playId} playId={slot.playId} role={slot.role} otherPlayId={slot.other} />
      ))}
      {shown.length === 0 && <p className="pf-note">No deck is loaded.</p>}
    </div>
  )
}

/** The surface shown while a session plays: master strip, timeline, decks, decision and log. */
export function PerformLive() {
  useShortcuts()
  const wide = useMediaQuery('(min-width: 1500px)')
  const veryWide = useMediaQuery('(min-width: 2100px)')
  const sideTab = usePerformUi((s) => s.sideTab)
  const setSideTab = usePerformUi((s) => s.setSideTab)
  const helpOpen = usePerformUi((s) => s.helpOpen)
  const setHelpOpen = usePerformUi((s) => s.setHelpOpen)
  const logCount = useSession((s) => s.session.log.length)

  return (
    <div className={`screen pf${wide ? ' pf-wide' : ''}`} data-testid="perform-screen" data-state="live">
      <MasterBar />
      <Timeline />
      <div className="pf-bottom">
        <Decks max={veryWide ? 3 : 2} />
        {wide ? (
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
