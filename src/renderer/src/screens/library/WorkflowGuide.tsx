import { useLibrary, countStatuses } from '@renderer/state/library'
import { useNav } from '@renderer/state/nav'
import { addDemoRecords, useDemoJob } from '@renderer/audio/demoJob'

interface Props {
  onNewPlaylist(): void
  onImport(): void
}

/**
 * The empty state of the library: the five steps from nothing to a playing
 * session, each ticked off from real library state so it doubles as a checklist.
 */
export function WorkflowGuide({ onNewPlaylist, onImport }: Props) {
  const go = useNav((s) => s.go)
  const connections = useLibrary((s) => s.connections)
  const library = useLibrary((s) => s.library)
  const counts = countStatuses(library.records)
  const demoRunning = useDemoJob((s) => s.running)

  const connected = !!connections && (connections.spotify.connected || connections.youtube.connected)
  const steps = [
    {
      title: 'Connect',
      text: 'Link Spotify and/or YouTube to see your playlists, and Beatport to buy the music.',
      done: connected,
      action: (
        <button type="button" className="btn btn-sm" onClick={() => go('connections')}>
          Open Connections
        </button>
      ),
    },
    {
      title: 'Choose playlists',
      text: 'Pick the playlists to sync. Every track becomes a wanted record. Or make a local playlist of files you already own.',
      done: library.playlists.length > 0,
      action: (
        <button type="button" className="btn btn-sm" onClick={onNewPlaylist}>
          New local playlist
        </button>
      ),
    },
    {
      title: 'Acquire',
      text: 'For each wanted record, find it on Beatport and confirm the purchase, or attach an audio file yourself.',
      done: counts.acquired + counts.prepared > 0,
      action: (
        <button type="button" className="btn btn-sm" onClick={onImport}>
          Import audio files…
        </button>
      ),
    },
    {
      title: 'Prepare',
      text: 'Fit the beat grid, set the meter, label Drops and Breaks and choose the Prime Drop. Only you can do this part.',
      done: counts.prepared > 0,
      action: null,
    },
    {
      title: 'Perform',
      text: 'Pick a playlist and a tempo. XJ Selector mixes prepared records by itself, and every decision is yours to bend.',
      done: false,
      action: null,
    },
  ]

  return (
    <div className="guide">
      <div className="guide-intro">
        <h1>Your library is empty</h1>
        <p className="muted">Five steps from nothing to a record party. You can also drop audio files anywhere on this window.</p>
        <p className="guide-demo">
          <button type="button" className="btn btn-primary" disabled={demoRunning} onClick={() => void addDemoRecords()} data-testid="library-add-demo">
            {demoRunning && <span className="spinner" />} Add demo records
          </button>
          <span className="muted">Or hear it right away: six synthesized records, fully prepared, in a "Demo Crate" playlist.</span>
        </p>
      </div>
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
            {step.action}
          </li>
        ))}
      </ol>
    </div>
  )
}
