import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { RemotePlaylist, SyncProvider } from '@shared/types'
import { PROVIDER_LABEL, isSyncActive, useLibrary } from '@renderer/state/library'
import { errorMessage, toast } from '@renderer/state/toasts'
import { Icon } from '@renderer/components/Icon'
import { ProviderIcon } from '@renderer/components/badges'

/** The connected account's playlists, each with a switch that turns syncing on or off (README 6). */
export function RemotePlaylists({ provider }: { provider: SyncProvider }) {
  const name = PROVIDER_LABEL[provider]
  const playlists = useLibrary((s) => s.library.playlists)
  const sync = useLibrary((s) => s.sync)
  const setLibrary = useLibrary((s) => s.setLibrary)

  const [remote, setRemote] = useState<RemotePlaylist[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const [filter, setFilter] = useState('')
  const filterId = useId()

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      setRemote(await window.selector.playlists.listRemote(provider))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [provider])

  useEffect(() => {
    void load()
  }, [load])

  // The library is the live truth for what is synced; the remote list is only a snapshot from when it was fetched.
  const local = useMemo(() => new Map(playlists.filter((p) => p.provider === provider && p.remoteId).map((p) => [p.remoteId, p])), [playlists, provider])

  const toggle = async (item: RemotePlaylist, enabled: boolean): Promise<void> => {
    setPending((set) => new Set(set).add(item.remoteId))
    try {
      setLibrary(await window.selector.playlists.setSync(provider, item.remoteId, enabled))
      setRemote((list) => list?.map((r) => (r.remoteId === item.remoteId ? { ...r, syncEnabled: enabled } : r)) ?? list)
    } catch (e) {
      toast.error(`Could not ${enabled ? 'start' : 'stop'} syncing "${item.name}": ${errorMessage(e)}`)
    } finally {
      setPending((set) => {
        const next = new Set(set)
        next.delete(item.remoteId)
        return next
      })
    }
  }

  const needle = filter.trim().toLowerCase()
  const shown = (remote ?? []).filter((r) => !needle || r.name.toLowerCase().includes(needle) || (r.owner ?? '').toLowerCase().includes(needle))
  const providerProgress = sync[`provider:${provider}`]
  const syncedCount = (remote ?? []).filter((r) => local.get(r.remoteId)?.syncEnabled ?? r.syncEnabled).length

  return (
    <section className="panel remote-playlists" aria-label={`${name} playlists`}>
      <div className="panel-header">
        <ProviderIcon provider={provider} />
        <span className="panel-title">{name} playlists</span>
        {remote && (
          <span className="muted num">
            {syncedCount} of {remote.length} synced
          </span>
        )}
        <span className="grow" />
        {isSyncActive(providerProgress) && (
          <span className="row gap-2 muted" role="status">
            <span className="spinner" /> {providerProgress?.message ?? 'Syncing…'}
          </span>
        )}
        {remote && remote.length > 8 && (
          <>
            <label className="visually-hidden" htmlFor={filterId}>
              Filter {name} playlists
            </label>
            <input id={filterId} className="input remote-filter" type="search" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </>
        )}
        <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? <span className="spinner" /> : <Icon name="sync" size={14} />} Refresh
        </button>
      </div>

      {error && (
        <div className="panel-body">
          <p className="error-text" role="alert">
            Could not list your {name} playlists: {error}
          </p>
        </div>
      )}
      {!error && remote === null && <div className="panel-body muted">Loading playlists…</div>}
      {!error && remote?.length === 0 && <div className="panel-body muted">This account has no playlists.</div>}

      {shown.length > 0 && (
        <ul className="remote-list">
          {shown.map((item) => {
            const playlist = local.get(item.remoteId)
            const enabled = playlist?.syncEnabled ?? item.syncEnabled
            const progress = playlist ? sync[playlist.id] : undefined
            const busy = pending.has(item.remoteId) || isSyncActive(progress)
            const inputId = `${filterId}-${item.remoteId}`
            return (
              <li key={item.remoteId} className="remote-item">
                <label className="switch">
                  <input id={inputId} type="checkbox" checked={enabled} disabled={pending.has(item.remoteId)} onChange={(e) => void toggle(item, e.target.checked)} />
                  <span />
                </label>
                <label htmlFor={inputId} className="grow remote-name">
                  <span className="truncate">{item.name}</span>
                  <span className="faint truncate">
                    {[item.owner, item.trackCount !== undefined ? `${item.trackCount} tracks` : undefined].filter(Boolean).join(' · ')}
                  </span>
                </label>
                {busy ? (
                  <span className="row gap-2 muted" role="status">
                    <span className="spinner" />
                    {progress?.message ?? (progress?.stage === 'merging' ? 'Merging…' : enabled || pending.has(item.remoteId) ? 'Syncing…' : '')}
                  </span>
                ) : progress?.stage === 'error' || playlist?.lastSyncError ? (
                  <span className="error-text truncate remote-status" title={progress?.message ?? playlist?.lastSyncError}>
                    {progress?.message ?? playlist?.lastSyncError}
                  </span>
                ) : enabled && playlist ? (
                  <span className="pill pill-accent num">{playlist.recordIds.length} records</span>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {remote && remote.length > 0 && shown.length === 0 && <div className="panel-body muted">No playlist matches "{filter}".</div>}
    </section>
  )
}
