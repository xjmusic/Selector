import { useMemo } from 'react'
import type { Playlist, PlaylistId, SyncProgress } from '@shared/types'
import {
  PROVIDER_LABEL,
  countStatuses,
  groupPlaylists,
  isSyncActive,
  recordsOfPlaylist,
  relativeTime,
  useLibrary,
  type StatusCounts,
} from '@renderer/state/library'
import { Icon } from '@renderer/components/Icon'
import { Menu, type MenuAction } from '@renderer/components/Menu'
import { ProviderIcon } from '@renderer/components/badges'

interface Props {
  selectedId: PlaylistId | undefined
  onSelect(playlistId: PlaylistId | undefined): void
  onCreate(): void
  onRename(playlist: Playlist): void
  onDelete(playlist: Playlist): void
  onImport(playlist: Playlist): void
  onSync(playlist?: Playlist): void
  onPerform(playlist: Playlist): void
}

function Counts({ counts }: { counts: StatusCounts }) {
  return (
    <span className="playlist-counts num" aria-label={`${counts.wanted} wanted, ${counts.acquired} acquired, ${counts.prepared} prepared`}>
      <span className="count-wanted" title="Wanted">
        {counts.wanted}
      </span>
      <span className="count-acquired" title="Acquired">
        {counts.acquired}
      </span>
      <span className="count-prepared" title="Prepared">
        {counts.prepared}
      </span>
    </span>
  )
}

function syncLine(playlist: Playlist, progress: SyncProgress | undefined): { text: string; tone: 'busy' | 'error' | 'idle' } | null {
  if (playlist.provider === 'local') return null
  if (isSyncActive(progress)) return { text: progress?.message ?? (progress?.stage === 'merging' ? 'Merging…' : 'Fetching…'), tone: 'busy' }
  if (playlist.lastSyncError) return { text: `Sync failed: ${playlist.lastSyncError}`, tone: 'error' }
  if (!playlist.syncEnabled) return { text: 'Sync off', tone: 'idle' }
  return { text: `Synced ${relativeTime(playlist.lastSyncedAt)}`, tone: 'idle' }
}

export function PlaylistSidebar({ selectedId, onSelect, onCreate, onRename, onDelete, onImport, onSync, onPerform }: Props) {
  const library = useLibrary((s) => s.library)
  const sync = useLibrary((s) => s.sync)

  const groups = useMemo(() => groupPlaylists(library.playlists), [library.playlists])
  const countsById = useMemo(() => {
    const map = new Map<PlaylistId, StatusCounts>()
    for (const playlist of library.playlists) map.set(playlist.id, countStatuses(recordsOfPlaylist(library, playlist.id)))
    return map
  }, [library])
  const allCounts = useMemo(() => countStatuses(library.records), [library.records])

  const anySyncable = library.playlists.some((p) => p.syncEnabled)
  const anySyncing = Object.values(sync).some(isSyncActive)

  const actionsFor = (playlist: Playlist): MenuAction[] => {
    const prepared = countsById.get(playlist.id)?.prepared ?? 0
    const perform: MenuAction = { label: 'Perform this playlist', onSelect: () => onPerform(playlist), disabled: prepared === 0 }
    if (playlist.provider === 'local') {
      return [
        { label: 'Import audio files…', onSelect: () => onImport(playlist) },
        perform,
        { label: 'Rename…', onSelect: () => onRename(playlist), separated: true },
        { label: 'Delete playlist…', onSelect: () => onDelete(playlist), danger: true },
      ]
    }
    const url = playlist.url
    return [
      { label: 'Sync now', onSelect: () => onSync(playlist), disabled: isSyncActive(sync[playlist.id]) },
      perform,
      {
        label: `Open on ${PROVIDER_LABEL[playlist.provider]}`,
        onSelect: () => {
          if (url) void window.selector.app.openExternal(url).catch(() => undefined)
        },
        disabled: !url,
      },
      { label: 'Remove from library…', onSelect: () => onDelete(playlist), danger: true, separated: true },
    ]
  }

  return (
    <nav className="playlists" aria-label="Playlists">
      <div className="playlists-header">
        <h3>Playlists</h3>
        <span className="grow" />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => onSync()}
          disabled={!anySyncable || anySyncing}
          title={anySyncable ? 'Re-fetch every synced playlist' : 'No synced playlists yet. Choose some in Connections'}
        >
          {anySyncing ? <span className="spinner" /> : <Icon name="sync" size={14} />}
          Sync now
        </button>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="New local playlist" title="New local playlist" onClick={onCreate}>
          <Icon name="plus" size={14} />
        </button>
      </div>

      <div className="playlists-scroll">
        <button
          type="button"
          className={`playlist-item${selectedId === undefined ? ' is-selected' : ''}`}
          aria-current={selectedId === undefined ? 'page' : undefined}
          onClick={() => onSelect(undefined)}
        >
          <span className="playlist-name">All records</span>
          <Counts counts={allCounts} />
        </button>

        {groups.map((group) => (
          <section key={group.provider} aria-label={`${PROVIDER_LABEL[group.provider]} playlists`}>
            <div className="playlist-group">
              <ProviderIcon provider={group.provider} />
              <h3>{PROVIDER_LABEL[group.provider]}</h3>
            </div>
            {group.playlists.map((playlist) => {
              const line = syncLine(playlist, sync[playlist.id])
              const selected = playlist.id === selectedId
              return (
                <div key={playlist.id} className={`playlist-row${selected ? ' is-selected' : ''}`}>
                  <button
                    type="button"
                    className="playlist-item"
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => onSelect(playlist.id)}
                  >
                    <span className="playlist-name truncate" title={playlist.name}>
                      {playlist.name}
                    </span>
                    <Counts counts={countsById.get(playlist.id) ?? countStatuses([])} />
                    {line && (
                      <span className={`playlist-sync is-${line.tone} truncate`} title={line.text}>
                        {line.tone === 'busy' && <span className="spinner" />}
                        {line.text}
                      </span>
                    )}
                  </button>
                  <Menu label={`Actions for playlist ${playlist.name}`} actions={actionsFor(playlist)} />
                </div>
              )
            })}
          </section>
        ))}

        {library.playlists.length === 0 && (
          <p className="playlists-hint faint">
            No playlists yet. Sync some from Connections, or create a local one with the + button.
          </p>
        )}
      </div>
    </nav>
  )
}
