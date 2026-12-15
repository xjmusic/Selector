/**
 * Help → Diagnostics…: read-only. What the app holds in memory right now against its audio-memory budget, the
 * peak this session, the tier this machine got, and what the operating system says the app uses. Nothing here can
 * be changed: DJs are never asked to tune memory (issue #16, Q5); this is for a support request.
 */
import { useEffect, useState } from 'react'
import { Modal } from '../components/Modal'
import { sharedAudioMemory } from '../engine/audioMemory'
import type { ProcessMemorySample } from '@shared/types'
import { diagnosticsView } from './diagnosticsView'

/** How often the figures are read again while the dialog is open. */
const REFRESH_MS = 1000

export function DiagnosticsDialog({ onClose }: { onClose(): void }) {
  const [ledger, setLedger] = useState(() => sharedAudioMemory().snapshot())
  const [processes, setProcesses] = useState<ProcessMemorySample[] | null>(null)

  useEffect(() => {
    let alive = true
    const read = (): void => {
      setLedger(sharedAudioMemory().snapshot())
      window.selector.diagnostics.getMemory().then(
        (samples) => {
          if (alive) setProcesses(samples)
        },
        () => undefined,
      )
    }
    read()
    const timer = setInterval(read, REFRESH_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  const view = diagnosticsView(ledger, processes)
  return (
    <Modal
      title="Diagnostics"
      onClose={onClose}
      testId="diagnostics-dialog"
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus="">
          Close
        </button>
      }
    >
      <p className="num selectable" data-testid="diagnostics-audio-memory">
        {view.headline}
      </p>
      <p className="muted">{view.tier}</p>
      {view.processes && <p className="num selectable">{view.processes}</p>}
      {view.parts.length > 0 && (
        <table className="diagnostics-table">
          <tbody>
            {view.parts.map((part) => (
              <tr key={part.label}>
                <td>{part.label}</td>
                <td className="num">{part.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ul className="muted diagnostics-counters">
        {view.counters.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </Modal>
  )
}
