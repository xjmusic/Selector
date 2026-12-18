/**
 * What an import says about itself when it is over. Pure, so the wording is
 * unit-tested: "Imported 12. Skipped 7: 5 not audio, 1 empty, 1 already in your library".
 */
import type { ImportResult, ImportSkip, ImportSkipReason } from '@shared/types'

/** In the order they are listed: what the human most likely expected to arrive comes first. */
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
}

const countOf = (skip: ImportSkip): number => Math.max(1, skip.count ?? 1)

export interface ImportSummary {
  /** One line: what arrived. */
  headline: string
  /** One line: where the files of what arrived are now; absent when nothing arrived. */
  placeLine?: string
  /** One line: what did not and why; absent when nothing was skipped. */
  skippedLine?: string
  tone: 'ok' | 'warn'
  imported: number
  skipped: number
}

export function summariseImport(result: Pick<ImportResult, 'imported' | 'skipped' | 'cancelled'> & Partial<Pick<ImportResult, 'mode' | 'copiedAnyway'>>): ImportSummary {
  const imported = result.imported.length
  const counts = new Map<ImportSkipReason, number>()
  for (const skip of result.skipped) counts.set(skip.reason, (counts.get(skip.reason) ?? 0) + countOf(skip))
  const skipped = [...counts.values()].reduce((sum, count) => sum + count, 0)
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
    ...(skipped > 0 ? { skippedLine: `Skipped ${skipped}: ${parts.join(', ')}.` } : {}),
    // Being told a file is already there is not a problem; anything else deserves a second look.
    tone: result.cancelled || [...counts.keys()].some((reason) => reason !== 'duplicate' && reason !== 'not-audio') || (imported === 0 && skipped > 0) ? 'warn' : 'ok',
    imported,
    skipped,
  }
}
