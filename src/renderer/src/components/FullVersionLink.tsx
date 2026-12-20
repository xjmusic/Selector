import { useLibrary } from '@renderer/state/library'
import { attempt } from '@renderer/state/toasts'
import { reportUsage } from '@renderer/usage/report'

/**
 * "Get the full version", in the demo edition: the one link wherever the demo's limit is mentioned (the import
 * summary, the Library's track count, Settings → About). Renders nothing in the full edition.
 *
 * The address comes from the main process (`AppInfo.fullVersionUrl`, built in src/shared/edition.ts: the full
 * edition's page in the store this build came from, or xjmusic.com/selector) and is opened by the main process in
 * the person's own browser, through the same `app.openExternal` every other link in the app uses.
 */
export function FullVersionLink({ className = 'btn btn-sm' }: { className?: string }) {
  const url = useLibrary((s) => (s.appInfo?.trackLimit != null ? s.appInfo.fullVersionUrl : undefined))
  if (!url) return null
  return (
    <button
      type="button"
      className={className}
      title={url}
      onClick={() => {
        // Counted by opt-in usage reporting, as a click and nothing more.
        reportUsage('full-version-opened')
        void attempt('Could not open the browser', () => window.selector.app.openExternal(url))
      }}
      data-testid="full-version-link"
    >
      Get the full version
    </button>
  )
}
