/**
 * What the Library says about the demo edition's limit (src/shared/edition.ts): how many tracks it holds, of how
 * many. Pure, so the wording is unit-tested. The main process enforces the limit; this only reads the library the
 * same way (`isLibraryTrack`), so the count on screen is the count the store goes by.
 */
import { isLibraryTrack, type SelectorRecord } from '@shared/types'

export interface TrackRoom {
  /** Tracks in the library, as the limit counts them: the Demo Crate's records and records without audio are not. */
  count: number
  limit: number
  /** Nothing more can be added. */
  full: boolean
  /** One short line for beside "Add music". */
  label: string
  /** The same in a sentence, for the tooltip. */
  hint: string
}

/** Null in an edition without a limit: there is nothing to say. */
export function trackRoomOf(records: readonly Pick<SelectorRecord, 'artists' | 'audio'>[], limit: number | null | undefined): TrackRoom | null {
  if (limit === null || limit === undefined) return null
  const count = records.reduce((total, record) => total + (isLibraryTrack(record) ? 1 : 0), 0)
  const full = count >= limit
  // A library made by the full edition can hold more than the demo adds: it stays whole, and the line says how it is.
  const label = count > limit ? `${count} tracks (the demo holds ${limit})` : `${count} of ${limit} tracks`
  const hint = `The demo holds ${limit} tracks. Demo Crate records do not count.${count > limit ? ' Everything here still plays; nothing more can be added.' : ''}`
  return { count, limit, full, label, hint }
}
