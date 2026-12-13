import { describe, expect, it } from 'vitest'
import type { LogEntry } from '@shared/types'
import { LOG_KINDS, logRows, type LogKind } from './logModel'

const all = new Set<LogKind>(LOG_KINDS)
const entry = (masterBeat: number, kind: LogKind, message: string): LogEntry => ({ masterBeat, kind, message })
const edit = (beat: number, band: string, to: number): LogEntry => entry(beat, 'user', `${band} move edited: outgoing fades 1.00→2.00, incoming fades 1.00→${to.toFixed(2)} (master beats).`)

describe('logRows', () => {
  it('keeps order and filters by kind', () => {
    const log = [entry(0, 'engine', 'started'), entry(0, 'selection', 'chose'), entry(40, 'lock', 'locked'), entry(41, 'user', 'Reroll requested.')]
    expect(logRows(log, all).map((r) => r.entry.message)).toEqual(['started', 'chose', 'locked', 'Reroll requested.'])
    expect(logRows(log, new Set<LogKind>(['lock', 'user'])).map((r) => r.entry.kind)).toEqual(['lock', 'user'])
    expect(logRows(log, new Set())).toEqual([])
  })

  it('folds one drag of a band into one row with the final values', () => {
    const log = [entry(1, 'engine', 'x'), edit(2, 'High', 10), edit(2.1, 'High', 11), edit(2.2, 'High', 12), edit(3, 'Low', 5), entry(4, 'user', 'Reroll requested.'), edit(5, 'Low', 6)]
    const rows = logRows(log, all)
    expect(rows.map((r) => r.count)).toEqual([1, 3, 1, 1, 1])
    expect(rows[1].entry.message).toContain('12.00')
    expect(rows[1].key).toBe(3)
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
  })

  it('does not fold across an entry that lies between two edits, even when that entry is filtered out', () => {
    const log = [edit(1, 'Mid', 1), entry(2, 'lock', 'locked'), edit(3, 'Mid', 2)]
    expect(logRows(log, new Set<LogKind>(['user'])).map((r) => r.count)).toEqual([1, 1])
  })
})
