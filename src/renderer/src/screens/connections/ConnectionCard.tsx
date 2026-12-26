import { useEffect, useId, useState } from 'react'
import { forgetsOnDisconnect, leavingWith, type LeavingWithProvider } from '@shared/disconnect'
import type { ConnectionProvider, ConnectionState, SyncProvider } from '@shared/types'
import { PROVIDER_LABEL, useLibrary } from '@renderer/state/library'
import { attempt, toast } from '@renderer/state/toasts'
import { Icon } from '@renderer/components/Icon'
import { ProviderIcon } from '@renderer/components/badges'
import { DisconnectDialog } from './DisconnectDialog'
import { errorHint, guideFor, isUnavailable, renderStep } from './instructions'

const isSyncProvider = (provider: ConnectionProvider): provider is SyncProvider => provider !== 'beatport'

function StatePill({ state }: { state: ConnectionState }) {
  if (state.connected) return <span className="pill pill-dot pill-ok">Connected</span>
  if (state.error) return <span className="pill pill-dot pill-danger">Error</span>
  if (isUnavailable(state)) return <span className="pill pill-dot">Not available</span>
  if (!state.configured) return <span className="pill pill-dot">Needs setup</span>
  return <span className="pill pill-dot pill-warn">Not connected</span>
}

export function ConnectionCard({ state }: { state: ConnectionState }) {
  const provider = state.provider
  const guide = guideFor(state)
  const name = PROVIDER_LABEL[provider]
  // XJ Music's own client (state.builtIn) leaves nothing to set up: no client id, secret or redirect URI.
  const unavailable = isUnavailable(state)
  const needsClient = isSyncProvider(provider) && !state.builtIn && !unavailable
  const needsSecret = needsClient && provider === 'youtube'
  const setConnections = useLibrary((s) => s.setConnections)

  const [clientId, setClientId] = useState(state.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null)
  const [leaving, setLeaving] = useState<LeavingWithProvider | null>(null)
  const idInput = useId()
  const secretInput = useId()

  // Follow the main process when the stored client changes underneath us (e.g. after configure).
  useEffect(() => setClientId(state.clientId ?? ''), [state.clientId])

  const trimmedId = clientId.trim()
  const dirty = trimmedId !== (state.clientId ?? '') || clientSecret !== ''
  // The secret is never sent back to the renderer, so a changed client id needs it typed again.
  const credentialsReady = !needsClient || (dirty ? trimmedId !== '' && (!needsSecret || clientSecret.trim() !== '') : state.configured)

  const connect = async (): Promise<void> => {
    setBusy('connect')
    try {
      if (isSyncProvider(provider) && needsClient && (dirty || !state.configured)) {
        const configured = await attempt(`Could not save the ${name} client`, () =>
          window.selector.connections.configure(provider, {
            clientId: trimmedId,
            ...(needsSecret ? { clientSecret: clientSecret.trim() } : {}),
          }),
        )
        if (!configured) return
        setConnections(configured)
        setClientSecret('')
      }
      const connections = await attempt(`Could not connect ${name}`, () => window.selector.connections.connect(provider))
      if (!connections) return
      setConnections(connections)
      if (connections[provider].connected) toast.success(`${name} connected`)
    } finally {
      setBusy(null)
    }
  }

  /** Asks first when the library would lose something; otherwise disconnects at once. */
  const askToDisconnect = (): void => {
    const { library, keptDownloads } = useLibrary.getState()
    if (isSyncProvider(provider) && forgetsOnDisconnect(provider)) {
      const going = leavingWith(provider, library, new Set(Object.keys(keptDownloads)))
      if (going.playlists.length + going.removed.length + going.kept.length > 0) return setLeaving(going)
    }
    void disconnect()
  }

  const disconnect = async (): Promise<void> => {
    setLeaving(null)
    setBusy('disconnect')
    try {
      const connections = await attempt(`Could not disconnect ${name}`, () => window.selector.connections.disconnect(provider))
      if (connections) setConnections(connections)
    } finally {
      setBusy(null)
    }
  }

  const copyRedirect = async (): Promise<void> => {
    if (!state.redirectUri) return
    try {
      await navigator.clipboard.writeText(state.redirectUri)
      toast.success('Redirect URI copied')
    } catch {
      toast.error('Could not copy. Select the address and copy it manually.')
    }
  }

  const consoleUrl = guide.consoleUrl
  const hint = errorHint(provider, state.error, state.builtIn === true)

  return (
    <section className="panel connection-card" aria-label={name}>
      <div className="panel-header">
        <ProviderIcon provider={provider} />
        <span className="panel-title">{name}</span>
        <span className="grow" />
        <StatePill state={state} />
      </div>
      <div className="panel-body col gap-4">
        <p className="muted">{guide.purpose}</p>

        {unavailable && <p>This copy of XJ Selector was built without {name} sign-in, so it cannot connect.</p>}

        {guide.trust && !unavailable && (
          <ul className="connection-trust" aria-label={`How your ${name} sign-in is handled`}>
            {guide.trust.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}

        {state.connected && (
          <p>
            Signed in{state.accountName ? ' as ' : ''}
            {state.accountName && <strong className="selectable">{state.accountName}</strong>}
          </p>
        )}
        {state.error && (
          <p className="error-text" role="alert">
            {state.error}
          </p>
        )}
        {hint && <p className="muted selectable">{hint}</p>}

        {needsClient && (
          <>
            <div className="field">
              <span className="field-label">Redirect URI to register</span>
              <div className="row">
                <code className="redirect-uri selectable grow truncate">{state.redirectUri ?? 'Not available'}</code>
                <button type="button" className="btn btn-sm" onClick={() => void copyRedirect()} disabled={!state.redirectUri}>
                  <Icon name="copy" size={14} /> Copy
                </button>
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor={idInput}>
                Client ID
              </label>
              <input
                id={idInput}
                className="input num"
                style={{ textAlign: 'left' }}
                value={clientId}
                spellCheck={false}
                autoComplete="off"
                disabled={state.connected || busy !== null}
                placeholder={`Client ID of your ${name} developer app`}
                onChange={(event) => setClientId(event.target.value)}
              />
            </div>
            {needsSecret && (
              <div className="field">
                <label className="field-label" htmlFor={secretInput}>
                  Client secret
                </label>
                <input
                  id={secretInput}
                  className="input"
                  type="password"
                  value={clientSecret}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={state.connected || busy !== null}
                  placeholder={state.configured && !dirty ? 'Saved. Type to replace it' : 'Client secret of the same OAuth client'}
                  onChange={(event) => setClientSecret(event.target.value)}
                />
                <span className="field-hint">Stored on this computer only and never shown again.</span>
              </div>
            )}
          </>
        )}

        <div className="row">
          {state.connected ? (
            <button type="button" className="btn" onClick={askToDisconnect} disabled={busy !== null}>
              {busy === 'disconnect' && <span className="spinner" />} Disconnect
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void connect()} disabled={busy !== null || unavailable || !credentialsReady}>
              {busy === 'connect' && <span className="spinner" />} {busy === 'connect' ? 'Waiting for sign-in…' : 'Connect'}
            </button>
          )}
          {consoleUrl && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void attempt('Could not open the browser', () => window.selector.app.openExternal(consoleUrl))}
            >
              <Icon name="external" size={14} /> {guide.consoleLabel}
            </button>
          )}
        </div>

        {!unavailable && (
          <details className="instructions" open={!state.connected && !state.configured}>
            <summary>{needsClient ? `How to create the ${name} developer app` : 'How it works'}</summary>
            <ol>
              {guide.steps.map((step) => (
                <li key={step} className="selectable">
                  {renderStep(step, state.redirectUri)}
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
      {leaving && isSyncProvider(provider) && (
        <DisconnectDialog provider={provider} leaving={leaving} onConfirm={() => void disconnect()} onClose={() => setLeaving(null)} />
      )}
    </section>
  )
}
