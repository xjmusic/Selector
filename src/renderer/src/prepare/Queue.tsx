import { useEffect, useMemo, useRef, useState } from 'react'
import type { RecordId, SelectorRecord } from '@shared/types'
import { useAnalysis } from '../audio/analysisService'
import { Icon } from '../components/Icon'
import { displayBpmOf, formatBpm } from '../state/library'
import { groupQueue } from './queueModel'

interface QueueProps {
  records: readonly SelectorRecord[]
  activeId: RecordId | null
  onSelect(recordId: RecordId): void
}

function QueueRow({ record, active, onSelect }: { record: SelectorRecord; active: boolean; onSelect(recordId: RecordId): void }) {
  const job = useAnalysis((s) => s.jobs[record.id])
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const busy = job !== undefined && job.phase !== 'done' && job.phase !== 'error'
  const labels = record.prep.markers.length
  // The grid's tempo once there is one; before that what was detected, or the tag, marked as not checked.
  const shown = displayBpmOf(record)
  return (
    <button ref={ref} type="button" className="prep-queue-row" aria-current={active ? 'true' : undefined} onClick={() => onSelect(record.id)} title={record.title}>
      <span className="prep-queue-title truncate">{record.title}</span>
      <span className="prep-queue-meta num">
        {busy ? <span className="spinner prep-spinner-sm" aria-label="Analysing" /> : job?.phase === 'error' ? <span className="error-text">!</span> : shown && shown.source !== 'grid' ? (
          <span className="faint" title={shown.source === 'detected' ? 'Detected tempo, not checked yet' : 'Tempo from the file tag, not checked yet'}>
            {formatBpm(shown.bpm)}?
          </span>
        ) : (
          formatBpm(shown?.bpm)
        )}
      </span>
      <span className="prep-queue-sub truncate">{record.artists.join(', ') || 'Unknown artist'}</span>
      <span className="prep-queue-meta faint num">{labels > 0 ? `${labels} marker${labels === 1 ? '' : 's'}` : ''}</span>
    </button>
  )
}

export function Queue({ records, activeId, onSelect }: QueueProps) {
  const [text, setText] = useState('')
  const groups = useMemo(() => groupQueue(records, text), [records, text])
  const total = groups.acquired.length + groups.prepared.length
  return (
    <aside className="prep-queue" aria-label="Records to prepare">
      <div className="prep-queue-search">
        <Icon name="search" size={14} />
        <input
          className="input"
          type="search"
          placeholder="Search records"
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="Search records"
        />
      </div>
      <div className="prep-queue-scroll">
        <div className="prep-queue-group">
          <span className="pill pill-dot pill-acquired">To prepare</span>
          <span className="num faint">{groups.acquired.length}</span>
        </div>
        {groups.acquired.map((record) => (
          <QueueRow key={record.id} record={record} active={record.id === activeId} onSelect={onSelect} />
        ))}
        {groups.acquired.length === 0 && <p className="prep-queue-none faint">{text ? 'No match.' : 'Nothing waiting. Every record with audio is prepared.'}</p>}
        <div className="prep-queue-group">
          <span className="pill pill-dot pill-prepared">Prepared</span>
          <span className="num faint">{groups.prepared.length}</span>
        </div>
        {groups.prepared.map((record) => (
          <QueueRow key={record.id} record={record} active={record.id === activeId} onSelect={onSelect} />
        ))}
        {groups.prepared.length === 0 && <p className="prep-queue-none faint">{text && total === 0 ? 'No match.' : 'None yet.'}</p>}
      </div>
    </aside>
  )
}
