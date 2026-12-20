import { useEffect, useId } from 'react'
import type { UsageState } from '@shared/usage'
import { attempt, toast } from '../state/toasts'
import { refreshPrivacy, resetLocalStats, setSharing, useUsage } from './store'

/** How often what would be sent next is read again while the section is on screen: it changes with every count. */
const REFRESH_MS = 2000

/**
 * Why the switch cannot be moved, where it cannot. These three lines are the app's own: the catalog's copy has a
 * line for everything a person can do here, and none for a switch that is not theirs to move.
 */
const OFF_REASON: Partial<Record<UsageState, string>> = {
  DISABLED: 'Usage reporting is switched off on this computer (SIGNAL_DISABLE, --no-telemetry or a signal-disable file). Nothing is counted or sent.',
  KILLED: 'Usage reporting is switched off for this version of the app. Nothing is counted or sent.',
}

/**
 * Settings › Privacy: the switch, exactly what would be sent next (as rows a person can read, and under them the
 * very bytes), what was sent last, Reset local stats and the policy. The words are the catalog's
 * (`.signal/copy/en.yaml`), through the main process.
 *
 * In a build that reports nothing (run from a checkout, or built without a stream key) there is no switch to
 * move, and the section says so in one line.
 */
export function PrivacyPanel() {
  const privacy = useUsage((s) => s.privacy)
  const switchId = useId()

  // Opening the section is told to the main process once, and what it shows is read fresh; it then follows the
  // main process's own announcements (an answer, a summary sent, a reset) and looks again every little while.
  useEffect(() => {
    void window.selector.usage.privacyOpened().catch(() => undefined)
    void refreshPrivacy()
    const timer = setInterval(() => void refreshPrivacy(), REFRESH_MS)
    return () => clearInterval(timer)
  }, [])

  const title = privacy?.copy.privacy_title ?? 'Privacy'
  return (
    <section className="panel" aria-label={title} data-testid="settings-privacy">
      <div className="panel-header">
        <span className="panel-title">{title}</span>
      </div>
      {!privacy ? (
        <div className="panel-body">
          <span className="spinner" />
        </div>
      ) : !privacy.available ? (
        <div className="panel-body col gap-2">
          <p data-testid="privacy-unavailable">This build does not report usage. Nothing is counted, nothing is asked and nothing is sent.</p>
          <PolicyLink url={privacy.policyUrl} label={privacy.copy.privacy_policy} />
        </div>
      ) : (
        <div className="panel-body col gap-4">
          <div className="row gap-4">
            <label className="switch">
              <input
                id={switchId}
                type="checkbox"
                checked={privacy.sharing}
                disabled={OFF_REASON[privacy.state] !== undefined}
                onChange={(event) => void attempt('Could not change the setting', () => setSharing(event.target.checked))}
                data-testid="privacy-share"
              />
              <span />
            </label>
            <label htmlFor={switchId}>{privacy.copy.privacy_share}</label>
          </div>
          {OFF_REASON[privacy.state] !== undefined && (
            <p className="field-hint" data-testid="privacy-off-reason">
              {OFF_REASON[privacy.state]}
            </p>
          )}

          <div className="field">
            <span className="field-label">{privacy.copy.privacy_preview}</span>
            {privacy.preview ? (
              <>
                <span className="field-hint">{privacy.copy.privacy_preview_next}</span>
                <table className="privacy-rows" data-testid="privacy-preview">
                  <tbody>
                    {privacy.preview.rows.map(([name, value]) => (
                      <tr key={name}>
                        <th scope="row">{name}</th>
                        <td className="selectable">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <code className="selectable privacy-hex" data-testid="privacy-preview-hex">
                  {privacy.preview.hex}
                </code>
                <span className="field-hint num">{privacy.preview.bytes} bytes</span>
              </>
            ) : (
              <span className="field-hint" data-testid="privacy-preview-none">
                {privacy.copy.privacy_preview_none}
              </span>
            )}
          </div>

          {privacy.lastSent.length > 0 && (
            <div className="field">
              <span className="field-label">{privacy.copy.privacy_preview_sent}</span>
              {/* Newest first; the first is the last one sent. */}
              {privacy.lastSent.map((hex, index) => (
                <code key={`${index}-${hex}`} className="selectable privacy-hex" data-testid="privacy-last-sent">
                  {hex}
                </code>
              ))}
            </div>
          )}

          <div className="row gap-4">
            <button
              type="button"
              className="btn"
              disabled={privacy.state === 'DISABLED'}
              onClick={() =>
                void attempt('Could not reset the local stats', async () => {
                  await resetLocalStats()
                  toast.success(privacy.copy.privacy_reset_done)
                })
              }
              data-testid="privacy-reset"
            >
              {privacy.copy.privacy_reset}
            </button>
            <PolicyLink url={privacy.policyUrl} label={privacy.copy.privacy_policy} />
          </div>
        </div>
      )}
    </section>
  )
}

/** Opened by the main process in the person's own browser, as every other link in the app is (`app.openExternal`: https only). */
function PolicyLink({ url, label }: { url: string | null; label: string }) {
  if (!url) return null
  return (
    <button type="button" className="guide-link" title={url} onClick={() => void attempt('Could not open the browser', () => window.selector.app.openExternal(url))} data-testid="privacy-policy">
      {label}
    </button>
  )
}
