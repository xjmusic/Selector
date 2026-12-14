import { useEffect, useRef, useState } from 'react'
import { Menu } from '../components/Menu'
import { ConfirmDialog } from '../components/Modal'
import { useNav } from '../state/nav'
import { COPY } from './copy'
import { STEP_COUNT, type GuideAction } from './model'
import { finishCelebration, hideTips, openWelcome, restartTutorial, useOnboarding } from './store'

function runAction(action: GuideAction): void {
  switch (action.kind) {
    case 'go':
      useNav.getState().go(action.screen, action.params)
      return
    case 'celebrated':
      void finishCelebration()
      return
    case 'restart':
      void restartTutorial()
  }
}

/**
 * The tutorial's persistent line at the top of every screen: where the user
 * is ("2 of 5"), what to do next in one sentence, and a button when the next
 * thing lives on another screen. Exactly 40 px tall and never wraps (the live
 * Perform surface has 48 px to spare at the smallest window); a sentence that
 * does not fit is cut short with the whole of it in the tooltip.
 */
export function GuideBar() {
  const view = useOnboarding((s) => s.view)
  const [confirmHide, setConfirmHide] = useState(false)
  // One short flash of the bar when the step changes, so the change is noticed without reading.
  const [flash, setFlash] = useState(false)
  const lastKey = useRef<string | null>(null)
  useEffect(() => {
    if (!view) return
    if (lastKey.current !== null && lastKey.current !== view.key) {
      setFlash(true)
      const timer = setTimeout(() => setFlash(false), 650)
      lastKey.current = view.key
      return () => clearTimeout(timer)
    }
    lastKey.current = view.key
  }, [view])

  if (!view) return null
  const full = `${view.lead}${view.text ? ` ${view.text}` : ''}`
  const chip = view.tone === 'demo' ? 'Demo' : view.tone === 'step' && view.step ? `${view.step} of ${STEP_COUNT}` : null
  return (
    <div className={`guide-bar is-${view.tone}${flash ? ' is-flash' : ''}`} data-testid="guide-bar" data-key={view.key} data-step={view.step ?? view.tone}>
      {view.tone === 'done' && (
        <span className="guide-bar-check" aria-hidden="true">
          ✓
        </span>
      )}
      {chip && <span className="pill pill-accent num guide-bar-chip">{chip}</span>}
      {view.tone === 'step' && view.step && (
        <span className="guide-bar-dots" aria-hidden="true">
          {Array.from({ length: STEP_COUNT }, (_, index) => (
            <i key={index} className={index + 1 < (view.step ?? 0) ? 'is-done' : index + 1 === view.step ? 'is-current' : ''} />
          ))}
        </span>
      )}
      <span className="guide-bar-text truncate" title={full} role="status" aria-live="polite" data-testid="guide-bar-text">
        <strong>{view.lead}</strong>
        {view.text && ` ${view.text}`}
      </span>
      {view.bonus && (
        <span className="guide-bar-bonus">
          <span className={`guide-bar-chip-bonus${view.bonus.touched ? ' is-done' : ''}`} data-testid="guide-bonus-touched">
            {view.bonus.touched ? '✓' : '○'} {COPY.done.touched}
          </span>
          <span className={`guide-bar-chip-bonus${view.bonus.planEdited ? ' is-done' : ''}`} data-testid="guide-bonus-plan">
            {view.bonus.planEdited ? '✓' : '○'} {COPY.done.planEdited}
          </span>
        </span>
      )}
      {view.action && (
        <button type="button" className={`btn btn-sm ${view.tone === 'reference' ? '' : 'btn-primary'} guide-bar-action`} onClick={() => runAction(view.action as GuideAction)} data-testid="guide-bar-action">
          {view.action.label}
        </button>
      )}
      <Menu
        label="Tutorial options"
        triggerAnchor="guide-bar-menu"
        actions={[
          { label: 'Show welcome again', onSelect: openWelcome },
          { label: COPY.actions.restart, onSelect: () => void restartTutorial() },
          { label: 'Hide all tutorial tips', onSelect: () => setConfirmHide(true), separated: true },
        ]}
      />
      {confirmHide && (
        <ConfirmDialog
          title={COPY.hide.title}
          message={COPY.hide.message}
          confirmLabel={COPY.hide.confirm}
          cancelLabel={COPY.hide.keep}
          focusCancel
          onConfirm={() => {
            setConfirmHide(false)
            void hideTips()
          }}
          onClose={() => setConfirmHide(false)}
        />
      )}
    </div>
  )
}
