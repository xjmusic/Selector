/**
 * The "Add demo records" job, shared by every screen that offers it (Library,
 * Prepare, Perform). Its state lives outside the components: the button sits in
 * empty states, which stop being empty the moment the first demo record lands,
 * and the progress must outlive that — and a second screen must not start a
 * second job next to a running one.
 */
import { create } from 'zustand'
import type { PlaylistId } from '@shared/types'
import { errorMessage, toast } from '../state/toasts'
import { reportUsage } from '../usage/report'
import { createDemoRecords, type DemoProgress } from './demo'

interface DemoJob {
  running: boolean
  progress: DemoProgress | null
}

export const useDemoJob = create<DemoJob>(() => ({ running: false, progress: null }))

export const DEMO_STAGE_LABEL: Record<DemoProgress['stage'], string> = {
  synthesizing: 'synthesizing',
  importing: 'importing',
  analysing: 'analysing',
  done: 'done',
}

let current: Promise<PlaylistId | null> | null = null

/**
 * Starts the job, or joins the one already running. Resolves to the Demo Crate
 * playlist id, or null if it failed (the failure has been shown as a toast).
 */
export function addDemoRecords(): Promise<PlaylistId | null> {
  if (current) return current
  useDemoJob.setState({ running: true, progress: null })
  current = createDemoRecords({ onProgress: (progress) => useDemoJob.setState({ progress }) })
    .then(
      (playlistId): PlaylistId | null => {
        // The Demo Crate is in the library: told to usage reporting (a no-op unless the person said yes).
        reportUsage('demo-crate-added')
        toast.success('Six demo records are in the "Demo Crate" playlist, prepared and ready to play.')
        return playlistId
      },
      (error: unknown): PlaylistId | null => {
        toast.error(`Could not make the demo records: ${errorMessage(error)}`)
        return null
      },
    )
    .finally(() => {
      current = null
      useDemoJob.setState({ running: false, progress: null })
    })
  return current
}
