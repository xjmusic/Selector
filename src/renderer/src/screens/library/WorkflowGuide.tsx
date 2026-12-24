import { useLibrary, countStatuses } from '@renderer/state/library'
import { useNav } from '@renderer/state/nav'
import { useImportJob } from '@renderer/state/importJob'
import { addDemoRecords, useDemoJob } from '@renderer/audio/demoJob'
import { Icon } from '@renderer/components/Icon'

interface Props {
  onImportFiles(): void
  onImportFolder(): void
}

/**
 * The empty library. A DJ arrives with a folder of music, so the whole screen
 * is the place to put it; the demo crate is for someone without files to hand,
 * and the streaming services are one optional line at the bottom.
 */
export function WorkflowGuide({ onImportFiles, onImportFolder }: Props) {
  const go = useNav((s) => s.go)
  const library = useLibrary((s) => s.library)
  const counts = countStatuses(library.records)
  const demoRunning = useDemoJob((s) => s.running)
  const importing = useImportJob((s) => s.importId !== null)
  const trackLimit = useLibrary((s) => s.appInfo?.trackLimit)

  const steps = [
    { title: 'Import', text: 'Folders and files, analysed automatically.', done: counts.acquired + counts.prepared > 0 },
    { title: 'Prepare', text: "Tag each record's Prime Drop. About a minute a record.", done: counts.prepared > 0 },
    { title: 'Perform', text: 'Press Start. It mixes; you play on top.', done: false },
  ]

  return (
    <div className="guide">
      <div className="guide-inner">
        <h1>Import your music</h1>
        <div className="import-zone" data-tutorial="library-dropzone" data-testid="library-dropzone">
          <Icon name="import" size={32} />
          <p className="import-zone-title">Drop a folder or files here</p>
          <p className="muted">
            MP3 · WAV · AIFF · FLAC · M4A · OGG. Left where they are or copied into your library, as you choose; your originals are never changed.
            {trackLimit != null && ` The demo holds ${trackLimit} tracks.`}
          </p>
          <div className="row gap-3">
            <button type="button" className="btn btn-primary" disabled={importing} onClick={onImportFiles} data-testid="library-choose-files">
              Choose files…
            </button>
            <button type="button" className="btn" disabled={importing} onClick={onImportFolder} data-testid="library-choose-folder">
              <Icon name="folder" /> Choose a folder…
            </button>
          </div>
        </div>
        <p className="guide-rights">Your files, your responsibility: import only audio you have the right to use.</p>

        <p className="guide-demo">
          <button
            type="button"
            className="btn"
            disabled={demoRunning}
            onClick={() => void addDemoRecords()}
            data-testid="library-add-demo"
            data-tutorial="library-demo"
          >
            {demoRunning && <span className="spinner" />} Try the demo crate
          </button>
          <span className="muted">No files handy? Six synthesized records, already prepared. Hear a mix in under a minute.</span>
        </p>

        <ol className="guide-steps">
          {steps.map((step, index) => (
            <li key={step.title} className={`guide-step${step.done ? ' is-done' : ''}`}>
              <span className="guide-index num" aria-hidden="true">
                {step.done ? '✓' : index + 1}
              </span>
              <h2>
                {step.title}
                {step.done && <span className="visually-hidden"> (done)</span>}
              </h2>
              <p className="muted">{step.text}</p>
            </li>
          ))}
        </ol>

        <p className="guide-services">
          Playlists on YouTube Music? Connect YouTube to bring them in, and Beatport to find and buy each track.{' '}
          <button type="button" className="guide-link" onClick={() => go('connections')}>
            Connect services
          </button>
        </p>
      </div>
    </div>
  )
}
