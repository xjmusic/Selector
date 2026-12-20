/**
 * "Accept suggestions" for a crate: the bulk counterpart of opening each
 * record in Prepare and pressing Confirm on what was suggested. A DJ who has
 * just imported forty records wants to hear the machine mix before spending
 * forty minutes in Prepare; the records signed off this way say so
 * ("not heard") until they are opened and confirmed by hand.
 *
 * The decisions are made by @core/quickPrep; this file finds the candidates,
 * brings each analysis onto the grid it will be confirmed with, and saves.
 */
import { gridKey } from '@shared/grid'
import type { RecordAnalysis, RecordId, SelectorRecord } from '@shared/types'
import { quickGridOf, quickPreparation } from '@core/quickPrep'
import { loadAnalysis, refreshForGrid } from '../audio/analysisService'
import { useLibrary } from '../state/library'
import { errorMessage } from '../state/toasts'
import { reportUsage } from '../usage/report'
import { roundBpm } from './gridMath'
import { usePrepare } from './session'

export interface QuickRefusal {
  record: SelectorRecord
  reason: string
}

export interface QuickPlan {
  /** Records whose suggestions are clear enough to accept. */
  ready: SelectorRecord[]
  /** Records left for the human, with the reason. */
  refused: QuickRefusal[]
  /** Records with audio whose analysis is not done yet. */
  waiting: SelectorRecord[]
}

/**
 * Which of `records` could be prepared from their suggestions, judged on the
 * analyses at hand. The analysis of a record nobody has gridded is of the
 * detected grid, not the rounded one it will be confirmed with; the judgement
 * here pretends it already is (the rounding moves no beat by a millisecond),
 * and `acceptQuick` re-checks against the real one before saving.
 */
export function planQuickAccept(
  records: readonly SelectorRecord[],
  getAnalysis: (recordId: RecordId) => RecordAnalysis | null | undefined,
  openRecordId: RecordId | null = null,
): QuickPlan {
  const plan: QuickPlan = { ready: [], refused: [], waiting: [] }
  for (const record of records) {
    if (!record.audio || record.prep.confirmed) continue
    if (record.id === openRecordId) {
      plan.refused.push({ record, reason: 'it is open in Prepare now, confirm it there' })
      continue
    }
    const analysis = getAnalysis(record.id)
    if (!analysis) {
      plan.waiting.push(record)
      continue
    }
    const grid = quickGridOf(record, analysis, roundBpm)
    const judged = quickPreparation(record, grid ? { ...analysis, gridKey: gridKey(grid) } : analysis, grid)
    if (judged.ok) plan.ready.push(record)
    else if (judged.reason === 'not analysed yet') plan.waiting.push(record)
    else plan.refused.push({ record, reason: judged.reason })
  }
  return plan
}

export interface QuickResult {
  accepted: SelectorRecord[]
  refused: QuickRefusal[]
}

/** Prepares `records` from their suggestions, one at a time (each may need a short re-analysis), and saves them. */
export async function acceptQuick(records: readonly SelectorRecord[], onProgress?: (done: number, total: number) => void): Promise<QuickResult> {
  const result: QuickResult = { accepted: [], refused: [] }
  const api = window.selector.library
  let done = 0
  for (const listed of records) {
    onProgress?.(done, records.length)
    // The library may have moved on while earlier records were analysed; work from what it holds now.
    const record = useLibrary.getState().library.records.find((r) => r.id === listed.id)
    try {
      if (!record || record.prep.confirmed || usePrepare.getState().recordId === listed.id) throw new Error('it changed in the meantime')
      const grid = quickGridOf(record, await loadAnalysis(record.id), roundBpm)
      if (!grid) throw new Error('no tempo was detected')
      // Per-beat energies and the low pattern are measured on the grid; bring them onto the one being confirmed.
      const analysis = await refreshForGrid(record.id, grid)
      const judged = quickPreparation(record, analysis, grid)
      if (!judged.ok) throw new Error(judged.reason)
      await api.savePrep(record.id, judged.prep)
      result.accepted.push(record)
    } catch (error) {
      result.refused.push({ record: record ?? listed, reason: errorMessage(error) })
    }
    done++
  }
  onProgress?.(done, records.length)
  // Suggestions were accepted for at least one record: one use of the feature, for usage reporting.
  if (result.accepted.length > 0) reportUsage('suggestions-accepted')
  return result
}
