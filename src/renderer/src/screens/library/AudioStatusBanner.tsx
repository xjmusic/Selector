import { useState } from 'react'
import type { AudioUnavailable } from '@shared/types'
import { useLibrary } from '@renderer/state/library'
import { errorMessage, toast } from '@renderer/state/toasts'

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/**
 * Records whose file was left where the DJ keeps it and cannot be read right
 * now (issue #13), and the one thing to do about each kind: wait for the
 * drive, say where the music moved to, or allow a folder on this computer.
 * Nothing is shown while every file is where it should be.
 */
export function AudioStatusBanner() {
  const audioStatus = useLibrary((s) => s.library.audioStatus)
  const setLibrary = useLibrary((s) => s.setLibrary)
  const [busy, setBusy] = useState(false)
  if (!audioStatus) return null
  const count = (status: AudioUnavailable): number => Object.values(audioStatus).filter((value) => value === status).length
  const offline = count('offline')
  const missing = count('missing')
  const untrusted = count('untrusted')
  if (offline + missing + untrusted === 0) return null

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const findMissing = (): Promise<void> =>
    run(async () => {
      const result = await window.selector.library.findMissingAudio()
      if (!result) return
      const found = result.found.length
      const still = result.stillMissing.length
      if (found > 0 && still === 0) toast.success(`Found ${plural(found, 'file', 'files')}. Grids, labels and confirmations are as you left them.`)
      else if (found > 0) toast.info(`Found ${plural(found, 'file', 'files')}. ${plural(still, 'is', 'are')} still missing: try another folder, or "Locate file…" on the record.`)
      else toast.info('None of the missing files are in that folder. Files are matched by their sound, not their name, so a renamed file is found too.')
    })
  const allowFolder = (): Promise<void> =>
    run(async () => {
      const snapshot = await window.selector.library.trustAudioFolder()
      if (snapshot) setLibrary(snapshot)
    })

  return (
    <div className="import-banner audio-status-banner" role="status" data-testid="library-audio-status">
      <span className="pill pill-dot pill-warn">Files not found</span>
      <span className="import-banner-text grow">
        {[
          offline > 0 ? `${plural(offline, 'record is', 'records are')} on a drive that is not connected` : '',
          missing > 0 ? `${plural(missing, "record's file", "records' files")} cannot be found where ${missing === 1 ? 'it was' : 'they were'}` : '',
          untrusted > 0 ? `${plural(untrusted, 'record points', 'records point')} at a folder this computer has not been allowed to read` : '',
        ]
          .filter(Boolean)
          .join('; ')}
        . They are left out of sets until then; nothing you prepared is lost.
      </span>
      {missing + offline > 0 && (
        <button type="button" className="btn btn-sm" onClick={() => void findMissing()} disabled={busy} data-testid="library-find-missing">
          {busy && <span className="spinner" />} Find missing files…
        </button>
      )}
      {untrusted > 0 && (
        <button type="button" className="btn btn-sm" onClick={() => void allowFolder()} disabled={busy} data-testid="library-allow-folder">
          Allow a folder…
        </button>
      )}
    </div>
  )
}
