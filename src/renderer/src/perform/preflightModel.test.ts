import { describe, expect, it } from 'vitest'
import { buildRecord, makePlaylist, standardSpec } from '@core/testing/fixtures'
import type { RecordAnalysis, SelectorRecord } from '@shared/types'
import { defaultPlaylistId, likelyPlayable, summarisePlaylist } from './preflightModel'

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
