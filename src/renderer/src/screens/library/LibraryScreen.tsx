import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Playlist, PlaylistId, RecordId, SelectorRecord } from '@shared/types'
import {
  PROVIDER_LABEL,
  countStatuses,
  filterRecords,
  isSyncActive,
  nextSort,
  recordsOfPlaylist,
  sortRecords,
  useLibrary,
  type RecordSort,
  type StatusFilter,
} from '@renderer/state/library'
import { useNav } from '@renderer/state/nav'
import { attempt, toast } from '@renderer/state/toasts'
import { Icon } from '@renderer/components/Icon'
import { ConfirmDialog, PromptDialog } from '@renderer/components/Modal'
import { PlaylistSidebar } from './PlaylistSidebar'
import { RecordsTable, type RecordActions, type RowSelection } from './RecordsTable'
import { AddToPlaylistDialog } from './AddToPlaylistDialog'
import { describeAdded, removablePlaylist, toggleSelection, visibleSelection } from './playlistMembership'
import { WorkflowGuide } from './WorkflowGuide'
import { KeptDownloads } from './KeptDownloads'
import { DemoJobBanner } from './DemoJobBanner'
import './smokeChecks'
import { droppedFiles, outcomeOfDrop, planDrop, resolveImportTarget } from './importTarget'

type Dialog =
  | { kind: 'create-playlist' }
  | { kind: 'rename-playlist'; playlist: Playlist }
  | { kind: 'delete-playlist'; playlist: Playlist }
  | { kind: 'delete-record'; record: SelectorRecord }
  | { kind: 'detach-audio'; record: SelectorRecord }
  | { kind: 'add-to-playlist'; recordIds: RecordId[]; recordTitle?: string }

const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'wanted', label: 'Wanted' },
  { value: 'acquired', label: 'Acquired' },
  { value: 'prepared', label: 'Prepared' },
]

const hasFiles = (event: DragEvent): boolean => !!event.dataTransfer && [...event.dataTransfer.types].includes('Files')

export function LibraryScreen() {
  const library = useLibrary((s) => s.library)
  const sync = useLibrary((s) => s.sync)
  const setLibrary = useLibrary((s) => s.setLibrary)
  const go = useNav((s) => s.go)
  const navPlaylistId = useNav((s) => s.playlistId)

  // A playlist id that no longer exists (deleted, or library moved) falls back to "All records".
  const playlist = library.playlists.find((p) => p.id === navPlaylistId)
  const selectedId = playlist?.id

  const [status, setStatus] = useState<StatusFilter>('all')
  const [text, setText] = useState('')
  const [sort, setSort] = useState<RecordSort>({ key: 'order', dir: 'asc' })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [dragging, setDragging] = useState(false)

  const select = useCallback((playlistId: PlaylistId | undefined) => go('library', { playlistId }), [go])

  const scoped = useMemo(() => (selectedId ? recordsOfPlaylist(library, selectedId) : library.records), [library, selectedId])
  const counts = useMemo(() => countStatuses(filterRecords(scoped, { status: 'all', text })), [scoped, text])
  const visible = useMemo(() => sortRecords(filterRecords(scoped, { status, text }), sort), [scoped, status, text, sort])

  // ---- Selection ----------------------------------------------------------

  const [selection, setSelection] = useState<ReadonlySet<RecordId>>(() => new Set())
  // The row a shift-click extends from. A ref: it changes nothing on screen.
  const selectionAnchor = useRef<RecordId | null>(null)
  const visibleIds = useMemo(() => visible.map((record) => record.id), [visible])
  // Only rows that can be seen are ever acted on: a filter must not leave hidden records in "3 selected".
  const selectedIds = useMemo(() => visibleSelection(selection, visibleIds), [selection, visibleIds])
  const clearSelection = useCallback((): void => {
    selectionAnchor.current = null
    setSelection(new Set())
  }, [])
  // A selection belongs to the list it was made in.
  useEffect(clearSelection, [selectedId, clearSelection])

  const rowSelection = useMemo<RowSelection>(
    () => ({
      selected: selection,
      onToggle: (recordId, range) => {
        // Read now: the updater below runs later, when the anchor has already moved on to this row.
        const anchor = selectionAnchor.current
        selectionAnchor.current = recordId
        setSelection((current) => toggleSelection(current, visibleIds, recordId, anchor, range))
      },
      onToggleAll: () => {
        selectionAnchor.current = null
        setSelection((current) => (visibleIds.every((id) => current.has(id)) ? new Set() : new Set(visibleIds)))
      },
    }),
    [selection, visibleIds],
  )

  const removable = removablePlaylist(playlist)

  const addToPlaylist = useCallback(
    async (target: Playlist, recordIds: RecordId[]): Promise<void> => {
      const before = new Set(target.recordIds)
      const updated = await attempt('Could not add to the playlist', () => window.selector.library.addToPlaylist(target.id, recordIds))
      if (!updated) return
      toast.success(describeAdded(updated.name, recordIds.length, updated.recordIds.filter((id) => !before.has(id)).length))
      clearSelection()
    },
    [clearSelection],
  )

  const removeFromPlaylist = useCallback(
    async (target: Playlist, recordIds: RecordId[]): Promise<void> => {
      const updated = await attempt('Could not remove from the playlist', () => window.selector.library.removeFromPlaylist(target.id, recordIds))
      if (!updated) return
      toast.success(`Removed ${recordIds.length} record${recordIds.length === 1 ? '' : 's'} from "${updated.name}"`)
      clearSelection()
    },
    [clearSelection],
  )

  // ---- Import ------------------------------------------------------------

  /** Imports into the given local playlist, or into the one `resolveImportTarget` picks. Omit paths to show the picker. */
  const importAudio = useCallback(
    async (into?: Playlist, filePaths?: string[]): Promise<void> => {
      const current = useLibrary.getState().library.playlists
      const target = into ? ({ kind: 'existing', playlistId: into.id } as const) : resolveImportTarget(current, useNav.getState().playlistId)
      let playlistId: PlaylistId
      if (target.kind === 'existing') playlistId = target.playlistId
      else {
        const created = await attempt('Could not create a playlist for the import', () => window.selector.library.createLocalPlaylist(target.name))
        if (!created) return
        playlistId = created.id
      }
      const records = await attempt('Import failed', () => window.selector.library.importFiles(playlistId, filePaths))
      if (!records || records.length === 0) return
      toast.success(`Imported ${records.length} record${records.length === 1 ? '' : 's'}`)
      go('library', { playlistId })
    },
    [go],
  )

  // Files can be dropped anywhere on the window while the library is showing.
  const dragDepth = useRef(0)
  useEffect(() => {
    const onEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      dragDepth.current++
      setDragging(true)
    }
    const onLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    }
    const onOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      // Without this the drop event never fires (and the window would navigate to the file).
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const outcome = outcomeOfDrop(planDrop(droppedFiles(event.dataTransfer, window.selector.app.getPathForFile)))
      if (outcome.action === 'reject') {
        toast.error(outcome.error)
        return
      }
      if (outcome.notice) toast.info(outcome.notice)
      void importAudio(undefined, outcome.action === 'import' ? outcome.paths : undefined)
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [importAudio])

  // ---- Playlist + record actions ------------------------------------------

  const syncNow = useCallback(
    async (target?: Playlist): Promise<void> => {
      const snapshot = await attempt('Sync failed', () => window.selector.playlists.syncNow(target?.id))
      if (snapshot) setLibrary(snapshot)
    },
    [setLibrary],
  )

  const recordActions = useMemo<RecordActions>(
    () => ({
      findOnBeatport: (record) => void attempt('Beatport', () => window.selector.acquire.findOnBeatport(record.id)),
      cancelAcquire: (record) => void attempt('Could not cancel', () => window.selector.acquire.cancel(record.id)),
      attach: (record) =>
        void attempt('Could not attach the file', () => window.selector.library.attachAudio(record.id)).then((updated) => {
          if (updated) toast.success(`Attached audio to "${updated.title}"`)
        }),
      prepare: (record) => go('prepare', { recordId: record.id }),
      reveal: (record) => void attempt('Could not open the folder', () => window.selector.library.reveal(record.id)),
      detach: (record) => setDialog({ kind: 'detach-audio', record }),
      remove: (record) => setDialog({ kind: 'delete-record', record }),
      addToPlaylist: (record) => setDialog({ kind: 'add-to-playlist', recordIds: [record.id], recordTitle: record.title }),
      removeFromPlaylist: (record, from) => void removeFromPlaylist(from, [record.id]),
    }),
    [go, removeFromPlaylist],
  )

  const closeDialog = (): void => setDialog(null)

  const renderDialog = () => {
    if (!dialog) return null
    switch (dialog.kind) {
      case 'create-playlist':
        return (
          <PromptDialog
            title="New local playlist"
            label="Name"
            placeholder="e.g. Friday warm-up"
            confirmLabel="Create"
            onClose={closeDialog}
            onConfirm={(name) => {
              closeDialog()
              void attempt('Could not create the playlist', () => window.selector.library.createLocalPlaylist(name)).then((created) => {
                if (created) select(created.id)
              })
            }}
          />
        )
      case 'rename-playlist':
        return (
          <PromptDialog
            title="Rename playlist"
            label="Name"
            initialValue={dialog.playlist.name}
            confirmLabel="Rename"
            onClose={closeDialog}
            onConfirm={(name) => {
              closeDialog()
              void attempt('Could not rename the playlist', () => window.selector.library.renamePlaylist(dialog.playlist.id, name))
            }}
          />
        )
      case 'delete-playlist':
        return (
          <ConfirmDialog
            title={dialog.playlist.provider === 'local' ? 'Delete playlist?' : 'Remove playlist from library?'}
            message={
              <>
                <p>
                  <strong>{dialog.playlist.name}</strong> will be removed from XJ Selector.
                  {dialog.playlist.provider !== 'local' && ` Nothing changes on ${PROVIDER_LABEL[dialog.playlist.provider]}.`}
                </p>
                <p>Records with audio, and records that are in another playlist, are kept. Wanted records only this playlist refers to are removed.</p>
              </>
            }
            confirmLabel={dialog.playlist.provider === 'local' ? 'Delete playlist' : 'Remove playlist'}
            danger
            onClose={closeDialog}
            onConfirm={() => {
              closeDialog()
              void attempt('Could not delete the playlist', () => window.selector.library.deletePlaylist(dialog.playlist.id))
            }}
          />
        )
      case 'detach-audio':
        return (
          <ConfirmDialog
            title="Detach audio?"
            message={
              <p>
                The audio file and cached analysis of <strong>{dialog.record.title}</strong> are removed from the library, and the record goes back to
                Wanted.
              </p>
            }
            confirmLabel="Detach audio"
            danger
            onClose={closeDialog}
            onConfirm={() => {
              closeDialog()
              void attempt('Could not detach the audio', () => window.selector.library.detachAudio(dialog.record.id))
            }}
          />
        )
      case 'add-to-playlist':
        return (
          <AddToPlaylistDialog
            recordIds={dialog.recordIds}
            recordTitle={dialog.recordTitle}
            onClose={closeDialog}
            onPick={(target) => {
              closeDialog()
              void addToPlaylist(target, dialog.recordIds)
            }}
            onCreate={(name) => {
              closeDialog()
              void attempt('Could not create the playlist', () => window.selector.library.createLocalPlaylist(name)).then((created) => {
                if (created) void addToPlaylist(created, dialog.recordIds)
              })
            }}
          />
        )
      case 'delete-record':
        return (
          <ConfirmDialog
            title="Delete record?"
            message={
              <p>
                <strong>{dialog.record.title}</strong>
                {dialog.record.artists.length > 0 && ` by ${dialog.record.artists.join(', ')}`} is removed from the library
                {dialog.record.audio ? ', together with its audio file and all preparation work.' : '.'} If a synced playlist still contains it, the next
                sync brings it back as Wanted.
              </p>
            }
            confirmLabel="Delete record"
            danger
            onClose={closeDialog}
            onConfirm={() => {
              closeDialog()
              void attempt('Could not delete the record', () => window.selector.library.deleteRecord(dialog.record.id))
            }}
          />
        )
    }
  }

  // ---- Render --------------------------------------------------------------

  const libraryEmpty = library.records.length === 0 && library.playlists.length === 0
  const filtered = status !== 'all' || text.trim() !== ''
  // Unfiltered: whether Perform is possible must not depend on the search box.
  const preparedInScope = useMemo(() => countStatuses(scoped).prepared, [scoped])

  const body = () => {
    if (libraryEmpty) return <WorkflowGuide onNewPlaylist={() => setDialog({ kind: 'create-playlist' })} onImport={() => void importAudio()} />
    if (visible.length > 0) {
      return (
        <RecordsTable
          records={visible}
          sort={sort}
          onSort={(key) => setSort((s) => nextSort(s, key))}
          actions={recordActions}
          selection={rowSelection}
          removableFrom={removable}
        />
      )
    }
    if (scoped.length > 0) {
      return (
        <div className="empty">
          <h2>No records match</h2>
          <p>Nothing here fits the current status filter and search.</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setStatus('all')
              setText('')
            }}
          >
            Clear filters
          </button>
        </div>
      )
    }
    if (playlist?.provider === 'local') {
      return (
        <div className="empty">
          <h2>This playlist is empty</h2>
          <p>Import audio files you own, or drop them anywhere on this window.</p>
          <button type="button" className="btn btn-primary" onClick={() => void importAudio(playlist)}>
            <Icon name="import" /> Import audio files…
          </button>
        </div>
      )
    }
    if (playlist) {
      return (
        <div className="empty">
          <h2>No tracks yet</h2>
          <p>
            {playlist.lastSyncError
              ? `The last sync failed: ${playlist.lastSyncError}`
              : `Nothing has been fetched from ${PROVIDER_LABEL[playlist.provider]} for this playlist yet.`}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void syncNow(playlist)} disabled={isSyncActive(sync[playlist.id])}>
            <Icon name="sync" /> Sync now
          </button>
        </div>
      )
    }
    return (
      <div className="empty">
        <h2>No records yet</h2>
        <p>Your playlists are empty. Sync them, or import audio files into a local playlist.</p>
        <button type="button" className="btn btn-primary" onClick={() => void importAudio()}>
          <Icon name="import" /> Import audio files…
        </button>
      </div>
    )
  }

  return (
    <div className="library">
      <PlaylistSidebar
        selectedId={selectedId}
        onSelect={select}
        onCreate={() => setDialog({ kind: 'create-playlist' })}
        onRename={(p) => setDialog({ kind: 'rename-playlist', playlist: p })}
        onDelete={(p) => setDialog({ kind: 'delete-playlist', playlist: p })}
        onImport={(p) => void importAudio(p)}
        onSync={(p) => void syncNow(p)}
        onPerform={(p) => go('perform', { playlistId: p.id })}
      />

      <section className="library-main" aria-label="Records">
        <header className="screen-header">
          <div className="grow">
            <h1 className="truncate">{playlist ? playlist.name : 'All records'}</h1>
            <p className="muted num">
              {scoped.length} record{scoped.length === 1 ? '' : 's'}
              {playlist && ` · ${PROVIDER_LABEL[playlist.provider]}`}
              {playlist?.owner && ` · ${playlist.owner}`}
            </p>
          </div>
          {playlist && playlist.provider !== 'local' && (
            <button type="button" className="btn" onClick={() => void syncNow(playlist)} disabled={isSyncActive(sync[playlist.id])}>
              {isSyncActive(sync[playlist.id]) ? <span className="spinner" /> : <Icon name="sync" />} Sync now
            </button>
          )}
          <button type="button" className="btn" onClick={() => void importAudio()} title="Import audio files into a local playlist">
            <Icon name="import" /> Import audio…
          </button>
          {playlist && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => go('perform', { playlistId: playlist.id })}
              disabled={preparedInScope === 0}
              title={preparedInScope === 0 ? 'Prepare at least one record first' : 'Play this playlist'}
            >
              <Icon name="perform" /> Perform
            </button>
          )}
        </header>

        {!libraryEmpty && (
          <div className="library-filters">
            <div className="tabs" role="group" aria-label="Filter by status">
              {STATUS_TABS.map((tab) => (
                <button key={tab.value} type="button" className="tab" aria-pressed={status === tab.value} onClick={() => setStatus(tab.value)}>
                  {tab.label}
                  <span className="num">{tab.value === 'all' ? counts.total : counts[tab.value]}</span>
                </button>
              ))}
            </div>
            <div className="search">
              <Icon name="search" size={14} />
              <input
                className="input"
                type="search"
                aria-label="Search title, artist or album"
                placeholder="Search title, artist, album"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <span className="grow" />
            {filtered && (
              <span className="muted num">
                {visible.length} of {scoped.length}
              </span>
            )}
          </div>
        )}

        <DemoJobBanner />
        <KeptDownloads />

        {selectedIds.length > 0 && (
          <div className="selection-bar" role="region" aria-label="Selected records" data-testid="library-selection-bar">
            <span className="num">{selectedIds.length} selected</span>
            <span className="grow" />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDialog({ kind: 'add-to-playlist', recordIds: selectedIds })}
              data-testid="library-add-to-playlist"
            >
              Add to playlist ▸
            </button>
            {removable && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void removeFromPlaylist(removable, selectedIds)}
                title="Records with audio stay in the library. A wanted record that is in no other playlist is removed."
                data-testid="library-remove-from-playlist"
              >
                Remove from this playlist
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={clearSelection}>
              Clear
            </button>
          </div>
        )}

        <div className="library-body">{body()}</div>
      </section>

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <Icon name="import" size={28} />
            <h2>Drop audio files to import</h2>
            <p className="muted">They are copied into your library as new records in a local playlist.</p>
          </div>
        </div>
      )}

      {renderDialog()}
    </div>
  )
}
