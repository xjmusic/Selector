import type { SyncProvider } from '@shared/types'
import { PROVIDER_LABEL, useLibrary } from '@renderer/state/library'
import { ConnectionCard } from './ConnectionCard'
import { isUnavailable, visibleProviders } from './instructions'
import { RemotePlaylists } from './RemotePlaylists'
import './connections.css'

export function ConnectionsScreen() {
  const connections = useLibrary((s) => s.connections)
  const reload = useLibrary((s) => s.reload)
  const connectionsError = useLibrary((s) => s.connectionsError)
  // Unknown (app info not loaded) is not a reason to alarm anyone: warn only on a definite "not encrypted".
  const secretsUnencrypted = useLibrary((s) => s.appInfo?.secretsEncrypted === false)

  if (!connections) {
    return (
      <div className="screen">
        <div className="empty" role="alert">
          <h2>Connections are unavailable</h2>
          <p>The app could not read the state of your accounts.</p>
          {connectionsError && <p className="error-text">{connectionsError}</p>}
          <button type="button" className="btn" onClick={() => void reload()}>
            Try again
          </button>
        </div>
      </div>
    )
  }

  const providers = visibleProviders(connections)
  const syncProviders = providers.filter((p): p is SyncProvider => p !== 'beatport' && !isUnavailable(connections[p]))
  const connectedSync = syncProviders.filter((p) => connections[p].connected)
  const syncNames = syncProviders.map((p) => PROVIDER_LABEL[p]).join(' or ')

  return (
    <div className="screen">
      <header className="screen-header">
        <div className="grow">
          <h1>Connect services</h1>
          <p className="muted">
            {syncNames ? `Optional: sync ${syncNames} playlists and find tracks on Beatport.` : 'Optional: find and buy tracks on Beatport.'}
          </p>
        </div>
      </header>
      <div className="screen-scroll col gap-6">
        {secretsUnencrypted && (
          <div className="secrets-warning" role="alert" data-testid="secrets-warning">
            {/* Drawn here: the shared icon set has no warning sign. Same stroke style as Icon. */}
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M10 3l7.5 13.5h-15zM10 8.5v4M10 14.6v.1" />
            </svg>
            <div>
              <strong>Sign-in tokens are stored without encryption on this computer.</strong>
              <p>
                XJ Selector could not reach an operating-system keychain, so the tokens and client secrets for your accounts are kept in a plain file that
                only your user account can read. On Linux, install and unlock a keyring (GNOME Keyring or KWallet), restart XJ Selector, then disconnect
                and connect each account again so its tokens are stored encrypted.
              </p>
            </div>
          </div>
        )}
        <div className="connection-grid">
          {providers.map((provider) => (
            <ConnectionCard key={provider} state={connections[provider]} />
          ))}
        </div>

        {syncProviders.length > 0 && (
          <section className="col gap-4" aria-label="Playlists to sync">
            <div>
              <h2>Playlists to sync</h2>
              <p className="muted">Every track of a synced playlist becomes a record in your library, without audio until you buy or attach it.</p>
            </div>
            {connectedSync.length === 0 ? (
              <div className="panel">
                <div className="panel-body muted">Connect {syncNames} above to choose playlists.</div>
              </div>
            ) : (
              // Keyed by account so signing in as someone else refetches the list.
              connectedSync.map((provider) => <RemotePlaylists key={`${provider}:${connections[provider].accountName ?? ''}`} provider={provider} />)
            )}
          </section>
        )}
      </div>
    </div>
  )
}
