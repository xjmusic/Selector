import { useEffect, useMemo, useRef } from 'react'
import { useSession } from '../session/store'
import { LOG_KINDS, LOG_KIND_LABEL, logRows } from './logModel'
import { formatBarBeat, formatElapsed } from './timelineMath'
import { usePerformUi } from './uiStore'

/** Rows kept in the DOM; the log itself is capped by the controller. */
const MAX_ROWS = 250

export function LogPanel() {
  const log = useSession((s) => s.session.log)
  const bpm = useSession((s) => s.session.targetBpm)
  const kinds = usePerformUi((s) => s.logKinds)
  const toggle = usePerformUi((s) => s.toggleLogKind)
  const rows = useMemo(() => logRows(log, kinds).slice(-MAX_ROWS), [log, kinds])
  const counts = useMemo(() => {
    const out: Record<string, number> = {}
    for (const entry of log) out[entry.kind] = (out[entry.kind] ?? 0) + 1
    return out
  }, [log])

  const scrollRef = useRef<HTMLDivElement>(null)
  /** Follow the newest entry unless the human has scrolled back to read. */
  const pinned = useRef(true)
  useEffect(() => {
    const element = scrollRef.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [rows])

  return (
    <section className="pf-panel pf-log" aria-label="Decision log" data-testid="perform-log">
      <header className="pf-panel-head">
        <span className="pf-eyebrow">Decision log</span>
        <span className="grow" />
        <div className="pf-log-filters" role="group" aria-label="Kinds of entries shown">
          {LOG_KINDS.map((kind) => (
            <button key={kind} type="button" className={`pf-log-filter pf-log-${kind}${kinds.has(kind) ? ' is-on' : ''}`} aria-pressed={kinds.has(kind)} onClick={() => toggle(kind)} title={`${kinds.has(kind) ? 'Hide' : 'Show'} ${LOG_KIND_LABEL[kind].toLowerCase()} entries`}>
              {LOG_KIND_LABEL[kind]}
              <span className="num">{counts[kind] ?? 0}</span>
            </button>
          ))}
        </div>
      </header>
      <div
        className="pf-panel-scroll pf-log-scroll selectable"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24
        }}
      >
        {rows.length === 0 ? (
          <p className="pf-note">{log.length === 0 ? 'Nothing has been decided yet.' : 'Every kind of entry is filtered out.'}</p>
        ) : (
          <ol className="pf-log-list">
            {rows.map((row) => (
              <li key={row.key} className={`pf-log-row pf-log-${row.entry.kind}`}>
                <span className="pf-log-stamp num" title={`Master beat ${row.entry.masterBeat.toFixed(2)}`}>
                  {formatBarBeat(Math.max(0, row.entry.masterBeat), 4)}
                  <i>{formatElapsed(row.entry.masterBeat, bpm)}</i>
                </span>
                <span className="pf-log-kind">{LOG_KIND_LABEL[row.entry.kind]}</span>
                <span className="pf-log-message">
                  {row.entry.message}
                  {row.count > 1 && <span className="faint"> (×{row.count} while dragging)</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
