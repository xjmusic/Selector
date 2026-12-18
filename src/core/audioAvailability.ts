import type { AudioUnavailable, ImportMode } from '@shared/types'

/**
 * Words for a record whose file was left where the DJ keeps it and cannot be
 * read right now (issue #13). One place, so the Library, the pre-flight list
 * and the session log say the same thing.
 */

/** Short, for a chip in a table row. */
export const UNAVAILABLE_LABEL: Record<AudioUnavailable, string> = {
  offline: 'Drive not connected',
  missing: 'File missing',
  untrusted: 'Folder not allowed',
}

/** Completes "It can't be played: …" and the planner's "left out: …". */
export const UNAVAILABLE_REASON: Record<AudioUnavailable, string> = {
  offline: 'its file is on a drive that is not connected',
  missing: 'its file is missing (moved, renamed or deleted)',
  untrusted: 'its file is in a folder this computer has not been allowed to read',
}

/** What to do about it, as a sentence. */
export const UNAVAILABLE_ADVICE: Record<AudioUnavailable, string> = {
  offline: 'Connect the drive and it comes back by itself.',
  missing: 'Use "Find missing files…" and point at where the music is now.',
  untrusted: 'Use "Allow a folder…" and choose the folder the music is in.',
}

export const IMPORT_MODE_LABEL: Record<ImportMode, string> = {
  reference: 'Leave files where they are',
  copy: 'Copy files into the library',
}

export const IMPORT_MODE_HINT: Record<ImportMode, string> = {
  reference: 'Uses no extra disk space, like Serato or rekordbox. A record on a drive that is not connected cannot be played until it is.',
  copy: 'Uses as much space again as the music takes. The library then holds everything and does not depend on where the originals are.',
}
