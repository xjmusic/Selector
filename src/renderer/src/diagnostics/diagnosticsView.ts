/**
 * What Help → Diagnostics… says, as plain text built from the audio-memory ledger and the process figures. Apart
 * from the dialog so the wording and the arithmetic are tested without React. "MB" is 10^6 bytes.
 */
import type { AudioMemorySnapshot, LedgerKind } from '../engine/memoryBudget'
import { megabytesText, secondsText } from '../engine/memoryBudget'
import type { ProcessMemorySample } from '@shared/types'

export interface DiagnosticsView {
  /** "Audio memory 112 of 405 MB · peak 231 MB this session" */
  headline: string
  /** "Standard tier: 64.0 GiB of memory installed" */
  tier: string
  /** "This window 318 MB · whole app 1,073 MB", or null before the first figures arrive. */
  processes: string | null
  /** What the audio memory is, by owner; only the owners that hold something. */
  parts: { label: string; value: string }[]
  /** The admission counters, one line each. */
  counters: string[]
}

const KIND_LABELS: Record<LedgerKind, string> = {
  deck: 'Decks (playing, or next up)',
  ready: 'Prepared, waiting for their deck',
  spare: 'Kept for a reroll back',
  preparing: 'Being prepared now',
  audition: "Prepare's audition",
  analysis: 'Analysis',
}

const GIB = 1024 ** 3

/** The figure that matters for paging: private bytes where the OS reports them (Windows), else the working set. */
const residentOf = (sample: ProcessMemorySample): number => sample.privateBytes ?? sample.workingSetBytes

export function diagnosticsView(ledger: AudioMemorySnapshot, processes: readonly ProcessMemorySample[] | null): DiagnosticsView {
  const installed = ledger.systemMemoryBytes !== null ? `${(ledger.systemMemoryBytes / GIB).toFixed(1)} GiB of memory installed` : 'installed memory unknown'
  const tierName = ledger.tier === 'low' ? 'Low-memory tier' : 'Standard tier'
  const tier = ledger.forced ? `${tierName} (forced for a test; ${installed})` : `${tierName}: ${installed}`

  let processText: string | null = null
  if (processes && processes.length > 0) {
    const own = processes.find((process) => process.appWindow)
    const total = processes.reduce((sum, process) => sum + residentOf(process), 0)
    const kind = processes.some((process) => process.privateBytes !== undefined) ? 'private bytes' : 'working set'
    processText = `${own ? `This window ${megabytesText(residentOf(own))} · ` : ''}whole app ${megabytesText(total)} (${kind})`
  }

  const parts = (Object.keys(KIND_LABELS) as LedgerKind[])
    .filter((kind) => ledger.byKind[kind] > 0)
    .map((kind) => ({ label: KIND_LABELS[kind], value: megabytesText(ledger.byKind[kind]) }))

  const { stats } = ledger
  const counters = [
    stats.waits > 0
      ? `Loads that waited: ${stats.waits} of ${stats.admissions} (longest ${secondsText(stats.longestWaitMs)})`
      : `Loads that waited: none of ${stats.admissions}`,
    `Records let go to make room: ${stats.evictions}`,
    `Times over the budget: ${stats.overBudget}`,
    // Only when it happened: a deck needed soon stopped Prepare's audition loading (it then loaded again after it).
    ...(stats.preemptions > 0 ? [`Prepare loads stopped for the set's next record: ${stats.preemptions}`] : []),
    // Chromium's decoder working memory is real but invisible from the page; say how often it was paid for.
    `Loads through the built-in decoder (its working memory is not counted above): ${stats.platformDecodes}`,
  ]
  if (ledger.slot) counters.unshift(`Loading now: ${ledger.slot.title ? `"${ledger.slot.title}"` : ledger.slot.priority}${ledger.waiting > 0 ? `, ${ledger.waiting} waiting` : ''}`)

  return {
    headline: `Audio memory ${Math.round(ledger.usedBytes / 1e6).toLocaleString('en-US')} of ${megabytesText(ledger.limitBytes)} · peak ${megabytesText(ledger.peakBytes)} this session`,
    tier,
    processes: processText,
    parts,
    counters,
  }
}
