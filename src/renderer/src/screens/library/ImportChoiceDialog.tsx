import { useState } from 'react'
import { IMPORT_MODES, type ImportMode } from '@shared/types'
import { IMPORT_MODE_HINT, IMPORT_MODE_LABEL } from '@core/audioAvailability'
import { Modal } from '@renderer/components/Modal'
import { useLibrary } from '@renderer/state/library'
import { useImportChoice } from '@renderer/state/importChoice'

/**
 * The one question adding music asks: where the files should live. Shown the
 * first time, and again from Add music → "Change…" or Settings. Leaving files
 * in place is offered first: it is what a DJ coming from Serato expects, and
 * it costs no disk space.
 */
export function ImportChoiceDialog() {
  const pending = useImportChoice((s) => s.pending)
  // Mounted only while it is open, so it opens on what is saved now, not on what was picked last time.
  return pending ? <ChoiceDialog pending={pending} /> : null
}

function ChoiceDialog({ pending }: { pending: (mode: ImportMode | null) => void }) {
  const saved = useLibrary((s) => s.settings.importMode)
  const libraryDir = useLibrary((s) => s.library.libraryDir)
  const [mode, setMode] = useState<ImportMode>(saved ?? 'reference')
  return (
    <Modal
      title="Where should your music live?"
      onClose={() => pending(null)}
      onSubmit={() => pending(mode)}
      dismissOnScrim={false}
      testId="import-choice"
      footer={
        <>
          <button type="button" className="btn" onClick={() => pending(null)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" data-autofocus data-testid="import-choice-confirm">
            Continue
          </button>
        </>
      }
    >
      <div className="col gap-4" role="radiogroup" aria-label="When adding music">
        {IMPORT_MODES.map((option) => (
          <label key={option} className={`choice${mode === option ? ' is-selected' : ''}`} data-testid={`import-choice-${option}`}>
            <input type="radio" name="import-mode" value={option} checked={mode === option} onChange={() => setMode(option)} />
            <span className="col gap-1">
              <strong>
                {IMPORT_MODE_LABEL[option]}
                {option === 'reference' && <span className="muted"> · recommended</span>}
              </strong>
              <span className="muted">{IMPORT_MODE_HINT[option]}</span>
              {option === 'copy' && libraryDir && <code className="muted truncate">{libraryDir}</code>}
            </span>
          </label>
        ))}
        <p className="muted">Either way your own files are never changed, moved or deleted. This is remembered; change it any time in Settings → Library.</p>
      </div>
    </Modal>
  )
}
