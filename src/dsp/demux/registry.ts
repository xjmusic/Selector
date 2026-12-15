/**
 * The demuxers the streaming decoder knows (issue #16, step 5). A format plugs in with one line in `DEMUXERS`; any
 * format not listed, and any file its demuxer refuses, is decoded whole by Chromium as before (logged).
 */
import type { AudioFormat } from '@shared/types'
import { demuxMp3 } from './mp3'
import { DemuxRefusal, type DemuxedAudio } from './types'

export type Demuxer = (bytes: Uint8Array) => DemuxedAudio

const DEMUXERS: Partial<Record<AudioFormat, Demuxer>> = {
  mp3: demuxMp3,
}

/** Formats the streaming decoder may take (it can still refuse a file of one of them). */
export function streamsFormat(format: AudioFormat | null | undefined): boolean {
  return !!format && DEMUXERS[format] !== undefined
}

/** Demuxes `bytes` as `format`. Throws `DemuxRefusal` when there is no demuxer for it, or the file is refused. */
export function demux(format: AudioFormat, bytes: Uint8Array): DemuxedAudio {
  const demuxer = DEMUXERS[format]
  if (!demuxer) throw new DemuxRefusal(`no streaming demuxer for ${format}`)
  try {
    return demuxer(bytes)
  } catch (error) {
    if (error instanceof DemuxRefusal) throw error
    // A parser bug must never take the record down with it: the slow path still plays it.
    throw new DemuxRefusal(`the ${format} demuxer failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** WebCodecs codec strings the app relies on now or in the later steps of #16 (the `codec-support` smoke check). */
export const STREAM_CODECS = ['mp3', 'mp4a.40.2', 'flac', 'vorbis', 'opus'] as const
