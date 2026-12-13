/**
 * Pure helpers for viewing the library: status, grouping, filtering, sorting.
 * No window / store access here so they are unit-testable in node.
 */
import { NOTE_NAMES } from '@core/harmony'
import { recordStatus } from '@core/structure'
import type {
  LibrarySnapshot,
  Playlist,
  PlaylistId,
  PlaylistProvider,
  RecordStatus,
  SelectorRecord,
} from '@shared/types'

/**
 * The one status helper the screens use. The definition itself is core's
 * `recordStatus`, so the library list, the Prepare screen and the session
 * planner can never disagree about whether a record is playable.
 */
export function statusOf(record: SelectorRecord): RecordStatus {
  return recordStatus(record)
}

/** The record's musical key for list views: Camelot code plus its spelled-out name; undefined until analysed. */
export function keyOf(record: SelectorRecord): { camelot: string; name: string } | undefined {
  const key = record.key
  if (!key) return undefined
  return { camelot: key.camelot, name: `${NOTE_NAMES[key.tonic] ?? '?'} ${key.mode}` }
}

export type StatusCounts = Record<RecordStatus, number> & { total: number }

export function countStatuses(records: readonly SelectorRecord[]): StatusCounts {
  const counts: StatusCounts = { wanted: 0, acquired: 0, prepared: 0, total: records.length }
  for (const record of records) counts[statusOf(record)]++
  return counts
}

/** Records of a playlist in playlist order; ids that no longer resolve are skipped. */
export function recordsOfPlaylist(library: LibrarySnapshot, playlistId: PlaylistId): SelectorRecord[] {
  const playlist = library.playlists.find((p) => p.id === playlistId)
  if (!playlist) return []
  const byId = new Map(library.records.map((r) => [r.id, r]))
  const out: SelectorRecord[] = []
  for (const id of playlist.recordIds) {
    const record = byId.get(id)
    if (record) out.push(record)
  }
  return out
}

export const PROVIDER_ORDER: readonly PlaylistProvider[] = ['local', 'spotify', 'youtube']

export const PROVIDER_LABEL: Record<PlaylistProvider | 'beatport', string> = {
  local: 'Local',
  spotify: 'Spotify',
  youtube: 'YouTube',
  beatport: 'Beatport',
}

export interface PlaylistGroup {
  provider: PlaylistProvider
  playlists: Playlist[]
}

/** Playlists grouped by provider in a fixed order, alphabetical inside a group. Empty groups are omitted. */
export function groupPlaylists(playlists: readonly Playlist[]): PlaylistGroup[] {
  return PROVIDER_ORDER.map((provider) => ({
    provider,
    playlists: playlists
      .filter((p) => p.provider === provider)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
  })).filter((group) => group.playlists.length > 0)
}

/** Distinct providers a record was sighted on, in display order. */
export function providersOf(record: SelectorRecord): PlaylistProvider[] {
  const seen = new Set(record.sources.map((s) => s.provider))
  return PROVIDER_ORDER.filter((p) => seen.has(p))
}

export type StatusFilter = RecordStatus | 'all'

export interface RecordFilter {
  status: StatusFilter
  /** Free text; every whitespace-separated term must match title, artists or album. */
  text: string
}

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

export function matchesText(record: SelectorRecord, text: string): boolean {
  const terms = fold(text).split(/\s+/).filter(Boolean)
  if (terms.length === 0) return true
  const haystack = fold([record.title, ...record.artists, record.album ?? ''].join(' '))
  return terms.every((term) => haystack.includes(term))
}

export function filterRecords(records: readonly SelectorRecord[], filter: RecordFilter): SelectorRecord[] {
  return records.filter(
    (record) => (filter.status === 'all' || statusOf(record) === filter.status) && matchesText(record, filter.text),
  )
}

export type SortKey = 'order' | 'title' | 'artists' | 'status' | 'bpm' | 'markers'

export interface RecordSort {
  key: SortKey
  dir: 'asc' | 'desc'
}

const STATUS_RANK: Record<RecordStatus, number> = { wanted: 0, acquired: 1, prepared: 2 }

/**
 * Stable sort. `order` keeps the incoming (playlist) order. Records with no BPM
 * always sort last, whatever the direction, so the known values stay together.
 */
export function sortRecords(records: readonly SelectorRecord[], sort: RecordSort): SelectorRecord[] {
  if (sort.key === 'order') return sort.dir === 'asc' ? [...records] : [...records].reverse()
  const sign = sort.dir === 'asc' ? 1 : -1
  const text = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })

  const compare = (a: SelectorRecord, b: SelectorRecord): number => {
    switch (sort.key) {
      case 'title':
        return sign * text(a.title, b.title)
      case 'artists':
        return sign * text(a.artists.join(', '), b.artists.join(', '))
      case 'status':
        return sign * (STATUS_RANK[statusOf(a)] - STATUS_RANK[statusOf(b)])
      case 'markers':
        return sign * (a.prep.markers.length - b.prep.markers.length)
      case 'bpm': {
        const x = a.prep.grid?.bpm
        const y = b.prep.grid?.bpm
        if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
        return sign * (x - y)
      }
      default:
        return 0
    }
  }
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => compare(a.record, b.record) || a.index - b.index)
    .map((entry) => entry.record)
}

/** Clicking a column header: first click ascending, second descending, third back to playlist order. */
export function nextSort(current: RecordSort, key: SortKey): RecordSort {
  if (current.key !== key) return { key, dir: 'asc' }
  if (current.dir === 'asc') return { key, dir: 'desc' }
  return { key: 'order', dir: 'asc' }
}

export function formatBpm(bpm: number | undefined): string {
  if (bpm === undefined || !Number.isFinite(bpm)) return '—'
  return bpm.toFixed(Number.isInteger(bpm) ? 0 : 2)
}

/** "3 drops · 4 breaks" style summary; the Prime Drop is called out because it gates preparation (README 8d). */
export function markerSummary(record: SelectorRecord): { drops: number; breaks: number; hasPrime: boolean } {
  let drops = 0
  let breaks = 0
  for (const marker of record.prep.markers) {
    if (marker.kind === 'drop') drops++
    else breaks++
  }
  const primeId = record.prep.primeDropMarkerId
  const hasPrime = primeId !== undefined && record.prep.markers.some((m) => m.id === primeId && m.kind === 'drop')
  return { drops, breaks, hasPrime }
}

export function relativeTime(iso: string | undefined, now: number = Date.now()): string {
  if (!iso) return 'never'
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return 'never'
  const sec = Math.max(0, Math.round((now - then) / 1000))
  if (sec < 60) return 'just now'
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min ago`
  const hours = Math.round(min / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return `${days} d ago`
}
