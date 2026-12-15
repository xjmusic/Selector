/**
 * The renderer's one audio-memory ledger (memoryBudget.ts), shared by the app's MixEngine, Prepare's audition and
 * the analysis service, so that their heavy work queues for one slot and their audio is counted against one limit.
 *
 * Until the app info arrives the budget is the standard tier's; `configureAudioMemory` sets it from the machine's
 * memory (read by the main process, `AppInfo.systemMemoryBytes`) or from the tier a test forced.
 */
import { AudioMemoryLedger, budgetFor, type MemoryTier } from './memoryBudget'

let shared: AudioMemoryLedger | null = null

export function sharedAudioMemory(): AudioMemoryLedger {
  if (!shared) {
    shared = new AudioMemoryLedger(budgetFor(null))
    // The developer console carries every line too, also outside a session (where the session log does not exist).
    shared.onLog((line) => console.info(`[memory] ${line}`))
  }
  return shared
}

export interface AudioMemoryInfo {
  systemMemoryBytes?: number
  /** A tier forced for a test or a measurement (SELECTOR_MEMORY_TIER); null when the machine decides. */
  memoryTier?: MemoryTier | null
}

/** Sizes the shared budget for this machine. Called once the app info is known; safe to call again. */
export function configureAudioMemory(info: AudioMemoryInfo | null | undefined): void {
  const budget = budgetFor(info?.systemMemoryBytes ?? null, info?.memoryTier ?? null)
  sharedAudioMemory().setBudget(budget)
  console.info(
    `[memory] audio-memory budget: ${Math.round(budget.limitBytes / 1e6)} MB, ${budget.tier} tier${budget.forced ? ' (forced)' : ''}` +
      (budget.systemMemoryBytes !== null ? `, ${(budget.systemMemoryBytes / 1024 ** 3).toFixed(1)} GiB installed` : ''),
  )
}
