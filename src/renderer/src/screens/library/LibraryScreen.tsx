import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { retryAnalysis } from '@renderer/audio/analysisService'
import { useImportJob } from '@renderer/state/importJob'
import { Menu } from '@renderer/components/Menu'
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
import { FullVersionLink } from '@renderer/components/FullVersionLink'
import { ConfirmDialog, PromptDialog } from '@renderer/components/Modal'
import { STATUS_LABEL } from '@renderer/components/badges'
import { PlaylistSidebar } from './PlaylistSidebar'
import { RecordsTable, type RecordActions, type RowSelection } from './RecordsTable'
import { AddToPlaylistDialog } from './AddToPlaylistDialog'
import { describeAdded, removablePlaylist, toggleSelection, visibleSelection } from './playlistMembership'
import { WorkflowGuide } from './WorkflowGuide'
import { KeptDownloads } from './KeptDownloads'
import { DemoJobBanner } from './DemoJobBanner'
import { ImportBanner } from './ImportBanner'
import { AudioStatusBanner } from './AudioStatusBanner'
import { AnalysisStrip } from './AnalysisStrip'
import { runImport } from './importFlow'
import { trackRoomOf } from './editionLimit'
import { chooseImportMode } from '@renderer/state/importChoice'
import { IMPORT_MODE_LABEL } from '@core/audioAvailability'
import './smokeChecks'

type Dialog =
  | { kind: 'create-playlist' }
  | { kind: 'rename-playlist'; playlist: Playlist }
  | { kind: 'delete-playlist'; playlist: Playlist }
  | { kind: 'delete-record'; record: SelectorRecord }
  | { kind: 'detach-audio'; record: SelectorRecord }
  | { kind: 'different-audio'; record: SelectorRecord }
  | { kind: 'add-to-playlist'; recordIds: RecordId[]; recordTitle?: string }

/** In the order the work goes. "No audio" comes last and is hidden while it counts nothing (see the render). */
const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'acquired', label: STATUS_LABEL.acquired },
  { value: 'prepared', label: STATUS_LABEL.prepared },
  { value: 'wanted', label: STATUS_LABEL.wanted },
]

export function LibraryScreen() {
  const library = useLibrary((s) => s.library)
  const sync = useLibrary((s) => s.sync)
  const setLibrary = useLibrary((s) => s.setLibrary)
  const importMode = useLibrary((s) => s.settings.importMode)
  const trackLimit = useLibrary((s) => s.appInfo?.trackLimit)
  const go = useNav((s) => s.go)
  // The demo edition only: how much of its library is used. Null in the full edition, which shows nothing.
  const trackRoom = useMemo(() => trackRoomOf(library.records, trackLimit), [library.records, trackLimit])
  const navPlaylistId = useNav((s) => s.playlistId)

  // A playlist id that no longer exists (deleted, or library moved) falls back to "All records".
  const playlist = library.playlists.find((p) => p.id === navPlaylistId)
  const selectedId = playlist?.id

  const [status, setStatus] = useState<StatusFilter>('all')
  const [text, setText] = useState('')
  const [sort, setSort] = useState<RecordSort>({ key: 'order', dir: 'asc' })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const importing = useImportJob((s) => s.importId !== null)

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

  /**
   * Shows the picker for files or for a folder. Into the given local playlist, or else wherever `runImport` decides:
   * the local playlist on screen, a playlist named after the folder, or "Imports" for loose files.
   * (Dropping onto the window is handled once for every screen, in App.)
   */
  const importMusic = useCallback((pick: 'files' | 'folder', into?: Playlist): void => {
    void runImport({ paths: null, pick, ...(into ? { playlistId: into.id } : {}) })
  }, [])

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
      retryAnalysis: (record) => void attempt('Could not analyse the file', () => retryAnalysis(record.id)),
      locate: (record) =>
        void attempt('Could not use that file', () => window.selector.library.locateAudio(record.id)).then((result) => {
          if (!result) return
          if (result.differentAudio) setDialog({ kind: 'different-audio', record })
          else toast.success(`Found the file of "${record.title}". Its grid, labels and confirmation are as you left them.`)
        }),
      copyIntoLibrary: (record) =>
        void attempt('Could not copy into the library', () => window.selector.library.copyIntoLibrary([record.id])).then((copied) => {
          if (!copied) return
          if (copied.length > 0) toast.success(`"${record.title}" is now in your library. The original was not touched.`)
          else toast.info(`"${record.title}" could not be read where it is, so nothing was copied.`)
        }),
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
                <p>Records with audio, and records that are in another playlist, are kept. Records without audio that only this playlist refers to are removed.</p>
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
            title={dialog.record.audio?.storage === 'referenced' ? 'Forget audio file?' : 'Detach audio?'}
            message={
              dialog.record.audio?.storage === 'referenced' ? (
                <p>
                  <strong>{dialog.record.title}</strong> is left without audio, and its cached analysis is removed. The file itself stays where it is:{' '}
                  <code className="selectable">{dialog.record.audio.reference?.path}</code>
                </p>
              ) : (
                <p>
                  The audio file and cached analysis of <strong>{dialog.record.title}</strong> are removed from the library, and the record is left
                  without audio.
                </p>
              )
            }
            confirmLabel={dialog.record.audio?.storage === 'referenced' ? 'Forget audio file' : 'Detach audio'}
            danger
            onClose={closeDialog}
            onConfirm={() => {
              closeDialog()
              void attempt('Could not detach the audio', () => window.selector.library.detachAudio(dialog.record.id))
            }}
          />
        )
      case 'different-audio':
        return (
          <ConfirmDialog
            title="This is different audio"
            message={
              <p>
                The file you chose does not sound like the one <strong>{dialog.record.title}</strong> was prepared with. Use it anyway? Its grid and
                labels are kept, but they were made for the other audio: you will need to check them and confirm the record again.
              </p>
            }
            confirmLabel="Use this file"
            focusCancel
            onClose={closeDialog}
            onConfirm={() => {
              closeDialog()
              void attempt('Could not use that file', () => window.selector.library.locateAudio(dialog.record.id, { acceptDifferent: true })).then((result) => {
                if (result?.found.length) toast.info(`"${dialog.record.title}" now plays that file. Check its grid and confirm it again.`)
              })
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
                {!dialog.record.audio ? '.' : dialog.record.audio.storage === 'referenced' ? ', together with all preparation work. The audio file stays where it is.' : ', together with its audio file and all preparation work.'}{' '}
                If a synced playlist still contains it, the next
                sync brings it back without audio.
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
  const shortcut = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+'
  const filtered = status !== 'all' || text.trim() !== ''
  // Unfiltered: whether Perform is possible must not depend on the search box.
  const preparedInScope = useMemo(() => countStatuses(scoped).prepared, [scoped])

  const body = () => {
    if (libraryEmpty) return <WorkflowGuide onImportFiles={() => importMusic('files')} onImportFolder={() => importMusic('folder')} />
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
          <p>Drop a folder or files here, or choose them.</p>
          <div className="row gap-3">
            <button type="button" className="btn btn-primary" disabled={importing} onClick={() => importMusic('files', playlist)}>
              <Icon name="import" /> Add files…
            </button>
            <button type="button" className="btn" disabled={importing} onClick={() => importMusic('folder', playlist)}>
              <Icon name="folder" /> Add folder…
            </button>
          </div>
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
        <p>Import your music to get started.</p>
        <div className="row gap-3">
          <button type="button" className="btn btn-primary" disabled={importing} onClick={() => importMusic('files')}>
            <Icon name="import" /> Add files…
          </button>
          <button type="button" className="btn" disabled={importing} onClick={() => importMusic('folder')}>
            <Icon name="folder" /> Add folder…
          </button>
        </div>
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
        onImport={(p, pick) => importMusic(pick, p)}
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
          {trackRoom && (
            // One line, beside the button it is about; the link only once there is no room left.
            <span className="edition-room muted num" title={trackRoom.hint} data-testid="library-track-room">
              {trackRoom.label}
            </span>
          )}
          {trackRoom?.full && <FullVersionLink className="guide-link" />}
          <Menu
            label="Add music"
            triggerClassName="btn btn-primary"
            triggerAnchor="library-import"
            trigger={
              <>
                <Icon name="import" /> Add music…
              </>
            }
            actions={[
              { label: 'Add files…', hint: `${shortcut}O`, onSelect: () => importMusic('files'), disabled: importing },
              { label: 'Add folder…', hint: `${shortcut}Shift+O`, onSelect: () => importMusic('folder'), disabled: importing },
              // Where the files end up, and the way to decide otherwise before the next import.
              {
                label: importMode ? `${IMPORT_MODE_LABEL[importMode]}: change…` : 'Leave files in place or copy them…',
                onSelect: () => void chooseImportMode(),
                separated: true,
              },
            ]}
          />
          {playlist && (
            <button
              type="button"
              // "Add music" is the one primary action of this screen; Perform has a screen of its own in the rail.
              className="btn"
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
              {STATUS_TABS.filter((tab) => tab.value !== 'wanted' || counts.wanted > 0 || status === 'wanted').map((tab) => (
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
        <ImportBanner />
        <AudioStatusBanner />
        <AnalysisStrip />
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
                title="Records with audio stay in the library. A record without audio that is in no other playlist is removed."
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

      {renderDialog()}
    </div>
  )
}
