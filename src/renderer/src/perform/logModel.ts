/** The decision log as the panel lists it (README 10: "all decisionmaking logic laid bare"). */
import type { LogEntry } from '@shared/types'

export type LogKind = LogEntry['kind']
export const LOG_KINDS: readonly LogKind[] = ['selection', 'transition', 'lock', 'user', 'engine', 'warning']

export const LOG_KIND_LABEL: Record<LogKind, string> = {
  selection: 'Selection',
  transition: 'Transition',
  lock: 'Lock',
  user: 'Human',
  engine: 'Engine',
  warning: 'Warning',
}

export interface LogRow {
  /** Stable within one log: index of the (last) entry the row stands for. */
  key: number
  entry: LogEntry
  /** Entries folded into this row (1 = just itself). */
  count: number
}

const MOVE_EDIT = /^(Low|Mid|High) move edited:/

/**
 * Dragging a handle writes one entry per snapped step. Consecutive edits of
 * the same band are one gesture to the human, so they are shown as one row
 * carrying the final values.
 */
export function logRows(log: readonly LogEntry[], kinds: ReadonlySet<LogKind>): LogRow[] {
  const rows: LogRow[] = []
  let previousBand: string | undefined
  log.forEach((entry, index) => {
    const band = entry.kind === 'user' ? entry.message.match(MOVE_EDIT)?.[1] : undefined
    const fold = band !== undefined && band === previousBand
    previousBand = band
    if (!kinds.has(entry.kind)) return
    const last = rows[rows.length - 1]
    if (fold && last && last.key === index - 1) {
      rows[rows.length - 1] = { key: index, entry, count: last.count + 1 }
      return
    }
    rows.push({ key: index, entry, count: 1 })
  })
  return rows
}
