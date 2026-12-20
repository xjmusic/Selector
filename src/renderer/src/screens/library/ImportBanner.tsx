import { useState } from 'react'
import type { ImportSkip } from '@shared/types'
import { cancelImport, dismissImportResult, useImportJob } from '@renderer/state/importJob'
import { FullVersionLink } from '@renderer/components/FullVersionLink'
import { Icon } from '@renderer/components/Icon'
import { useLibrary } from '@renderer/state/library'
import { errorMessage, toast } from '@renderer/state/toasts'
import { REASON_LABEL, summariseImport } from './importSummary'
import './importBanner.css'

/** A folder of a thousand files with one typo in the extension list would otherwise be a thousand rows. */
const MAX_DETAIL_ROWS = 200

function SkipRow({ skip }: { skip: ImportSkip }) {
  return (
    <li className="import-skip">
      <span className="import-skip-name truncate" title={skip.name}>
        {skip.name}
      </span>
      <span className="import-skip-reason">{REASON_LABEL[skip.reason]}</span>
      <span className="import-skip-detail muted truncate" title={skip.detail}>
        {skip.detail ?? ''}
      </span>
    </li>
  )
}

/**
 * Progress of the running import, then its outcome: how many arrived, and for
 * everything that did not, the file and the reason. Nothing an import leaves
 * out is left out silently.
 */
export function ImportBanner() {
  const importId = useImportJob((s) => s.importId)
  const progress = useImportJob((s) => s.progress)
  const cancelling = useImportJob((s) => s.cancelling)
  const result = useImportJob((s) => s.result)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [copying, setCopying] = useState(false)
  const records = useLibrary((s) => s.library.records)
  const trackLimit = useLibrary((s) => s.appInfo?.trackLimit)

  if (importId) {
    // Until the first event the picker may still be open: say nothing yet.
    if (!progress) return null
    const scanning = progress.stage === 'scanning'
    const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
    const label = scanning
      ? `Looking for music… ${progress.found} file${progress.found === 1 ? '' : 's'} found`
      : `${progress.stage === 'adding' ? 'Adding' : 'Importing'} ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
    return (
      <div className="import-banner" role="status" data-testid="library-import-progress">
        <span className="spinner" />
        <span className="import-banner-text num">{cancelling ? 'Stopping after the files in hand…' : label}</span>
        {!scanning && !cancelling && progress.currentName && (
          <span className="import-banner-name muted truncate" title={progress.currentName}>
            {progress.currentName}
          </span>
        )}
        <span
          className={`progress grow${scanning ? ' progress-indeterminate' : ''}`}
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={scanning ? undefined : percent}
        >
          <span style={scanning ? undefined : { width: `${percent}%` }} />
        </span>
        <button type="button" className="btn btn-sm" onClick={cancelImport} disabled={cancelling} data-testid="library-import-cancel">
          Cancel
        </button>
      </div>
    )
  }

  if (!result) return null
  const summary = summariseImport(result, trackLimit ?? undefined)
  const shown = result.skipped.slice(0, MAX_DETAIL_ROWS)
  // The choice again, for this one import, after the fact: what was left in place can still be copied.
  const inPlace = result.imported.filter((id) => records.find((record) => record.id === id)?.audio?.storage === 'referenced')
  const copyInstead = async (): Promise<void> => {
    setCopying(true)
    try {
      const copied = await window.selector.library.copyIntoLibrary(inPlace)
      if (copied.length === inPlace.length) toast.success(`Copied ${copied.length} file${copied.length === 1 ? '' : 's'} into your library. The originals were not touched.`)
      else toast.info(`Copied ${copied.length} of ${inPlace.length} into your library. The rest could not be read where they are.`)
    } catch (error) {
      toast.error(`Could not copy into the library: ${errorMessage(error)}`)
    } finally {
      setCopying(false)
    }
  }
  return (
    <div className={`import-result is-${summary.tone}`} role="status" data-testid="library-import-summary">
      <div className="import-banner">
        <span className={`pill pill-dot ${summary.tone === 'ok' ? 'pill-ok' : 'pill-warn'}`}>{result.cancelled ? 'Cancelled' : 'Import finished'}</span>
        <span className="import-banner-text grow">
          <strong>{summary.headline}</strong>
          {summary.placeLine && inPlace.length > 0 && <> {summary.placeLine}</>}
          {summary.placeLine && inPlace.length === 0 && result.imported.length > 0 && <> The files are in your library.</>}
          {summary.skippedLine && <> {summary.skippedLine}</>}
          {summary.limitLine && <> <span data-testid="library-import-limit">{summary.limitLine}</span></>}
        </span>
        {/* The demo edition's library was full: said once, with the one link. */}
        {summary.limitLine && <FullVersionLink />}
        {inPlace.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => void copyInstead()} disabled={copying} title="Copy these files into the library folder. The originals stay where they are." data-testid="library-import-copy">
            {copying && <span className="spinner" />} Copy into library instead
          </button>
        )}
        {result.skipped.length > 0 && (
          <button type="button" className="btn btn-sm" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)} data-testid="library-import-details">
            {detailsOpen ? 'Hide details' : 'Details'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm btn-icon"
          aria-label="Dismiss the import summary"
          title="Dismiss"
          onClick={() => {
            setDetailsOpen(false)
            dismissImportResult()
          }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {detailsOpen && (
        <ul className="import-skips" aria-label="Files that were not imported">
          {shown.map((skip, index) => (
            // Two files in different folders can share a name; the position is what identifies a line.
            <SkipRow key={`${index}:${skip.name}`} skip={skip} />
          ))}
          {result.skipped.length > shown.length && <li className="import-skip muted">…and {result.skipped.length - shown.length} more.</li>}
        </ul>
      )}
    </div>
  )
}
