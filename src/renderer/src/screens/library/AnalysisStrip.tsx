import { useAnalysis, useAnalysisQueue } from '@renderer/audio/analysisService'
import { useLibrary } from '@renderer/state/library'

/**
 * The library-level line for the background analysis: after dropping a folder
 * the first question is "is it doing something?", and the answer should not
 * need a row to be on screen. Shown only while the queue has work.
 */
export function AnalysisStrip() {
  const currentId = useAnalysisQueue((s) => s.currentId)
  const done = useAnalysisQueue((s) => s.done)
  const total = useAnalysisQueue((s) => s.total)
  const job = useAnalysis((s) => (currentId ? s.jobs[currentId] : undefined))
  const title = useLibrary((s) => (currentId ? s.library.records.find((record) => record.id === currentId)?.title : undefined))
  if (!currentId || total === 0) return null

  const within = job && job.phase !== 'error' && job.phase !== 'done' ? job.progress : 0
  const percent = Math.round(Math.min(1, (done + within) / total) * 100)
  return (
    <div className="import-banner" role="status" data-tutorial="library-analysis" data-testid="library-analysis">
      <span className="spinner" />
      <span className="import-banner-text num">
        Analysing your music — {Math.min(done + 1, total)} of {total}
      </span>
      {title && (
        <span className="import-banner-name muted truncate" title={title}>
          {title}
        </span>
      )}
      <span className="progress grow" role="progressbar" aria-label="Analysis progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${percent}%` }} />
      </span>
      <span className="muted import-banner-note">Tempo and key appear as each record finishes.</span>
    </div>
  )
}
