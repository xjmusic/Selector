import { describe, expect, it } from 'vitest'
import { sparesToDrop, sparesToEvict } from './preparedCache'

const MB = 1_000_000
const entry = (key: string, megabytes: number): { key: string; bytes: number } => ({ key, bytes: megabytes * MB })

describe('sparesToDrop', () => {
  it('keeps the most recently used spares and never touches what a play is waiting for', () => {
    expect(sparesToDrop(['a', 'b', 'c', 'd'], new Set(['a']), 1)).toEqual(['b', 'c'])
    expect(sparesToDrop(['a', 'b', 'c', 'd'], new Set(['a', 'd']), 0)).toEqual(['b', 'c'])
    expect(sparesToDrop(['a', 'b'], new Set(['a', 'b']), 0)).toEqual([])
    expect(sparesToDrop(['a', 'b'], new Set(), 5)).toEqual([])
    expect(sparesToDrop(['a', 'b'], new Set(), -1)).toEqual(['a', 'b'])
  })
})

describe('sparesToEvict', () => {
  it('drops nothing when no room is wanted', () => {
    expect(sparesToEvict([entry('a', 100), entry('b', 100)], new Set(), 0)).toEqual([])
    expect(sparesToEvict([entry('a', 100)], new Set(), -5)).toEqual([])
    expect(sparesToEvict([entry('a', 100)], new Set(), Number.NaN)).toEqual([])
  })

  it('drops the least recently used spares until enough is freed', () => {
    expect(sparesToEvict([entry('a', 100), entry('b', 100), entry('c', 100)], new Set(), 150 * MB)).toEqual(['a', 'b'])
    expect(sparesToEvict([entry('a', 200), entry('b', 50)], new Set(), 1)).toEqual(['a'])
  })

  it('never drops an entry a play is waiting for, even when that leaves the room short', () => {
    expect(sparesToEvict([entry('a', 160), entry('b', 160), entry('c', 160)], new Set(['a', 'b']), 1000 * MB)).toEqual(['c'])
    expect(sparesToEvict([entry('a', 160)], new Set(['a']), 1000 * MB)).toEqual([])
  })

  it('drops every spare for an unbounded request (the low tier keeps none)', () => {
    expect(sparesToEvict([entry('a', 1), entry('b', 2), entry('c', 3)], new Set(['b']), Number.POSITIVE_INFINITY)).toEqual(['a', 'c'])
  })
})
