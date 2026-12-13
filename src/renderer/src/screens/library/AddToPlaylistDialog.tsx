import { useId, useState } from 'react'
import type { Playlist, RecordId } from '@shared/types'
import { useLibrary } from '@renderer/state/library'
import { Modal } from '@renderer/components/Modal'
import { addTargets } from './playlistMembership'
import './playlistActions.css'

interface Props {
  /** The records to add; what the dialog's title counts. */
  recordIds: RecordId[]
  /** Title of the record when there is only one. */
  recordTitle?: string
  onClose(): void
  /** Add to an existing local playlist. */
  onPick(playlist: Playlist): void
  /** Create a local playlist of this name and add to it. */
  onCreate(name: string): void
}

/**
 * "Add to playlist": the local playlists as one-click targets, and a field to
 * make a new one. Synced playlists are not listed; they mirror their service.
 */
export function AddToPlaylistDialog({ recordIds, recordTitle, onClose, onPick, onCreate }: Props) {
  const playlists = useLibrary((s) => s.library.playlists)
  const targets = addTargets(playlists, recordIds)
  const [name, setName] = useState('')
  const inputId = useId()
  const trimmed = name.trim()
  const what = recordIds.length === 1 ? (recordTitle ? `"${recordTitle}"` : '1 record') : `${recordIds.length} records`

  return (
    <Modal
      title={`Add ${what} to a playlist`}
      onClose={onClose}
      onSubmit={() => {
        if (trimmed) onCreate(trimmed)
      }}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      }
    >
      <div className="add-to-playlist" data-testid="add-to-playlist">
        {targets.length > 0 ? (
          <ul className="add-to-playlist-list">
            {targets.map(({ playlist, missing }, index) => (
              <li key={playlist.id}>
                <button
                  type="button"
                  className="add-to-playlist-target"
                  disabled={missing === 0}
                  data-autofocus={index === 0 ? '' : undefined}
                  data-testid="add-to-playlist-target"
                  data-playlist-id={playlist.id}
                  onClick={() => onPick(playlist)}
                >
                  <span className="truncate">{playlist.name}</span>
                  <span className="muted num">
                    {missing === 0
                      ? recordIds.length === 1
                        ? 'already in it'
                        : 'all already in it'
                      : `${playlist.recordIds.length} record${playlist.recordIds.length === 1 ? '' : 's'}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">There is no local playlist yet. Name one to create it.</p>
        )}
        <div className="field">
          <label className="field-label" htmlFor={inputId}>
            New local playlist
          </label>
          <div className="add-to-playlist-new">
            <input
              id={inputId}
              className="input"
              value={name}
              placeholder="e.g. Friday warm-up"
              maxLength={120}
              data-autofocus={targets.length === 0 ? '' : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={!trimmed}>
              Create and add
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
