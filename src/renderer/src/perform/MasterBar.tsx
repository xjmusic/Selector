import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '../components/Modal'
import { OutputSelect } from '../components/OutputPicker'
import { masterLevel, sessionActions, sessionClock, useSession } from '../session/store'
import { useLibrary } from '../state/library'
import { attempt } from '../state/toasts'
import { onFrame } from './frame'
import { formatDb, meterFraction } from './knobMath'
import { formatBarBeat, formatElapsed, stopNeedsConfirmation } from './timelineMath'
import { usePerformUi } from './uiStore'

/** Tempo, clock, lock countdown, master level and gain, help, stop. */
export function MasterBar() {
  const targetBpm = useSession((s) => s.targetBpm)
  const tempoNote = useSession((s) => s.tempoNote)
  const pendingBpm = useSession((s) => s.pendingTargetBpm)
  const beat = useSession((s) => s.beat)
  const alert = useSession((s) => s.alert)
  const played = useSession((s) => s.session.history.length)
  const playlistId = useSession((s) => s.playlistId)
  const playlistName = useLibrary((s) => s.library.playlists.find((p) => p.id === playlistId)?.name)
  const masterGain = useLibrary((s) => s.settings.masterGain)
  const setHelpOpen = usePerformUi((s) => s.setHelpOpen)
  const [confirmStop, setConfirmStop] = useState(false)
  const [gain, setGain] = useState(masterGain)
  const meterRef = useRef<HTMLSpanElement>(null)
  const peakRef = useRef<HTMLSpanElement>(null)

  useEffect(() => setGain(masterGain), [masterGain])

  useEffect(() => {
    let peak = 0
    return onFrame(() => {
      const level = meterFraction(masterLevel())
      // The peak marker falls slowly so a short hit can be read.
      peak = Math.max(level, peak - 0.004)
      if (meterRef.current) meterRef.current.style.transform = `scaleX(${level.toFixed(3)})`
      if (peakRef.current) peakRef.current.style.left = `${(peak * 100).toFixed(1)}%`
    })
  }, [])

  // The setting is the source of truth (the controller applies it to the engine); writes are spaced out while dragging.
  const pending = useRef<number | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const commitGain = (value: number): void => {
    setGain(value)
    pending.current = value
    if (timer.current !== undefined) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      const next = pending.current
      pending.current = null
      if (next !== null) void attempt('Could not set the master gain', () => window.selector.settings.set({ masterGain: next }))
    }, 60)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const shownBeat = Math.max(0, beat)
  return (
    <header className="pf-master" data-testid="perform-master">
      <div className="pf-master-tempo" title={tempoNote ?? 'README 9a: the session tempo. Every record is time-stretched to it without changing its pitch.'}>
        <span className="pf-master-bpm num">{targetBpm}</span>
        <span className="pf-master-unit">
          BPM
          {pendingBpm !== null && <em className="num">→ {pendingBpm} next session</em>}
        </span>
      </div>
      <div className="pf-master-clock">
        <span className="pf-master-bar num" data-testid="perform-bar">
          {formatBarBeat(shownBeat, 4)}
        </span>
        <span className="pf-master-sub num">
          {formatElapsed(shownBeat, targetBpm)} · {played + 1} record{played === 0 ? '' : 's'}
        </span>
      </div>
      <div className="pf-master-playlist grow">
        <span className="pf-eyebrow">Playing from</span>
        <span className="truncate">{playlistName ?? '–'}</span>
      </div>
      {alert && (
        <div className={`pf-alert pf-alert-${alert.severity}`} role="alert" title={alert.message}>
          <span className="truncate">{alert.message}</span>
        </div>
      )}
      <div className="pf-master-out" title="Master level after the limiter">
        <span className="pf-eyebrow">Master</span>
        <span className="pf-master-meter">
          <span className="pf-master-meter-fill" ref={meterRef} />
          <span className="pf-master-meter-peak" ref={peakRef} />
        </span>
      </div>
      <div className="pf-master-output" title="Audio output. Switching interrupts the sound for a moment.">
        <span className="pf-eyebrow">Output</span>
        <OutputSelect className="pf-master-output-select" testId="perform-output" />
      </div>
      <label className="pf-master-gain" title="Master gain">
        <input
          className="range"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={gain}
          aria-label="Master gain"
          onChange={(event) => commitGain(Number(event.target.value))}
          onDoubleClick={() => commitGain(0.9)}
          data-testid="perform-master-gain"
        />
        <span className="num">{gain <= 0 ? '−∞' : formatDb(20 * Math.log10(gain))} dB</span>
      </label>
      <button type="button" className="btn btn-sm btn-icon" onClick={() => setHelpOpen(true)} aria-label="Keyboard shortcuts and help" title="Keyboard shortcuts (?)">
        ?
      </button>
      <button
        type="button"
        className="btn btn-sm btn-danger"
        onClick={() => {
          // A session that has barely begun is stopped at once: there is nothing to lose yet, and a question
          // after every false start is what makes software feel like it is in the way.
          if (stopNeedsConfirmation(sessionClock(), targetBpm)) setConfirmStop(true)
          else sessionActions.stop()
        }}
        data-testid="perform-stop"
      >
        Stop
      </button>
      {confirmStop && (
        <ConfirmDialog
          title="Stop the session?"
          message="Playback stops at once. The decision log stays readable until the next session starts."
          confirmLabel="Stop playback"
          danger
          onConfirm={() => {
            setConfirmStop(false)
            sessionActions.stop()
          }}
          onClose={() => setConfirmStop(false)}
        />
      )}
    </header>
  )
}
