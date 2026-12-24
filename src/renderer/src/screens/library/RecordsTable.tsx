import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { AcquireStatus, Playlist, RecordId, SelectorRecord } from '@shared/types'
import { isTooShortToMix, tooShortMessage } from '@core/structure'
import { UNAVAILABLE_ADVICE, UNAVAILABLE_LABEL } from '@core/audioAvailability'
import {
  displayBpmOf,
  formatBpm,
  formatDuration,
  keyOf,
  markerSummary,
  providersOf,
  statusOf,
  tagBpmHintOf,
  useLibrary,
  type RecordSort,
  type SortKey,
} from '@renderer/state/library'
import { isQueuedForAnalysis, useAnalysis, useAnalysisQueue, type AnalysisJobState } from '@renderer/audio/analysisService'
import { Icon } from '@renderer/components/Icon'
import { Menu, type MenuAction } from '@renderer/components/Menu'
import { ProviderIcon, StatusPill } from '@renderer/components/badges'
import { windowOf } from './rowWindow'
import './playlistActions.css'
import './recordsTable.css'

export interface RecordActions {
  findOnBeatport(record: SelectorRecord): void
  cancelAcquire(record: SelectorRecord): void
  attach(record: SelectorRecord): void
  prepare(record: SelectorRecord): void
  reveal(record: SelectorRecord): void
  detach(record: SelectorRecord): void
  remove(record: SelectorRecord): void
  /** Opens the "Add to playlist" dialog for this record. */
  addToPlaylist(record: SelectorRecord): void
  /** Takes the record out of the local playlist being shown. */
  removeFromPlaylist(record: SelectorRecord, playlist: Playlist): void
  /** Forgets a failed analysis and tries the file again. */
  retryAnalysis(record: SelectorRecord): void
  /** For a record whose file was left in place and cannot be found: asks where it is now. */
  locate(record: SelectorRecord): void
  /** Copies a file that was left in place into the library. */
  copyIntoLibrary(record: SelectorRecord): void
}

export interface RowSelection {
  selected: ReadonlySet<RecordId>
  /** `range` is true for a shift-click: select everything from the row clicked before. */
  onToggle(recordId: RecordId, range: boolean): void
  onToggleAll(): void
}

interface Props {
  records: SelectorRecord[]
  sort: RecordSort
  onSort(key: SortKey): void
  actions: RecordActions
  selection: RowSelection
  /** The local playlist being shown, if any: its records can be taken out of it. */
  removableFrom?: Playlist
}

/**
 * Every row is exactly this tall (recordsTable.css), which is what lets a long
 * list render only the rows in view. Keep the two in step.
 */
export const ROW_HEIGHT = 47
/** Shorter lists are rendered whole: nothing to gain, and every row stays findable with Ctrl+F-style tooling. */
const WINDOW_FROM_ROWS = 120

const ACQUIRE_LABEL: Partial<Record<AcquireStatus['stage'], string>> = {
  searching: 'Opening Beatport',
  // The next step, not the state: buying a track on Beatport does not download it, and the download is what is waited for.
  'awaiting-purchase': 'Buy and download it in Beatport',
  downloading: 'Downloading',
}

function AcquireCell({ status, onCancel }: { status: AcquireStatus; onCancel(): void }) {
  const downloading = status.stage === 'downloading' && status.progress !== undefined
  const percent = Math.round(Math.min(1, Math.max(0, status.progress ?? 0)) * 100)
  const label = ACQUIRE_LABEL[status.stage] ?? status.stage
  return (
    <div className="acquire" role="status">
      <div className="acquire-line">
        <span className={`acquire-label${status.stage === 'awaiting-purchase' ? ' acquire-label-steps' : ' truncate'}`} title={status.message ?? label}>
          {label}
          {downloading && <span className="num"> {percent}%</span>}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} title="Cancel" aria-label="Cancel">
          ✕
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

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string
  sortKey: SortKey
  sort: RecordSort
  onSort(key: SortKey): void
  className: string
}) {
  const active = sort.key === sortKey
  return (
    <th scope="col" className={className} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <SortButton label={label} sortKey={sortKey} sort={sort} onSort={onSort} />
    </th>
  )
}

/** Cover art from the file's tag (or the streaming service), or a quiet placeholder of the same size. */
function Artwork({ url }: { url: string | undefined }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (!url || failedUrl === url) return <span className="record-art record-art-empty" aria-hidden="true" />
  return <img className="record-art" src={url} alt="" width={32} height={32} loading="lazy" decoding="async" draggable={false} onError={() => setFailedUrl(url)} />
}

/** What the analysis of a record is doing, if that is worth more than the plain status pill. */
type AnalysisView = { kind: 'failed'; message: string } | { kind: 'running'; percent: number } | { kind: 'queued' } | null

function analysisViewOf(record: SelectorRecord, job: AnalysisJobState | undefined, queueActive: boolean): AnalysisView {
  if (!record.audio) return null
  // A failure remembered in the library counts only for the audio it was about.
  const stored = record.analysisError && record.analysisError.audioImportedAt === record.audio.importedAt ? record.analysisError.message : undefined
  if (job?.phase === 'error') return { kind: 'failed', message: job.error ?? stored ?? 'The analysis failed.' }
  if (job && (job.phase === 'decoding' || job.phase === 'analysing' || job.phase === 'saving')) return { kind: 'running', percent: Math.round(job.progress * 100) }
  if (stored !== undefined) return { kind: 'failed', message: stored }
  if (queueActive && isQueuedForAnalysis(record)) return { kind: 'queued' }
  return null
}

interface RowProps {
  record: SelectorRecord
  actions: RecordActions
  selected: boolean
  onToggle(recordId: RecordId, range: boolean): void
  removableFrom?: Playlist
}

/** Controls inside a row keep their own clicks and keys; only the row itself opens the record. */
const fromControl = (target: EventTarget | null): boolean => target instanceof Element && target.closest('button, input, a, [role="menu"]') !== null

const RecordRow = memo(function RecordRow({ record, actions, selected, onToggle, removableFrom }: RowProps) {
  const acquire = useLibrary((s) => s.acquire[record.id])
  const job = useAnalysis((s) => s.jobs[record.id])
  const queueActive = useAnalysisQueue((s) => s.active)
  const key = keyOf(record)
  const status = statusOf(record)
  const markers = markerSummary(record)
  const hasAudio = !!record.audio
  // A file left where the DJ keeps it (issue #13), and whether it can be read right now.
  const inPlace = record.audio?.storage === 'referenced'
  const unavailable = useLibrary((s) => s.library.audioStatus?.[record.id])
  const analysis = analysisViewOf(record, job, queueActive)
  const bpm = displayBpmOf(record)
  const tagBpm = tagBpmHintOf(record)
  const tagKey = record.tagHints?.key
  const fromSerato = record.serato?.bpm !== undefined
  const seratoCues = (record.serato?.cues.length ?? 0) + (record.serato?.loops.length ?? 0)

  const menu: MenuAction[] = [
    // Buying is for a record that has no audio yet. For a file that is already here it only invited a second purchase.
    ...(hasAudio ? [] : [{ label: 'Find on Beatport', onSelect: () => actions.findOnBeatport(record), disabled: !!acquire }]),
    ...(analysis?.kind === 'failed' ? [{ label: 'Try analysing again', onSelect: () => actions.retryAnalysis(record) }] : []),
    { label: hasAudio ? 'Replace audio file…' : 'Attach file…', onSelect: () => actions.attach(record) },
    { label: 'Prepare', onSelect: () => actions.prepare(record), disabled: !hasAudio },
    ...(inPlace && unavailable && unavailable !== 'untrusted' ? [{ label: 'Locate file…', onSelect: () => actions.locate(record) }] : []),
    ...(inPlace && !unavailable ? [{ label: 'Copy into library', onSelect: () => actions.copyIntoLibrary(record) }] : []),
    { label: 'Add to playlist…', onSelect: () => actions.addToPlaylist(record), separated: true },
    ...(removableFrom ? [{ label: 'Remove from this playlist', onSelect: () => actions.removeFromPlaylist(record, removableFrom) }] : []),
    { label: 'Reveal in folder', onSelect: () => actions.reveal(record), separated: true },
    { label: inPlace ? 'Forget audio file…' : 'Detach audio…', onSelect: () => actions.detach(record), disabled: !hasAudio },
    { label: 'Delete record…', onSelect: () => actions.remove(record), danger: true, separated: true },
  ]

  const open = (): void => {
    if (hasAudio) actions.prepare(record)
  }
  const onDoubleClick = (event: MouseEvent<HTMLTableRowElement>): void => {
    if (!fromControl(event.target)) open()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>): void => {
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault()
      open()
    }
  }

  const statusCell = (): React.ReactNode => {
    if (acquire) return <AcquireCell status={acquire} onCancel={() => actions.cancelAcquire(record)} />
    // Before anything else about the file: it is not there to be read, and that is not a fault of the file.
    if (unavailable) {
      return (
        <span
          className={`pill pill-dot ${unavailable === 'offline' ? 'pill-offline' : 'pill-warn'}`}
          title={`${record.audio?.reference?.path ?? ''}\n${UNAVAILABLE_ADVICE[unavailable]}`}
          data-testid={`record-audio-${unavailable}`}
        >
          {UNAVAILABLE_LABEL[unavailable]}
        </span>
      )
    }
    if (analysis?.kind === 'failed') {
      return (
        <span className="pill pill-dot pill-danger" title={analysis.message} data-testid="record-analysis-failed">
          Can&rsquo;t read file
        </span>
      )
    }
    // "Prepared" stays "Prepared" while a grid change is being re-analysed; the queue is about what is not ready yet.
    if (status === 'acquired' && analysis?.kind === 'running') {
      return (
        <span className="pill pill-accent num" role="status" data-testid="record-analysing">
          Analysing {analysis.percent}%
        </span>
      )
    }
    if (status === 'acquired' && analysis?.kind === 'queued' && !record.analysisKey) {
      return (
        <span className="pill" title="Waiting to be analysed" data-testid="record-queued">
          Queued
        </span>
      )
    }
    if (status !== 'prepared' && record.audio && isTooShortToMix(record.audio.durationSec, record.prep.grid?.bpm)) {
      return (
        <span className="pill" title={tooShortMessage(record.audio.durationSec ?? 0)} data-testid="record-too-short">
          Too short to mix
        </span>
      )
    }
    if (status === 'prepared' && record.prep.quick) {
      return (
        <span className="pill pill-dot pill-unheard" title="Prepared from its suggestions without being heard (Accept suggestions). It plays; open it in Prepare to check it by ear and confirm." data-testid="record-quick">
          Not heard
        </span>
      )
    }
    return <StatusPill status={status} />
  }

  return (
    <tr
      aria-selected={selected}
      data-record-id={record.id}
      tabIndex={0}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    >
      <td className="cell-title">
        {/* The checkbox and the cover live inside the title cell so the column layout of the table is untouched. */}
        <div className="record-title-cell">
          <input
            type="checkbox"
            className="record-select"
            checked={selected}
            aria-label={`Select ${record.title}`}
            data-testid="record-select"
            // The click carries the shift key; change does not. onChange keeps React's controlled input satisfied.
            onClick={(event) => onToggle(record.id, event.shiftKey)}
            onChange={() => undefined}
          />
          <Artwork url={record.artworkUrl} />
          <div className="record-title-text">
            <div className="truncate record-title" title={record.title}>
              {record.title}
            </div>
            <div className="truncate muted record-artists" title={record.artists.join(', ')}>
              {record.artists.join(', ') || 'Unknown artist'}
            </div>
          </div>
        </div>
      </td>
      <td className="cell-album col-album">
        <div className="truncate muted" title={record.album}>
          {record.album || <span className="faint">—</span>}
        </div>
      </td>
      <td className="cell-status">{statusCell()}</td>
      <td className="cell-num">
        {bpm ? (
          <span
            className={bpm.source === 'grid' ? undefined : 'cell-provisional'}
            title={bpm.source === 'grid' ? undefined : bpm.source === 'detected' ? 'Detected. Check it against the grid in Prepare.' : "From the file's tag; not analysed yet."}
          >
            {formatBpm(bpm.bpm)}
          </span>
        ) : (
          <span className="faint">—</span>
        )}
        {tagBpm !== undefined && (
          <div className="cell-hint" title={fromSerato ? `Serato's beat grid in this file is at ${formatBpm(tagBpm)} BPM` : `The file's tag says ${formatBpm(tagBpm)} BPM`}>
            {fromSerato ? 'Serato' : 'tag'} {formatBpm(tagBpm)}
          </div>
        )}
      </td>
      <td className="cell-num">
        {key ? <span title={key.name}>{key.camelot}</span> : tagKey ? null : <span className="faint">—</span>}
        {/* The tag's key is shown as written (it may be "Am", "8A" or "A minor"): a hint, never compared or sorted on. */}
        {tagKey && (!key || tagKey.toUpperCase() !== key.camelot) && (
          <div className="cell-hint truncate" title={`The file's tag says ${tagKey}`}>
            {key ? `tag ${tagKey}` : tagKey}
          </div>
        )}
      </td>
      <td className="cell-num col-duration">{formatDuration(record.audio?.durationSec)}</td>
      <td className="cell-markers">
        {analysis?.kind === 'failed' ? (
          <div className="truncate error-text record-failure" title={analysis.message}>
            {analysis.message}
          </div>
        ) : record.prep.markers.length === 0 ? (
          seratoCues > 0 ? (
            <span className="cell-hint" data-testid="record-serato-cues" title="Cue points and loops you saved in Serato. Prepare uses them to suggest this record's Drops and Breaks.">
              {seratoCues} Serato {seratoCues === 1 ? 'cue' : 'cues'}
            </span>
          ) : (
            <span className="faint">—</span>
          )
        ) : (
          <span className="row gap-2" title={`${markers.drops} drops, ${markers.breaks} breaks${markers.hasPrime ? ', Prime Drop set' : ', no Prime Drop'}`}>
            <span className="pill pill-drop num">{markers.drops} D</span>
            <span className="pill pill-break num">{markers.breaks} B</span>
            {markers.hasPrime && <span className="pill pill-prime">Prime</span>}
          </span>
        )}
      </td>
      <td className="cell-sources col-source">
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
            <button type="button" className="btn btn-sm" onClick={() => actions.findOnBeatport(record)} disabled={!!acquire} title="Find on Beatport" aria-label="Find on Beatport">
              Find
            </button>
          ) : (
            <button
              type="button"
              className={`btn btn-sm${status === 'acquired' && analysis?.kind !== 'failed' ? ' btn-primary' : ''}`}
              onClick={() => actions.prepare(record)}
              title="Open in Prepare (double-click the row, or press Enter)"
              // The tutorial points at the Prepare button of one particular row.
              data-tutorial="library-prepare"
              data-record-id={record.id}
            >
              Prepare
            </button>
          )}
          <Menu label={`Actions for ${record.title}`} actions={menu} />
        </span>
      </td>
    </tr>
  )
})

export function RecordsTable({ records, sort, onSort, actions, selection, removableFrom }: Props) {
  const selectedShown = records.filter((record) => selection.selected.has(record.id)).length
  const allSelected = records.length > 0 && selectedShown === records.length

  // ---- Windowing: a long list renders only the rows near the viewport ------
  const wrapRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 })
  const windowed = records.length >= WINDOW_FROM_ROWS
  const measure = useCallback((): void => {
    const wrap = wrapRef.current
    if (!wrap) return
    setViewport((current) => {
      // Rows change only when the scroll crosses a row boundary; anything finer would re-render for nothing.
      const scrollTop = Math.floor(wrap.scrollTop / ROW_HEIGHT) * ROW_HEIGHT
      return current.scrollTop === scrollTop && current.height === wrap.clientHeight ? current : { scrollTop, height: wrap.clientHeight }
    })
  }, [])
  useLayoutEffect(measure, [measure, windowed])
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || !windowed) return
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [measure, windowed])

  const range = windowed ? windowOf(records.length, ROW_HEIGHT, viewport.scrollTop, viewport.height) : { start: 0, end: records.length }
  const shown = windowed ? records.slice(range.start, range.end) : records

  return (
    <div className="table-wrap records-wrap" ref={wrapRef} onScroll={windowed ? measure : undefined}>
      {/* Before anything is prepared the Markers column only holds dashes: it gives its room to the titles. */}
      <table className={`table records-table${records.some((record) => record.prep.markers.length > 0) ? '' : ' is-unmarked'}`} aria-rowcount={records.length + 1}>
        <thead>
          <tr>
            {/* Title and artists share one two-line cell so the table still fits a 1100px window. */}
            <th scope="col" className="col-title">
              <span className="row gap-4">
                <input
                  type="checkbox"
                  className="record-select"
                  checked={allSelected}
                  ref={(input) => {
                    // "Some but not all" has no attribute; it can only be set on the element.
                    if (input) input.indeterminate = selectedShown > 0 && !allSelected
                  }}
                  aria-label={allSelected ? 'Clear the selection' : 'Select all records shown'}
                  data-testid="record-select-all"
                  onChange={selection.onToggleAll}
                />
                <SortButton label="Title" sortKey="title" sort={sort} onSort={onSort} />
                <SortButton label="Artists" sortKey="artists" sort={sort} onSort={onSort} />
              </span>
            </th>
            <SortHeader label="Album" sortKey="album" sort={sort} onSort={onSort} className="col-album" />
            <SortHeader label="Status" sortKey="status" sort={sort} onSort={onSort} className="col-status" />
            <SortHeader label="BPM" sortKey="bpm" sort={sort} onSort={onSort} className="col-bpm cell-num" />
            <SortHeader label="Key" sortKey="key" sort={sort} onSort={onSort} className="col-key cell-num" />
            <SortHeader label="Time" sortKey="duration" sort={sort} onSort={onSort} className="col-duration cell-num" />
            <SortHeader label="Markers" sortKey="markers" sort={sort} onSort={onSort} className="col-markers" />
            <th scope="col" className="col-source">
              Source
            </th>
            <th scope="col" className="col-actions">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {/*
            The rows not rendered, as one tall row above and one below. A single cell, deliberately without colSpan:
            narrow windows hide columns, and a cell spanning more columns than are showing would add columns to
            this fixed-layout table and squeeze the title.
          */}
          {range.start > 0 && (
            <tr className="records-spacer" aria-hidden="true">
              <td style={{ height: range.start * ROW_HEIGHT }} />
            </tr>
          )}
          {shown.map((record) => (
            <RecordRow
              key={record.id}
              record={record}
              actions={actions}
              selected={selection.selected.has(record.id)}
              onToggle={selection.onToggle}
              removableFrom={removableFrom}
            />
          ))}
          {range.end < records.length && (
            <tr className="records-spacer" aria-hidden="true">
              <td style={{ height: (records.length - range.end) * ROW_HEIGHT }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
