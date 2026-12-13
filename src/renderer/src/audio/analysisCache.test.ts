import { describe, expect, it } from 'vitest'
import { analysisKeyFor } from '@shared/grid'
import type { SelectorRecord } from '@shared/types'
import { TaggedLru, analysisAttemptKey, analysisNeedOf } from './analysisCache'

describe('TaggedLru', () => {
  it('evicts the least recently used entry', () => {
    const lru = new TaggedLru<number>(2)
    lru.set('a', 't', 1)
    lru.set('b', 't', 2)
    expect(lru.get('a')).toBe(1)
    lru.set('c', 't', 3)
    expect(lru.get('b')).toBeUndefined()
    expect(lru.get('a')).toBe(1)
    expect(lru.get('c')).toBe(3)
    expect(lru.size).toBe(2)
  })

  it('treats a tag mismatch as a miss and drops the entry', () => {
    const lru = new TaggedLru<number>(4)
    lru.set('a', 'v1', 1)
    expect(lru.get('a', 'v1')).toBe(1)
    expect(lru.get('a', 'v2')).toBeUndefined()
    expect(lru.size).toBe(0)
  })
})

const grid = { bpm: 126, firstBeatSec: 0.1 }
const audio = { fileName: 'a.wav', format: 'wav', sizeBytes: 1, importedAt: '2026-01-01', origin: 'manual' } as const
const base: Pick<SelectorRecord, 'audio' | 'analysisKey' | 'prep'> = { prep: { markers: [], confirmed: false } }

describe('analysisNeedOf', () => {
  it('needs nothing without audio', () => {
    expect(analysisNeedOf(base)).toBe('none')
  })
  it('needs a full analysis when never analysed or analysed by another version', () => {
    expect(analysisNeedOf({ ...base, audio })).toBe('full')
    expect(analysisNeedOf({ ...base, audio, analysisKey: 'v0:126.0000@0.10000' })).toBe('full')
  })
  it('accepts an analysis of the detected grid while the human has set none', () => {
    expect(analysisNeedOf({ ...base, audio, analysisKey: analysisKeyFor({ bpm: 124.9, firstBeatSec: 0.2 }) })).toBe('none')
  })
  it('needs only the grid-dependent part again when the grid changed', () => {
    const record = { audio, analysisKey: analysisKeyFor(grid), prep: { grid, markers: [], confirmed: false } }
    expect(analysisNeedOf(record)).toBe('none')
    expect(analysisNeedOf({ ...record, prep: { ...record.prep, grid: { ...grid, firstBeatSec: 0.11 } } })).toBe('grid')
  })
  it('gives a failed attempt a new identity when the audio or the grid changes', () => {
    const a = analysisAttemptKey({ audio, prep: { markers: [], confirmed: false } })
    expect(analysisAttemptKey({ audio, prep: { markers: [], confirmed: false } })).toBe(a)
    expect(analysisAttemptKey({ audio, prep: { grid, markers: [], confirmed: false } })).not.toBe(a)
    expect(analysisAttemptKey({ audio: { ...audio, importedAt: '2026-01-02' }, prep: { markers: [], confirmed: false } })).not.toBe(a)
  })
})
