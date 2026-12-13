/** What the pre-flight panel says about a playlist before a session starts (README 7, 9). */
import { playabilityOf, recordStatus } from '@core/structure'
import type { Playlist, RecordAnalysis, RecordId, SelectorRecord } from '@shared/types'

export interface UnplayableRecord {
  record: SelectorRecord
  reason: string
}

export interface PlaylistSummary {
  playlist: Playlist
  total: number
  /** Prepared by the record's own account (grid, labels, confirmation, analysis key). */
  prepared: number
  /** Prepared and its analysis is in memory and current: these enter the mix. */
  playable: number
  /** Prepared records whose analysis has not been looked at yet (`analysesLoaded` false). */
  unchecked: number
  unplayable: UnplayableRecord[]
}

/**
 * Counts for one playlist. Whether a prepared record is really playable needs
 * its analysis; until the caller has loaded the playlist's analyses
 * (`analysesLoaded`), prepared records are counted as `unchecked` rather than
 * being reported unplayable for an analysis nobody has asked for yet.
 */
export function summarisePlaylist(
  playlist: Playlist,
  records: readonly SelectorRecord[],
  getAnalysis: (recordId: RecordId) => RecordAnalysis | null | undefined,
  analysesLoaded: boolean,
): PlaylistSummary {
  const byId = new Map(records.map((record) => [record.id, record]))
  const summary: PlaylistSummary = { playlist, total: 0, prepared: 0, playable: 0, unchecked: 0, unplayable: [] }
  for (const id of new Set(playlist.recordIds)) {
    const record = byId.get(id)
    if (!record) continue
    summary.total += 1
    const prepared = recordStatus(record) === 'prepared'
    if (prepared) summary.prepared += 1
    const analysis = getAnalysis(id)
    if (prepared && !analysis && !analysesLoaded) {
      summary.unchecked += 1
      continue
    }
    const playability = playabilityOf(record, analysis)
    if (playability.playable) summary.playable += 1
    else summary.unplayable.push({ record, reason: playability.reason })
  }
  return summary
}

/** Records that could enter a mix as far as can be told without loading analyses. */
export const likelyPlayable = (summary: PlaylistSummary): number => summary.playable + summary.unchecked

/** The playlist to preselect: the one asked for, else the last one played, else the one with the most to play. */
export function defaultPlaylistId(summaries: readonly PlaylistSummary[], ...preferred: (string | null | undefined)[]): string | null {
  for (const id of preferred) {
    if (id && summaries.some((s) => s.playlist.id === id)) return id
  }
  let best: PlaylistSummary | undefined
  for (const summary of summaries) {
    if (!best || likelyPlayable(summary) > likelyPlayable(best)) best = summary
  }
  return best?.playlist.id ?? null
}
