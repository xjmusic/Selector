import { describe, expect, it } from 'vitest'
import { recordStatus } from '@core/structure'
import { analysisKeyFor } from '@shared/grid'
import type { LibrarySnapshot, Playlist, SelectorRecord } from '@shared/types'
import {
  countStatuses,
  displayBpmOf,
  filterRecords,
  formatBpm,
  formatDuration,
  groupPlaylists,
  keyOf,
  markerSummary,
  matchesText,
  nextSort,
  providersOf,
  recordsOfPlaylist,
  relativeTime,
  sortRecords,
  statusOf,
  tagBpmHintOf,
} from './recordView'

function record(id: string, over: Partial<SelectorRecord> = {}): SelectorRecord {
  return {
    id,
    title: `Title ${id}`,
    artists: ['Artist'],
    sources: [],
    prep: { markers: [], confirmed: false },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...over,
  }
}

const audio = {
  fileName: 'a.wav',
  format: 'wav' as const,
  sizeBytes: 1,
  importedAt: '2026-01-01T00:00:00Z',
  origin: 'manual' as const,
}

const wanted = record('w')
const acquired = record('a', { audio })
const confirmedNoAnalysis = record('c', { audio, prep: { markers: [], confirmed: true } })
const grid = { bpm: 128, firstBeatSec: 0 }
const preparedPrep = {
  grid,
  meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
  markers: [
    { id: 'm1', beat: 32, kind: 'break' as const },
    { id: 'm2', beat: 64, kind: 'drop' as const },
    { id: 'm3', beat: 128, kind: 'break' as const },
  ],
  primeDropMarkerId: 'm2',
  confirmed: true,
}
const prepared = record('p', {
  audio: { ...audio, durationSec: 120 },
  analysisKey: analysisKeyFor(grid),
  key: { tonic: 9, mode: 'minor', camelot: '8A' },
  prep: preparedPrep,
})

function playlist(id: string, over: Partial<Playlist> = {}): Playlist {
  return { id, provider: 'local', name: id, recordIds: [], syncEnabled: false, ...over }
}

describe('statusOf', () => {
  it('is wanted without audio, even if prep is confirmed', () => {
    expect(statusOf(wanted)).toBe('wanted')
    expect(statusOf(record('x', { prep: { markers: [], confirmed: true }, analysisKey: 'k' }))).toBe('wanted')
  })
  it('is acquired with audio until both confirmed and analysed', () => {
    expect(statusOf(acquired)).toBe('acquired')
    expect(statusOf(confirmedNoAnalysis)).toBe('acquired')
    expect(statusOf(record('y', { audio, analysisKey: 'k' }))).toBe('acquired')
  })
  it('is prepared with audio, a confirmed valid structure and an analysis of the current grid', () => {
    expect(statusOf(prepared)).toBe('prepared')
  })
  it("is core's recordStatus, so every screen agrees with the session planner", () => {
    const cases = [
      wanted,
      acquired,
      confirmedNoAnalysis,
      prepared,
      // an analysis in the format main used to write (no "v" prefix) or for another grid is not current
      { ...prepared, analysisKey: analysisKeyFor(grid).slice(1) },
      { ...prepared, analysisKey: analysisKeyFor({ bpm: 127, firstBeatSec: 0 }) },
      // confirmed but structurally invalid: the prime drop has no break after it
      { ...prepared, prep: { ...preparedPrep, markers: preparedPrep.markers.slice(0, 2) } },
    ]
    expect(cases.map(statusOf)).toEqual(['wanted', 'acquired', 'acquired', 'prepared', 'acquired', 'acquired', 'acquired'])
    for (const item of cases) expect(statusOf(item)).toBe(recordStatus(item))
  })
})

describe('keyOf', () => {
  it('reads the key stored on the record, and is undefined until the record is analysed', () => {
    expect(keyOf(prepared)).toEqual({ camelot: '8A', name: 'A minor' })
    expect(keyOf(record('k', { key: { tonic: 1, mode: 'major', camelot: '3B' } }))).toEqual({ camelot: '3B', name: 'Db major' })
    expect(keyOf(acquired)).toBeUndefined()
  })
})

describe('countStatuses', () => {
  it('counts each status and the total', () => {
    expect(countStatuses([wanted, acquired, confirmedNoAnalysis, prepared])).toEqual({
      wanted: 1,
      acquired: 2,
      prepared: 1,
      total: 4,
    })
  })
})

describe('recordsOfPlaylist', () => {
  const library: LibrarySnapshot = {
    libraryDir: '/lib',
    records: [wanted, acquired, prepared],
    playlists: [playlist('one', { recordIds: ['p', 'gone', 'w'] })],
  }
  it('returns records in playlist order and skips dangling ids', () => {
    expect(recordsOfPlaylist(library, 'one').map((r) => r.id)).toEqual(['p', 'w'])
  })
  it('returns nothing for an unknown playlist', () => {
    expect(recordsOfPlaylist(library, 'nope')).toEqual([])
  })
})

describe('groupPlaylists', () => {
  it('groups by provider in fixed order, sorted by name, omitting empty groups', () => {
    const groups = groupPlaylists([
      playlist('s2', { provider: 'spotify', name: 'zebra' }),
      playlist('l1', { name: 'Local one' }),
      playlist('s1', { provider: 'spotify', name: 'Alpha' }),
    ])
    expect(groups.map((g) => g.provider)).toEqual(['local', 'spotify'])
    expect(groups[1].playlists.map((p) => p.id)).toEqual(['s1', 's2'])
  })
})

describe('providersOf', () => {
  it('lists distinct providers in display order', () => {
    const r = record('r', {
      sources: [
        { provider: 'youtube', trackId: '1', playlistIds: [] },
        { provider: 'local', trackId: '2', playlistIds: [] },
        { provider: 'youtube', trackId: '3', playlistIds: [] },
      ],
    })
    expect(providersOf(r)).toEqual(['local', 'youtube'])
  })
})

describe('filtering', () => {
  const beyonce = record('b', { title: 'Déjà Vu', artists: ['Beyoncé', 'Jay-Z'], album: 'B Day' })
  it('matches every term across title, artists and album, ignoring case and accents', () => {
    expect(matchesText(beyonce, 'deja beyonce')).toBe(true)
    expect(matchesText(beyonce, 'JAY day')).toBe(true)
    expect(matchesText(beyonce, 'deja missing')).toBe(false)
    expect(matchesText(beyonce, '   ')).toBe(true)
  })
  it('combines status and text', () => {
    const all = [wanted, acquired, prepared, beyonce]
    expect(filterRecords(all, { status: 'all', text: '' })).toHaveLength(4)
    expect(filterRecords(all, { status: 'wanted', text: '' }).map((r) => r.id)).toEqual(['w', 'b'])
    expect(filterRecords(all, { status: 'wanted', text: 'vu' }).map((r) => r.id)).toEqual(['b'])
    expect(filterRecords(all, { status: 'prepared', text: 'vu' })).toEqual([])
  })
})

describe('sorting', () => {
  const a = record('1', { title: 'beta', artists: ['Zed'] })
  const b = record('2', { title: 'Alpha', artists: ['Abe'], audio, prep: { markers: [], confirmed: false, grid: { bpm: 140, firstBeatSec: 0 } } })
  const c = record('3', { title: 'alpha 10', artists: ['Mo'], audio, prep: { markers: [], confirmed: false, grid: { bpm: 120, firstBeatSec: 0 } } })
  const list = [a, b, c]

  it('keeps or reverses playlist order', () => {
    expect(sortRecords(list, { key: 'order', dir: 'asc' }).map((r) => r.id)).toEqual(['1', '2', '3'])
    expect(sortRecords(list, { key: 'order', dir: 'desc' }).map((r) => r.id)).toEqual(['3', '2', '1'])
  })
  it('sorts text case-insensitively', () => {
    expect(sortRecords(list, { key: 'title', dir: 'asc' }).map((r) => r.id)).toEqual(['2', '3', '1'])
    expect(sortRecords(list, { key: 'artists', dir: 'desc' }).map((r) => r.id)).toEqual(['1', '3', '2'])
  })
  it('sorts by status rank', () => {
    expect(sortRecords([prepared, wanted, acquired], { key: 'status', dir: 'asc' }).map((r) => r.id)).toEqual(['w', 'a', 'p'])
  })
  it('keeps records without BPM last in both directions', () => {
    expect(sortRecords(list, { key: 'bpm', dir: 'asc' }).map((r) => r.id)).toEqual(['3', '2', '1'])
    expect(sortRecords(list, { key: 'bpm', dir: 'desc' }).map((r) => r.id)).toEqual(['2', '3', '1'])
  })
  it('does not mutate its input', () => {
    sortRecords(list, { key: 'title', dir: 'asc' })
    expect(list.map((r) => r.id)).toEqual(['1', '2', '3'])
  })
  it('cycles asc → desc → playlist order', () => {
    const first = nextSort({ key: 'order', dir: 'asc' }, 'title')
    expect(first).toEqual({ key: 'title', dir: 'asc' })
    const second = nextSort(first, 'title')
    expect(second).toEqual({ key: 'title', dir: 'desc' })
    expect(nextSort(second, 'title')).toEqual({ key: 'order', dir: 'asc' })
    expect(nextSort(second, 'bpm')).toEqual({ key: 'bpm', dir: 'asc' })
  })
})

describe('formatting', () => {
  it('formats BPM', () => {
    expect(formatBpm(undefined)).toBe('—')
    expect(formatBpm(128)).toBe('128')
    expect(formatBpm(127.953)).toBe('127.95')
  })
  it('summarises markers and requires the prime to be a drop', () => {
    const markers = [
      { id: 'm1', beat: 0, kind: 'break' as const },
      { id: 'm2', beat: 32, kind: 'drop' as const },
      { id: 'm3', beat: 96, kind: 'break' as const },
    ]
    expect(markerSummary(record('m', { prep: { markers, confirmed: false, primeDropMarkerId: 'm2' } }))).toEqual({
      drops: 1,
      breaks: 2,
      hasPrime: true,
    })
    expect(markerSummary(record('m', { prep: { markers, confirmed: false, primeDropMarkerId: 'm1' } })).hasPrime).toBe(false)
    expect(markerSummary(record('m', { prep: { markers, confirmed: false } })).hasPrime).toBe(false)
  })
  it('formats relative time', () => {
    const now = Date.parse('2026-06-01T12:00:00Z')
    expect(relativeTime(undefined, now)).toBe('never')
    expect(relativeTime('garbage', now)).toBe('never')
    expect(relativeTime('2026-06-01T11:59:40Z', now)).toBe('just now')
    expect(relativeTime('2026-06-01T11:30:00Z', now)).toBe('30 min ago')
    expect(relativeTime('2026-06-01T07:00:00Z', now)).toBe('5 h ago')
    expect(relativeTime('2026-05-29T12:00:00Z', now)).toBe('3 d ago')
  })
})

describe('what a list shows before a record is prepared', () => {
  const withGrid = record('g', { prep: { grid: { bpm: 126, firstBeatSec: 0 }, markers: [], confirmed: false }, detectedBpm: 63, tagHints: { bpm: 126 } })
  const detected = record('d', { audio, detectedBpm: 70.02, tagHints: { bpm: 140 } })
  const tagged = record('t', { audio, tagHints: { bpm: 174 } })
  const nothing = record('n', { audio })

  it('prefers the grid, then the detected tempo, then the tag', () => {
    expect(displayBpmOf(withGrid)).toEqual({ bpm: 126, source: 'grid' })
    expect(displayBpmOf(detected)).toEqual({ bpm: 70.02, source: 'detected' })
    expect(displayBpmOf(tagged)).toEqual({ bpm: 174, source: 'tag' })
    expect(displayBpmOf(nothing)).toBeUndefined()
    expect(displayBpmOf(record('z', { detectedBpm: 0, tagHints: { bpm: Number.NaN } }))).toBeUndefined()
  })

  it('mentions the tag only when it disagrees with what is shown', () => {
    expect(tagBpmHintOf(detected)).toBe(140)
    expect(tagBpmHintOf(withGrid)).toBeUndefined()
    expect(tagBpmHintOf(tagged)).toBeUndefined()
    expect(tagBpmHintOf(record('c', { detectedBpm: 126.02, tagHints: { bpm: 126 } }))).toBeUndefined()
    expect(tagBpmHintOf(nothing)).toBeUndefined()
  })

  it('sorts by the tempo shown, with unknowns last either way', () => {
    const ids = (dir: 'asc' | 'desc'): string[] => sortRecords([nothing, tagged, withGrid, detected], { key: 'bpm', dir }).map((r) => r.id)
    expect(ids('asc')).toEqual(['d', 'g', 't', 'n'])
    expect(ids('desc')).toEqual(['t', 'g', 'd', 'n'])
  })

  it('sorts keys round the Camelot wheel, and by length and album', () => {
    const key = (id: string, camelot?: string, durationSec?: number, album?: string): SelectorRecord =>
      record(id, {
        ...(camelot ? { key: { tonic: 0, mode: camelot.endsWith('A') ? 'minor' : 'major', camelot } } : {}),
        audio: { ...audio, ...(durationSec !== undefined ? { durationSec } : {}) },
        ...(album !== undefined ? { album } : {}),
      })
    const records = [key('a', '10B', 300, 'beta'), key('b', '2A', 200), key('c'), key('d', '10A', 0, 'Alpha'), key('e', '1B', 400, ' ')]
    const ids = (sortKey: 'key' | 'duration' | 'album', dir: 'asc' | 'desc'): string[] => sortRecords(records, { key: sortKey, dir }).map((r) => r.id)
    expect(ids('key', 'asc')).toEqual(['e', 'b', 'd', 'a', 'c'])
    expect(ids('key', 'desc')).toEqual(['a', 'd', 'b', 'e', 'c'])
    // A length of 0 is "not measured yet", not the shortest record.
    expect(ids('duration', 'asc')).toEqual(['b', 'a', 'e', 'c', 'd'])
    expect(ids('duration', 'desc')).toEqual(['e', 'a', 'b', 'c', 'd'])
    expect(ids('album', 'asc')).toEqual(['d', 'a', 'b', 'c', 'e'])
  })

  it('formats lengths as a DJ reads them', () => {
    expect(formatDuration(365)).toBe('6:05')
    expect(formatDuration(59.6)).toBe('1:00')
    expect(formatDuration(3723)).toBe('1:02:03')
    expect(formatDuration(undefined)).toBe('—')
    expect(formatDuration(0)).toBe('—')
    expect(formatDuration(Number.NaN)).toBe('—')
  })
})
