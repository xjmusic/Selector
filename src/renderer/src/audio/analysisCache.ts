/** Pure parts of the analysis service: the cache and the staleness rule. No window access, so they run under node. */
import { analysisKeyFor } from '@shared/grid'
import { ANALYSIS_VERSION } from '@shared/types'
import type { SelectorRecord } from '@shared/types'

/** Least-recently-used map; every entry carries a tag, and an entry whose tag no longer matches is a miss. */
export class TaggedLru<V> {
  private readonly entries = new Map<string, { tag: string; value: V }>()

  constructor(private readonly capacity: number) {}

  get size(): number {
    return this.entries.size
  }

  get(key: string, tag?: string): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (tag !== undefined && entry.tag !== tag) {
      this.entries.delete(key)
      return undefined
    }
    // Re-insert: Map iteration order is insertion order, so the first key is always the least recently used.
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  tagOf(key: string): string | undefined {
    return this.entries.get(key)?.tag
  }

  set(key: string, tag: string, value: V): void {
    this.entries.delete(key)
    this.entries.set(key, { tag, value })
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  keys(): string[] {
    return [...this.entries.keys()]
  }

  clear(): void {
    this.entries.clear()
  }
}

export type AnalysisNeed = 'none' | 'full' | 'grid'

/**
 * What a record needs before its cached analysis can be trusted:
 * - `full`: never analysed, or analysed by an older algorithm;
 * - `grid`: analysed, but against a different grid than the one now set;
 * - `none`: no audio to analyse, or the cache is current.
 */
export function analysisNeedOf(record: Pick<SelectorRecord, 'audio' | 'analysisKey' | 'prep'>): AnalysisNeed {
  if (!record.audio) return 'none'
  if (!record.analysisKey || !record.analysisKey.startsWith(`v${ANALYSIS_VERSION}:`)) return 'full'
  const grid = record.prep.grid
  // Without a grid of its own the record was analysed against the detected one, which is all there is to go on.
  if (grid && Number.isFinite(grid.bpm) && grid.bpm > 0 && Number.isFinite(grid.firstBeatSec) && record.analysisKey !== analysisKeyFor(grid)) return 'grid'
  return 'none'
}

/** Identity of the attempt, so a record that failed is not retried until something about it changes. */
export function analysisAttemptKey(record: Pick<SelectorRecord, 'audio' | 'prep'>): string {
  const grid = record.prep.grid
  return `${record.audio?.importedAt ?? ''}|${grid ? analysisKeyFor(grid) : 'auto'}`
}
