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

const IMAGE_TYPE_BY_EXTENSION: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

/** Content type of a cover-art file by its extension, or undefined when it is not one the library stores. */
export const imageTypeOf = (fileName: string): string | undefined => IMAGE_TYPE_BY_EXTENSION[extensionOf(fileName)]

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

const SEPARATOR = /\s[-–—]\s/

/**
 * Removes what stores and rippers put in front of the real name, so that the
 * first " - " left is the one between artist and title:
 * - a track number that is followed by punctuation ("01 - ", "03. ", "7) ");
 * - a zero-padded track number followed by a space ("03 Artist - Title"). A
 *   bare number is left alone: "808 State" and "50 Cent" are artists;
 * - a store's numeric id of six digits or more ("12345678_Title", as Beatport names its downloads).
 */
function stripLeadingNumbering(stem: string): string {
  const withoutId = stem.replace(/^\d{6,}\s+(?=\S)/, '')
  const punctuated = withoutId.match(/^\d{1,3}\s*(?:[.)]\s*|[-–—]\s+)(?=\S)/)
  if (punctuated) return withoutId.slice(punctuated[0].length)
  // Only when an artist and a title would still be left after it.
  const padded = withoutId.match(/^0\d{1,2}\s+(?=\S)/)
  if (padded && SEPARATOR.test(withoutId.slice(padded[0].length))) return withoutId.slice(padded[0].length)
  return withoutId
}

/** "[24-96]", "[FLAC]", "[320]": what a file is, not what the track is called. */
const TRAILING_FORMAT_NOTE = /\s*\[(?:\d{2,3}\s?[-/._ ]\s?\d{2,3}|\d{2,3}\s?k(?:hz|bps)?|\d{2}\s?bit|flac|wav|aiff?|mp3|320|lossless)\]\s*$/i

/**
 * "Artist - Title.ext" → { artists: ['Artist'], title: 'Title' }. Used only
 * when the file's own tags do not say (see audioTags.ts). Download stores
 * prefix track numbers or their own ids and join several artists with commas;
 * a name without " - " becomes the title as-is, because "Artist_Title" cannot
 * be told from a two-word title.
 */
export function guessTagsFromFileName(fileName: string): GuessedTags {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName
  const extension = extname(leaf)
  const raw = (extension ? leaf.slice(0, -extension.length) : leaf).replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  const stem = stripLeadingNumbering(raw).replace(TRAILING_FORMAT_NOTE, '').trim() || raw
  const separator = stem.match(SEPARATOR)
  if (!separator || separator.index === undefined) return { title: stem || 'Untitled', artists: [] }
  const artistPart = stem.slice(0, separator.index).trim()
  const title = stem.slice(separator.index + separator[0].length).trim()
  const artists = artistPart
    .split(/\s*(?:,|\bfeat\.?|\bft\.?|\bvs\.?)\s*/i)
    .map((name) => name.trim())
    .filter((name) => name !== '')
  if (title === '' || artists.length === 0) return { title: stem || 'Untitled', artists: [] }
  return { title, artists }
}
