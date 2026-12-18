/**
 * "Leave files where they are, or copy them?" (issue #13). Asked once, the
 * first time music is added, and whenever the DJ asks to choose again; the
 * answer is the `importMode` setting. The dialog itself is `ImportChoiceDialog`,
 * mounted once in App; this is how any part of the app asks and waits.
 */
import { create } from 'zustand'
import type { ImportMode } from '@shared/types'
import { useLibrary } from './library'
import { errorMessage, toast } from './toasts'

interface ImportChoiceState {
  /** Set while the dialog is open: what to call with the answer (null = dismissed). */
  pending: ((mode: ImportMode | null) => void) | null
}

export const useImportChoice = create<ImportChoiceState>(() => ({ pending: null }))

/** Opens the dialog and resolves to the choice, saved as the setting; null if it was dismissed. */
export function chooseImportMode(): Promise<ImportMode | null> {
  // A second question while one is open would leave the first unanswered.
  useImportChoice.getState().pending?.(null)
  return new Promise((resolve) => {
    useImportChoice.setState({
      pending: (mode) => {
        useImportChoice.setState({ pending: null })
        if (!mode) return resolve(null)
        void saveImportMode(mode).then(() => resolve(mode))
      },
    })
  })
}

export async function saveImportMode(mode: ImportMode): Promise<void> {
  try {
    useLibrary.getState().setSettings(await window.selector.settings.set({ importMode: mode }))
  } catch (error) {
    // The import goes ahead as chosen; only the remembering failed.
    toast.error(`Could not save the setting: ${errorMessage(error)}`)
  }
}

/**
 * What an import that is about to start should do with the files: as saved,
 * or, the first time, as the DJ now answers. Null when they dismissed the
 * question, which means "not now": nothing is imported.
 */
export async function importModeForNextImport(): Promise<ImportMode | null> {
  const { settings, appInfo } = useLibrary.getState()
  if (settings.importMode) return settings.importMode
  // The automated run has nobody to answer; it copies, as every version before the question existed did.
  if (appInfo?.smoke) return 'copy'
  return chooseImportMode()
}
