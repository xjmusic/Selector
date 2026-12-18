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

export type SortKey = 'order' | 'title' | 'artists' | 'album' | 'status' | 'bpm' | 'key' | 'duration' | 'markers'

/** Where the tempo shown for a record comes from, most trusted first. */
export type BpmSource = 'grid' | 'detected' | 'tag'

/**
 * The tempo to show in a list: the grid the human set, else what analysis
 * detected, else what the file's tag claims. A record is useful to look at
 * (and to sort) long before anyone has opened it in Prepare.
 */
export function displayBpmOf(record: Pick<SelectorRecord, 'prep' | 'detectedBpm' | 'tagHints'>): { bpm: number; source: BpmSource } | undefined {
  const usable = (bpm: number | undefined): bpm is number => bpm !== undefined && Number.isFinite(bpm) && bpm > 0
  if (usable(record.prep.grid?.bpm)) return { bpm: record.prep.grid.bpm, source: 'grid' }
  if (usable(record.detectedBpm)) return { bpm: record.detectedBpm, source: 'detected' }
  if (usable(record.tagHints?.bpm)) return { bpm: record.tagHints.bpm, source: 'tag' }
  return undefined
}

/**
 * The tag's tempo when it says something else than what is shown: beside a
 * detected 70 a tagged 140 is exactly the hint that saves a trip through the
 * grid panel. Within 1% (126 against 126.02) it is the same tempo and not worth a line.
 * The tempo of Serato's beat grid, when the file has one, stands for the tag: a DJ has played the record at it.
 */
export function tagBpmHintOf(record: Pick<SelectorRecord, 'prep' | 'detectedBpm' | 'tagHints' | 'serato'>): number | undefined {
  const shown = displayBpmOf(record)
  const tag = record.serato?.bpm ?? record.tagHints?.bpm
  if (!shown || shown.source === 'tag' || tag === undefined || !Number.isFinite(tag) || tag <= 0) return undefined
  return Math.abs(tag - shown.bpm) / shown.bpm > 0.01 ? tag : undefined
}

/** Camelot codes in wheel order: 1A, 1B, 2A … 12B. Anything else sorts after them. */
function camelotRank(camelot: string | undefined): number | undefined {
  const match = camelot ? /^(\d{1,2})([AB])$/.exec(camelot) : null
  return match ? Number(match[1]) * 2 + (match[2] === 'B' ? 1 : 0) : undefined
}

/** "6:05" (or "1:02:03" for a mix); a dash for a length that is not known yet. */
export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export interface RecordSort {
  key: SortKey
  dir: 'asc' | 'desc'
}

const STATUS_RANK: Record<RecordStatus, number> = { wanted: 0, acquired: 1, prepared: 2 }

/**
 * Stable sort. `order` keeps the incoming (playlist) order. Records without a
 * value (no BPM, key, length or album yet) always sort last, whatever the
 * direction, so the known values stay together.
 */
export function sortRecords(records: readonly SelectorRecord[], sort: RecordSort): SelectorRecord[] {
  if (sort.key === 'order') return sort.dir === 'asc' ? [...records] : [...records].reverse()
  const sign = sort.dir === 'asc' ? 1 : -1
  const text = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })

  /** Unknowns last in both directions. */
  const numbers = (x: number | undefined, y: number | undefined): number => {
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
    return sign * (x - y)
  }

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
      case 'bpm':
        // What the column shows, so a freshly imported folder sorts by tempo before anything is prepared.
        return numbers(displayBpmOf(a)?.bpm, displayBpmOf(b)?.bpm)
      case 'key':
        return numbers(camelotRank(a.key?.camelot), camelotRank(b.key?.camelot))
      case 'duration':
        return numbers(a.audio?.durationSec || undefined, b.audio?.durationSec || undefined)
      case 'album': {
        const x = a.album?.trim() || undefined
        const y = b.album?.trim() || undefined
        if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
        return sign * text(x, y)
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
