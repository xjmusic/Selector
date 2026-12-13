import { basename, extname } from 'node:path'
import { AUDIO_EXTENSIONS, type AudioFormat } from '@shared/types'
import { ValidationError } from '../validate'

const FORMAT_BY_EXTENSION: Record<string, AudioFormat> = {
  mp3: 'mp3',
  wav: 'wav',
  aif: 'aiff',
  aiff: 'aiff',
  flac: 'flac',
  m4a: 'm4a',
  aac: 'm4a',
  ogg: 'ogg',
}

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
}

/** Lower-case extension without the dot ('' if none). */
export const extensionOf = (fileName: string): string => extname(fileName).slice(1).toLowerCase()

export const isAudioFileName = (fileName: string): boolean => AUDIO_EXTENSIONS.includes(extensionOf(fileName))

/** Throws unless the file name carries one of AUDIO_EXTENSIONS. */
export function audioFormatOf(fileName: string): AudioFormat {
  const extension = extensionOf(fileName)
  const format = AUDIO_EXTENSIONS.includes(extension) ? FORMAT_BY_EXTENSION[extension] : undefined
  if (!format) {
    throw new ValidationError(
      `"${basename(fileName)}" is not a supported audio file (supported: ${AUDIO_EXTENSIONS.join(', ')})`,
    )
  }
  return format
}

export const contentTypeOf = (fileName: string): string =>
  CONTENT_TYPE_BY_EXTENSION[extensionOf(fileName)] ?? 'application/octet-stream'

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_STEM_LENGTH = 120

/**
 * Turns an arbitrary source file name into one that is safe on Windows, macOS
 * and Linux alike (a library may be moved between machines), keeping the
 * extension, lower-cased, so the format stays recognisable.
 */
export function sanitiseFileName(fileName: string): string {
  // Callers may pass a path from another OS, so split on both separators.
  const leaf = fileName.split(/[\\/]/).pop() ?? ''
  const extension = extensionOf(leaf)
  const rawStem = extension ? leaf.slice(0, leaf.length - extension.length - 1) : leaf
  let stem = rawStem
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must go
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, MAX_STEM_LENGTH)
    .replace(/[.\s]+$/g, '')
  if (stem === '' || WINDOWS_RESERVED.test(stem)) stem = `audio${stem ? `-${stem}` : ''}`
  return extension ? `${stem}.${extension}` : stem
}

export interface GuessedTags {
  title: string
  artists: string[]
}

/**
 * "Artist - Title.ext" → { artists: ['Artist'], title: 'Title' }. Download
 * stores often prefix a track number ("03 Artist - Title") and join several
 * artists with commas; anything else becomes the title as-is.
 */
export function guessTagsFromFileName(fileName: string): GuessedTags {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName
  const extension = extname(leaf)
  const stem = (extension ? leaf.slice(0, -extension.length) : leaf).replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  const separator = stem.match(/\s[-–—]\s/)
  if (!separator || separator.index === undefined) return { title: stem || 'Untitled', artists: [] }
  const artistPart = stem
    .slice(0, separator.index)
    .replace(/^\d{1,3}[.)\s-]+\s*/, '')
    .trim()
  const title = stem.slice(separator.index + separator[0].length).trim()
  const artists = artistPart
    .split(/\s*(?:,|\bfeat\.?|\bft\.?|\bvs\.?)\s*/i)
    .map((name) => name.trim())
    .filter((name) => name !== '')
  if (title === '' || artists.length === 0) return { title: stem || 'Untitled', artists: [] }
  return { title, artists }
}
