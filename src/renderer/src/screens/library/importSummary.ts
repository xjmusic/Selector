/**
 * What an import says about itself when it is over. Pure, so the wording is
 * unit-tested: "Imported 12. Skipped 7: 5 not audio, 1 empty, 1 already in your library".
 */
import { DEMO_TRACK_LIMIT } from '@shared/edition'
import type { ImportResult, ImportSkip, ImportSkipReason } from '@shared/types'

/**
 * In the order they are listed: what the human most likely expected to arrive comes first. 'demo-limit' is not in
 * the list: nothing is wrong with those files, so they get a line of their own (`limitLine`) instead of a place
 * among the reasons a file was turned away.
 */
const REASON_ORDER: readonly ImportSkipReason[] = ['duplicate', 'unsupported', 'damaged', 'empty', 'unreadable', 'too-large', 'not-audio', 'too-many', 'cancelled']

const REASON_SHORT: Record<ImportSkipReason, string> = {
  duplicate: 'already in your library',
  unsupported: 'in a format that cannot be played',
  damaged: 'damaged or not really audio',
  empty: 'empty',
  unreadable: 'could not be opened',
  'too-large': 'too large',
  'not-audio': 'not audio',
  'too-many': 'over the limit for one import',
  cancelled: 'left out when you cancelled',
  'demo-limit': 'more than the demo holds',
}

/** The same reasons as a label for one file in the details list. */
export const REASON_LABEL: Record<ImportSkipReason, string> = {
  duplicate: 'Already in your library',
  unsupported: 'Format cannot be played',
  damaged: 'Damaged or not audio',
  empty: 'Empty file',
  unreadable: 'Could not be opened',
  'too-large': 'Too large',
  'not-audio': 'Not audio',
  'too-many': 'Over the limit',
  cancelled: 'Cancelled',
  'demo-limit': 'More than the demo holds',
}

const countOf = (skip: ImportSkip): number => Math.max(1, skip.count ?? 1)

export interface ImportSummary {
  /** One line: what arrived. */
  headline: string
  /** One line: where the files of what arrived are now; absent when nothing arrived. */
  placeLine?: string
  /** One line: what did not and why; absent when nothing was skipped (files left out for the demo's limit are in `limitLine`). */
  skippedLine?: string
  /**
   * One line, in the demo edition only, when its library had no room for some of the files: how many tracks the
   * demo holds and how many were left out. Where it is shown, the link to the full version goes beside it.
   */
  limitLine?: string
  tone: 'ok' | 'warn'
  imported: number
  /** Everything that did not arrive, the files left out for the demo's limit included. */
  skipped: number
}

/** `trackLimit`: how many tracks the demo edition holds (`AppInfo.trackLimit`); only read when a file was left out for it. */
export function summariseImport(
  result: Pick<ImportResult, 'imported' | 'skipped' | 'cancelled'> & Partial<Pick<ImportResult, 'mode' | 'copiedAnyway'>>,
  trackLimit: number = DEMO_TRACK_LIMIT,
): ImportSummary {
  const imported = result.imported.length
  const counts = new Map<ImportSkipReason, number>()
  for (const skip of result.skipped) counts.set(skip.reason, (counts.get(skip.reason) ?? 0) + countOf(skip))
  const skipped = [...counts.values()].reduce((sum, count) => sum + count, 0)
  const overLimit = counts.get('demo-limit') ?? 0
  const turnedAway = skipped - overLimit
  const parts = REASON_ORDER.filter((reason) => counts.has(reason)).map((reason) => `${counts.get(reason)} ${REASON_SHORT[reason]}`)

  let headline: string
  if (result.cancelled) headline = imported > 0 ? `Import cancelled. ${imported} imported before that.` : 'Import cancelled. Nothing was imported.'
  else if (imported > 0) headline = `Imported ${imported}.`
  else if (skipped > 0) headline = 'Nothing was imported.'
  else headline = 'Nothing was imported: there were no audio files there.'

  let placeLine: string | undefined
  if (imported > 0 && result.mode === 'reference') {
    const copied = Math.min(imported, result.copiedAnyway ?? 0)
    if (copied === imported) placeLine = 'They are on a network share, so they were copied into your library.'
    else placeLine = `The files stay where they are.${copied > 0 ? ` ${copied} on a network share ${copied === 1 ? 'was' : 'were'} copied into your library.` : ''}`
  } else if (imported > 0 && result.mode === 'copy') placeLine = 'The files were copied into your library.'

  return {
    headline,
    ...(placeLine ? { placeLine } : {}),
    ...(turnedAway > 0 ? { skippedLine: `Skipped ${turnedAway}: ${parts.join(', ')}.` } : {}),
    ...(overLimit > 0 ? { limitLine: `The demo holds ${trackLimit} tracks, so ${overLimit} ${overLimit === 1 ? 'was' : 'were'} left out.` } : {}),
    // Being told a file is already there is not a problem, and neither is the demo being full: that is said in its
    // own line, without the colour of something gone wrong. Anything else deserves a second look.
    tone:
      result.cancelled || [...counts.keys()].some((reason) => reason !== 'duplicate' && reason !== 'not-audio' && reason !== 'demo-limit') || (imported === 0 && skipped > 0) ? 'warn' : 'ok',
    imported,
    skipped,
  }
}
