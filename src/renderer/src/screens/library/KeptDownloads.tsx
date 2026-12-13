import { useState } from 'react'
import type { RecordId } from '@shared/types'
import { REVEAL_DOWNLOADS } from '@shared/ipc'
import { useLibrary } from '@renderer/state/library'
import { attempt, toast } from '@renderer/state/toasts'
import { isAudioFileName } from './importTarget'
import './keptDownloads.css'

const leafOf = (path: string): string => path.split(/[\\/]/).pop() || path

/**
 * README 7c, the unhappy path: a purchase was downloaded but could not be
 * attached to its record. The file is safe in `<library>/downloads`; one click
 * attaches it when it is audio (and removes the kept copy), otherwise the
 * human is pointed at that folder (a zip has to be extracted first). The
 * offer is remembered on disk, so it is still here after a restart.
 */
export function KeptDownloads() {
  const kept = useLibrary((s) => s.keptDownloads)
  const records = useLibrary((s) => s.library.records)
  const dismiss = useLibrary((s) => s.dismissKeptDownload)
  const [busy, setBusy] = useState<RecordId | null>(null)

  const rows = Object.entries(kept).flatMap(([recordId, download]) => {
    const record = records.find((r) => r.id === recordId)
    return record ? [{ record, download }] : []
  })
  if (rows.length === 0) return null

  const attach = async (recordId: RecordId, filePath: string): Promise<void> => {
    setBusy(recordId)
    try {
      const updated = await attempt('Could not attach the file', () => window.selector.library.attachAudio(recordId, filePath))
      // The main process removes the kept copy once the attach has succeeded, and the library change that
      // follows takes the banner away; nothing is left to dismiss.
      if (updated) toast.success(`Attached audio to "${updated.title}"`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="kept-downloads" role="region" aria-label="Downloads waiting to be attached">
      {rows.map(({ record, download }) => {
        const playable = isAudioFileName(download.filePath)
        return (
          <div key={record.id} className="kept-download" data-testid="kept-download">
            <div className="kept-download-text">
              <div className="kept-download-title truncate" title={download.message}>
                <span className="pill pill-warn">Not attached</span>
                The Beatport download for <strong>{record.title}</strong> {playable ? 'was kept, but not attached to the record.' : 'is not an audio file.'}
              </div>
              <div className="kept-download-path truncate" title={download.filePath}>
                {playable ? leafOf(download.filePath) : `${leafOf(download.filePath)}: extract or convert it, then attach the audio file from the record's menu.`}
              </div>
            </div>
            {playable ? (
              <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void attach(record.id, download.filePath)}>
                {busy === record.id && <span className="spinner" />} Attach this file
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void attempt('Could not open the folder', () => window.selector.library.reveal(REVEAL_DOWNLOADS))}
                data-testid="kept-download-reveal"
              >
                Open downloads folder
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => dismiss(record.id)}>
              Dismiss
            </button>
          </div>
        )
      })}
    </div>
  )
}
