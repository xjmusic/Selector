import type { AcquireStatus, SelectorRecord } from '@shared/types'
import {
  formatBpm,
  keyOf,
  markerSummary,
  providersOf,
  statusOf,
  useLibrary,
  type RecordSort,
  type SortKey,
} from '@renderer/state/library'
import { Icon } from '@renderer/components/Icon'
import { Menu, type MenuAction } from '@renderer/components/Menu'
import { ProviderIcon, StatusPill } from '@renderer/components/badges'

export interface RecordActions {
  findOnBeatport(record: SelectorRecord): void
  cancelAcquire(record: SelectorRecord): void
  attach(record: SelectorRecord): void
  prepare(record: SelectorRecord): void
  reveal(record: SelectorRecord): void
  detach(record: SelectorRecord): void
  remove(record: SelectorRecord): void
}

interface Props {
  records: SelectorRecord[]
  sort: RecordSort
  onSort(key: SortKey): void
  actions: RecordActions
}

const ACQUIRE_LABEL: Partial<Record<AcquireStatus['stage'], string>> = {
  searching: 'Searching Beatport',
  'awaiting-purchase': 'Waiting for your purchase',
  downloading: 'Downloading',
}

function AcquireCell({ status, onCancel }: { status: AcquireStatus; onCancel(): void }) {
  const downloading = status.stage === 'downloading' && status.progress !== undefined
  const percent = Math.round(Math.min(1, Math.max(0, status.progress ?? 0)) * 100)
  const label = ACQUIRE_LABEL[status.stage] ?? status.stage
  return (
    <div className="acquire" role="status">
      <div className="acquire-line">
        <span className="acquire-label truncate" title={status.message ?? label}>
          {label}
          {downloading && <span className="num"> {percent}%</span>}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div
        className={`progress${downloading ? '' : ' progress-indeterminate'}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={downloading ? percent : undefined}
      >
        <span style={downloading ? { width: `${percent}%` } : undefined} />
      </div>
    </div>
  )
}

function SortButton({ label, sortKey, sort, onSort }: { label: string; sortKey: SortKey; sort: RecordSort; onSort(key: SortKey): void }) {
  const active = sort.key === sortKey
  return (
    <button
      type="button"
      className={active ? 'is-active' : undefined}
      title={active ? `Sorted by ${label.toLowerCase()}, ${sort.dir === 'asc' ? 'ascending' : 'descending'}` : `Sort by ${label.toLowerCase()}`}
      onClick={() => onSort(sortKey)}
    >
      {label}
      {active && <Icon name={sort.dir === 'asc' ? 'sortAsc' : 'sortDesc'} size={12} />}
    </button>
  )
}

function SortHeader({ label, sortKey, sort, onSort, numeric }: { label: string; sortKey: SortKey; sort: RecordSort; onSort(key: SortKey): void; numeric?: boolean }) {
  const active = sort.key === sortKey
  return (
    <th scope="col" className={numeric ? 'cell-num' : undefined} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <SortButton label={label} sortKey={sortKey} sort={sort} onSort={onSort} />
    </th>
  )
}

function RecordRow({ record, actions }: { record: SelectorRecord; actions: RecordActions }) {
  const acquire = useLibrary((s) => s.acquire[record.id])
  const key = keyOf(record)
  const status = statusOf(record)
  const markers = markerSummary(record)
  const hasAudio = !!record.audio

  const menu: MenuAction[] = [
    { label: 'Find on Beatport', onSelect: () => actions.findOnBeatport(record), disabled: !!acquire },
    { label: hasAudio ? 'Replace audio file…' : 'Attach file…', onSelect: () => actions.attach(record) },
    { label: 'Prepare', onSelect: () => actions.prepare(record), disabled: !hasAudio },
    { label: 'Reveal in folder', onSelect: () => actions.reveal(record), separated: true },
    { label: 'Detach audio…', onSelect: () => actions.detach(record), disabled: !hasAudio },
    { label: 'Delete record…', onSelect: () => actions.remove(record), danger: true, separated: true },
  ]

  return (
    <tr>
      <td className="cell-title">
        <div className="truncate record-title" title={record.album ? `${record.title} · ${record.album}` : record.title}>
          {record.title}
        </div>
        <div className="truncate muted record-artists" title={record.artists.join(', ')}>
          {record.artists.join(', ') || 'Unknown artist'}
        </div>
      </td>
      <td className="cell-status">
        {acquire ? <AcquireCell status={acquire} onCancel={() => actions.cancelAcquire(record)} /> : <StatusPill status={status} />}
      </td>
      <td className="cell-num">{formatBpm(record.prep.grid?.bpm)}</td>
      <td className="cell-num" title={key?.name}>
        {key?.camelot ?? '—'}
      </td>
      <td className="cell-markers">
        {record.prep.markers.length === 0 ? (
          <span className="faint">—</span>
        ) : (
          <span className="row gap-2" title={`${markers.drops} drops, ${markers.breaks} breaks${markers.hasPrime ? ', Prime Drop set' : ', no Prime Drop'}`}>
            <span className="pill pill-drop num">{markers.drops} D</span>
            <span className="pill pill-break num">{markers.breaks} B</span>
            {markers.hasPrime && <span className="pill pill-prime">Prime</span>}
          </span>
        )}
      </td>
      <td className="cell-sources">
        <span className="row gap-2">
          {providersOf(record).map((provider) => (
            <ProviderIcon key={provider} provider={provider} />
          ))}
          {record.audio?.origin === 'beatport' && <ProviderIcon provider="beatport" />}
        </span>
      </td>
      <td className="cell-actions">
        <span className="row gap-2">
          {status === 'wanted' ? (
            <button type="button" className="btn btn-sm" onClick={() => actions.findOnBeatport(record)} disabled={!!acquire}>
              Find on Beatport
            </button>
          ) : (
            <button type="button" className={`btn btn-sm${status === 'acquired' ? ' btn-primary' : ''}`} onClick={() => actions.prepare(record)}>
              Prepare
            </button>
          )}
          <Menu label={`Actions for ${record.title}`} actions={menu} />
        </span>
      </td>
    </tr>
  )
}

export function RecordsTable({ records, sort, onSort, actions }: Props) {
  return (
    <div className="table-wrap records-wrap">
      <table className="table records-table">
        <thead>
          <tr>
            {/* Title and artists share one two-line cell so the table still fits a 1100px window. */}
            <th scope="col">
              <span className="row gap-4">
                <SortButton label="Title" sortKey="title" sort={sort} onSort={onSort} />
                <SortButton label="Artists" sortKey="artists" sort={sort} onSort={onSort} />
              </span>
            </th>
            <SortHeader label="Status" sortKey="status" sort={sort} onSort={onSort} />
            <SortHeader label="BPM" sortKey="bpm" sort={sort} onSort={onSort} numeric />
            <th scope="col" className="cell-num">
              Key
            </th>
            <SortHeader label="Markers" sortKey="markers" sort={sort} onSort={onSort} />
            <th scope="col">Source</th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <RecordRow key={record.id} record={record} actions={actions} />
          ))}
        </tbody>
      </table>
    </div>
  )
}
