import { describe, expect, it } from 'vitest'
import { buildRecord, makePlaylist, standardSpec } from '@core/testing/fixtures'
import type { RecordAnalysis, SelectorRecord } from '@shared/types'
import { deckLoadingWords, defaultPlaylistId, likelyPlayable, primeWords, summarisePlaylist } from './preflightModel'

const a = buildRecord(standardSpec('a'))
const b = buildRecord(standardSpec('b'))
const c = buildRecord(standardSpec('c'))
const wanted: SelectorRecord = { ...c.record, id: 'w', audio: undefined, analysisKey: undefined }
const unconfirmed: SelectorRecord = { ...c.record, id: 'u', prep: { ...c.record.prep, confirmed: false } }
const records = [a.record, b.record, wanted, unconfirmed]
const analyses = new Map<string, RecordAnalysis>([
  ['a', a.analysis],
  ['b', b.analysis],
])
const lookup = (id: string): RecordAnalysis | null => analyses.get(id) ?? null

describe('summarisePlaylist', () => {
  const playlist = makePlaylist('pl', ['a', 'b', 'w', 'u', 'gone', 'a'])

  it('counts playable records and says why the others are not', () => {
    const summary = summarisePlaylist(playlist, records, lookup, true)
    expect(summary.total).toBe(4)
    expect(summary.prepared).toBe(2)
    expect(summary.playable).toBe(2)
    expect(summary.unchecked).toBe(0)
    expect(summary.unplayable.map((u) => [u.record.id, u.reason])).toEqual([
      ['w', 'no audio file yet'],
      ['u', 'preparation not confirmed'],
    ])
  })

  it('does not call a prepared record unplayable before its analysis has been asked for', () => {
    const cold = summarisePlaylist(playlist, records, () => null, false)
    expect(cold.playable).toBe(0)
    expect(cold.unchecked).toBe(2)
    expect(likelyPlayable(cold)).toBe(2)
    expect(cold.unplayable.map((u) => u.record.id)).toEqual(['w', 'u'])
  })

  it('lists a record whose file is away as not playable, with what is the matter, however well prepared', () => {
    const summary = summarisePlaylist(playlist, records, lookup, true, { a: 'offline', u: 'missing' })
    expect(summary.prepared).toBe(2)
    expect(summary.playable).toBe(1)
    expect(summary.unplayable.map((u) => [u.record.id, u.reason])).toEqual([
      ['a', 'its file is on a drive that is not connected'],
      ['w', 'no audio file yet'],
      ['u', 'its file is missing (moved, renamed or deleted)'],
    ])
    // Also before the analyses are in: it is not "unchecked", it is away.
    expect(summarisePlaylist(playlist, records, () => null, false, { a: 'offline' }).unchecked).toBe(1)
  })

  it('reports a missing analysis once the analyses have been loaded', () => {
    const loaded = summarisePlaylist(playlist, records, (id) => (id === 'a' ? a.analysis : null), true)
    expect(loaded.playable).toBe(1)
    expect(loaded.unplayable.find((u) => u.record.id === 'b')?.reason).toBe('analysis missing')
  })
})

describe('defaultPlaylistId', () => {
  const summaries = [summarisePlaylist(makePlaylist('empty', []), records, lookup, true), summarisePlaylist(makePlaylist('one', ['a']), records, lookup, true), summarisePlaylist(makePlaylist('two', ['a', 'b']), records, lookup, true)]

  it('prefers the playlist asked for, then the last one played, when they exist', () => {
    expect(defaultPlaylistId(summaries, 'one', 'two')).toBe('one')
    expect(defaultPlaylistId(summaries, undefined, 'one')).toBe('one')
    expect(defaultPlaylistId(summaries, 'deleted', null)).toBe('two')
  })

  it('falls back to the playlist with the most to play, or nothing', () => {
    expect(defaultPlaylistId(summaries)).toBe('two')
    expect(defaultPlaylistId([])).toBeNull()
  })
})

describe('loading in words', () => {
  it('names what is happening to a deck instead of a percentage of an internal step', () => {
    expect(deckLoadingWords('preparing', 0, 126)).toBe('reading the file…')
    expect(deckLoadingWords('preparing', 0.49, 126)).toBe('reading the file…')
    expect(deckLoadingWords('preparing', 0.5, 126)).toBe('matching 126 BPM… 0%')
    expect(deckLoadingWords('preparing', 0.75, 126)).toBe('matching 126 BPM… 50%')
    expect(deckLoadingWords('preparing', 0.75, Number.NaN)).toBe('matching the tempo… 50%')
    expect(deckLoadingWords('ready', 1, 126)).toBe('ready')
    expect(deckLoadingWords('failed', 0.3, 126)).toBe('could not be loaded')
  })

  it('counts the records being loaded ahead of Start', () => {
    expect(primeWords({ total: 2, ready: 0, progress: 0.42, settled: false })).toBe('Loading the first 2 records… 42%')
    expect(primeWords({ total: 1, ready: 0, progress: 0, settled: false })).toBe('Loading the first record… 0%')
    expect(primeWords({ total: 2, ready: 2, progress: 1, settled: true })).toBe('The first 2 records are loaded.')
    expect(primeWords({ total: 1, ready: 1, progress: 1, settled: true })).toBe('The first record is loaded.')
  })

  it('does not claim records are loaded when some were not', () => {
    expect(primeWords({ total: 2, ready: 1, progress: 1, settled: true })).toBe('1 of 2 records loaded.')
    expect(primeWords({ total: 2, ready: 0, progress: 1, settled: true })).toBe('')
  })
})
