import type { SyncProvider } from '@shared/types'
import type { LeavingWithProvider } from '@shared/disconnect'
import { ConfirmDialog } from '@renderer/components/Modal'
import { PROVIDER_LABEL } from '@renderer/state/library'
import { disconnectSummary } from './instructions'

interface Props {
  provider: SyncProvider
  leaving: LeavingWithProvider
  onConfirm(): void
  onClose(): void
}

/** Asked before Disconnect removes anything the DJ can see in the library. */
export function DisconnectDialog({ provider, leaving, onConfirm, onClose }: Props) {
  const name = PROVIDER_LABEL[provider]
  const { goes, stays } = disconnectSummary(name, leaving)
  return (
    <ConfirmDialog
      title={`Disconnect ${name}?`}
      message={
        <div className="col gap-4">
          <p>{goes}</p>
          {stays && <p>{stays}</p>}
          <p className="muted">Nothing changes on your {name} account.</p>
        </div>
      }
      confirmLabel="Disconnect"
      danger
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}
