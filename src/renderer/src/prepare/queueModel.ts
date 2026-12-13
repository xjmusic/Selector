/** Which records the Prepare queue lists, and under which heading. Pure, so it can be tested without a window. */
import type { RecordId, SelectorRecord } from '@shared/types'
import { matchesText, statusOf } from '../state/recordView'

export interface QueueGroups {
  /** Have audio, not yet signed off (README 7c → 7d). */
  acquired: SelectorRecord[]
  prepared: SelectorRecord[]
}

/** Records that have audio, split by whether the human still has work to do on them. Library order is kept. */
export function groupQueue(records: readonly SelectorRecord[], text: string): QueueGroups {
  const acquired: SelectorRecord[] = []
  const prepared: SelectorRecord[] = []
  for (const record of records) {
    if (!record.audio || !matchesText(record, text)) continue
    if (statusOf(record) === 'prepared') prepared.push(record)
    else acquired.push(record)
  }
  return { acquired, prepared }
}

/**
 * The record "Next unprepared" opens: the first one needing work after the
 * open record in list order, wrapping round. Null when the open record is the
 * only one left (or none is).
 */
export function nextUnprepared(records: readonly SelectorRecord[], currentId: RecordId | null): RecordId | null {
  const withAudio = records.filter((record) => record.audio)
  const from = currentId ? withAudio.findIndex((record) => record.id === currentId) : -1
  for (let step = 1; step <= withAudio.length; step++) {
    const candidate = withAudio[(from + step + withAudio.length) % withAudio.length]
    if (candidate.id !== currentId && statusOf(candidate) !== 'prepared') return candidate.id
  }
  return null
}
