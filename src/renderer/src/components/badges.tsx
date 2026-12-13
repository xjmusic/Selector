import type { ConnectionProvider, PlaylistProvider, RecordStatus } from '@shared/types'
import { PROVIDER_LABEL } from '@renderer/state/recordView'

const STATUS_LABEL: Record<RecordStatus, string> = { wanted: 'Wanted', acquired: 'Acquired', prepared: 'Prepared' }

export function StatusPill({ status }: { status: RecordStatus }) {
  return <span className={`pill pill-dot pill-${status}`}>{STATUS_LABEL[status]}</span>
}

const PROVIDER_GLYPH: Record<PlaylistProvider | ConnectionProvider, string> = {
  local: 'L',
  spotify: 'S',
  youtube: 'Y',
  beatport: 'B',
}

/**
 * A lettered chip rather than the services' logos: brand marks cannot be
 * bundled without their licences, and a letter reads fine at 18px in the dark.
 */
export function ProviderIcon({ provider }: { provider: PlaylistProvider | ConnectionProvider }) {
  return (
    <span className={`provider-icon provider-${provider}`} title={PROVIDER_LABEL[provider]} role="img" aria-label={PROVIDER_LABEL[provider]}>
      {PROVIDER_GLYPH[provider]}
    </span>
  )
}
