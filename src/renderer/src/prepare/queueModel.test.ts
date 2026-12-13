import { describe, expect, it } from 'vitest'
import { analysisKeyFor } from '@shared/grid'
import type { Preparation, SelectorRecord } from '@shared/types'
import { groupQueue, nextUnprepared } from './queueModel'

const grid = { bpm: 120, firstBeatSec: 0 }
const prepared: Preparation = {
  grid,
  meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
  markers: [
    { id: 'b1', beat: 16, kind: 'break' },
    { id: 'd1', beat: 48, kind: 'drop' },
    { id: 'b2', beat: 112, kind: 'break' },
  ],
  primeDropMarkerId: 'd1',
  confirmed: true,
}

function record(id: string, kind: 'wanted' | 'acquired' | 'prepared', title = id): SelectorRecord {
  const base: SelectorRecord = { id, title, artists: ['Artist'], sources: [], prep: { markers: [], confirmed: false }, createdAt: '', updatedAt: '' }
  if (kind === 'wanted') return base
  const audio = { fileName: 'a.wav', format: 'wav' as const, sizeBytes: 1, importedAt: 'now', origin: 'manual' as const, durationSec: 100 }
  if (kind === 'acquired') return { ...base, audio }
  return { ...base, audio, prep: prepared, analysisKey: analysisKeyFor(grid) }
}

describe('groupQueue', () => {
  const records = [record('w', 'wanted'), record('a1', 'acquired', 'Alpha'), record('p1', 'prepared', 'Beta'), record('a2', 'acquired', 'Gamma')]
  it('lists only records with audio, split by status, in library order', () => {
    const groups = groupQueue(records, '')
    expect(groups.acquired.map((r) => r.id)).toEqual(['a1', 'a2'])
    expect(groups.prepared.map((r) => r.id)).toEqual(['p1'])
  })
  it('filters by text', () => {
    const groups = groupQueue(records, 'gam')
    expect(groups.acquired.map((r) => r.id)).toEqual(['a2'])
    expect(groups.prepared).toEqual([])
  })
  it('a confirmed record whose analysis is stale still needs preparation', () => {
    const stale = { ...record('s', 'prepared'), analysisKey: 'v0:old' }
    expect(groupQueue([stale], '').acquired.map((r) => r.id)).toEqual(['s'])
  })
})

describe('nextUnprepared', () => {
  const records = [record('a1', 'acquired'), record('p1', 'prepared'), record('w', 'wanted'), record('a2', 'acquired'), record('p2', 'prepared')]
  it('takes the next one after the open record, wrapping round', () => {
    expect(nextUnprepared(records, 'a1')).toBe('a2')
    expect(nextUnprepared(records, 'p1')).toBe('a2')
    expect(nextUnprepared(records, 'a2')).toBe('a1')
    expect(nextUnprepared(records, 'p2')).toBe('a1')
    expect(nextUnprepared(records, null)).toBe('a1')
  })
  it('is null when nothing else needs work', () => {
    expect(nextUnprepared([record('a1', 'acquired'), record('p1', 'prepared')], 'a1')).toBeNull()
    expect(nextUnprepared([record('p1', 'prepared')], 'p1')).toBeNull()
    expect(nextUnprepared([], null)).toBeNull()
  })
})
