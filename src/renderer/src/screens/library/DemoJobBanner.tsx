import { DEMO_STAGE_LABEL, useDemoJob } from '@renderer/audio/demoJob'
import './keptDownloads.css'

/**
 * Progress of the "Add demo records" job. The button that starts it sits in
 * the empty-library guide, which disappears as soon as the Demo Crate playlist
 * exists, so the progress is shown here instead.
 */
export function DemoJobBanner() {
  const running = useDemoJob((s) => s.running)
  const progress = useDemoJob((s) => s.progress)
  if (!running) return null
  return (
    <div className="demo-job" role="status" data-testid="library-demo-progress">
      <span className="spinner" />
      <span className="demo-job-text">
        Making the demo records
        {progress ? `: ${progress.title} (${progress.index + 1} of ${progress.total}), ${DEMO_STAGE_LABEL[progress.stage]}…` : '…'}
      </span>
      <span className="progress grow">
        <span style={{ width: `${Math.round((progress?.fraction ?? 0) * 100)}%` }} />
      </span>
    </div>
  )
}
