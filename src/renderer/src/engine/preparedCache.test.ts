import { describe, expect, it } from 'vitest'
import { entriesToEvict, sparesToDrop } from './preparedCache'

const MB = 1024 * 1024
const limits = { maxEntries: 2, maxBytes: 280 * MB }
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

describe('entriesToEvict', () => {
  it('leaves a cache within its limits alone', () => {
    expect(entriesToEvict([entry('a', 100), entry('b', 100)], new Set(), limits)).toEqual([])
  })

  it('drops the least recently used entries beyond the count', () => {
    expect(entriesToEvict([entry('a', 10), entry('b', 10), entry('c', 10), entry('d', 10)], new Set(), limits)).toEqual(['a', 'b'])
  })

  it('drops by size as well: two seven-minute records do not fit, one does', () => {
    expect(entriesToEvict([entry('a', 160), entry('b', 160)], new Set(), limits)).toEqual(['a'])
  })

  it('never drops an entry a play is waiting for, even over the limits', () => {
    expect(entriesToEvict([entry('a', 160), entry('b', 160), entry('c', 160)], new Set(['a', 'b']), limits)).toEqual(['c'])
    expect(entriesToEvict([entry('a', 160), entry('b', 160), entry('c', 160)], new Set(['a', 'b', 'c']), limits)).toEqual([])
  })

  it('stops as soon as the cache fits', () => {
    expect(entriesToEvict([entry('a', 200), entry('b', 50), entry('c', 50)], new Set(), limits)).toEqual(['a'])
  })
})
