/**
 * YouTube has no structured artist/title for a video, only a free-text title
 * and the uploading channel. Music uploads overwhelmingly follow
 * "Artist - Title (decoration)", and auto-generated "Artist - Topic" channels
 * carry the bare track title. This module turns those into artist + title.
 */

export interface ParsedVideoTitle {
  title: string
  artists: string[]
}

/**
 * Words that describe the *video* rather than the recording. A bracket whose
 * words are all in this set is decoration and is dropped: "(Official Video)",
 * "[HD]", "(Official Lyric Video)". Anything else is part of the track's
 * identity and stays: "(Original Mix)", "(Extended Mix)", "(feat. X)",
 * "(Someone Remix)", "(Live)".
 */
const VIDEO_WORDS = new Set([
  'official', 'music', 'video', 'audio', 'lyric', 'lyrics', 'visualizer', 'visualiser', 'videoclip', 'clip',
  'officiel', 'oficial', 'hd', 'hq', 'uhd', '4k', '1080p', '720p', 'mv', 'out', 'now', 'free', 'download', 'dl',
  'premiere', 'full', 'stream', 'high', 'quality', 'with', 'new', 'exclusive',
])

const isVideoDecoration = (inner: string): boolean => {
  const words = inner.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '')
  return words.length > 0 && words.every((word) => VIDEO_WORDS.has(word))
}

const tidy = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|:]+|[\s\-–—|:]+$/g, '')
    .trim()

/** Removes "(Official Video)"-style brackets and unwraps a fully quoted title. */
export function stripVideoDecoration(title: string): string {
  const stripped = title.replace(/[([{]([^()[\]{}]*)[)\]}]/g, (whole, inner: string) => (isVideoDecoration(inner) ? ' ' : whole))
  const cleaned = tidy(stripped)
  const quoted = cleaned.match(/^["“'‘](.+)["”'’]$/)
  return quoted?.[1] ? tidy(quoted[1]) : cleaned
}

/** "Artist - Topic" channels are YouTube's auto-generated per-artist channels. */
const TOPIC_SUFFIX = /\s+-\s+Topic$/i

export const channelAsArtist = (channel: string | undefined): string | undefined => {
  const name = channel?.replace(TOPIC_SUFFIX, '').trim()
  return name ? name : undefined
}

/**
 * Splits a credit such as "A, B & C feat. D" into names. `&` is split too:
 * collaborations ("CamelPhat & Elderbrook") are far more common than acts
 * with an ampersand in their name. Such an act ("Above & Beyond") comes out as
 * two names; record matching still recognises it, because it also compares
 * the names joined back together (trackMatching.sameArtistAndTitle).
 */
export function splitArtists(credit: string): string[] {
  return credit
    .split(/\s*,\s*|\s+&\s+|\s+x\s+|\s+(?:vs\.?|feat\.?|ft\.?|featuring)\s+/i)
    .map((name) => tidy(name))
    .filter((name) => name !== '')
}

const SEPARATOR = /\s+[-–—]\s+/

export function parseVideoTitle(videoTitle: string, channelTitle?: string): ParsedVideoTitle {
  const cleaned = stripVideoDecoration(videoTitle)
  const channelArtist = channelAsArtist(channelTitle)

  // On a Topic channel the title is the track title verbatim, even when it contains " - " ("Song - Radio Edit").
  if (channelTitle !== undefined && TOPIC_SUFFIX.test(channelTitle) && channelArtist) {
    return { title: cleaned || videoTitle.trim(), artists: [channelArtist] }
  }

  // "Artist - Title | Label" / "Artist - Title | Live at …": the tail after a pipe is never part of the title.
  const beforePipe = cleaned.split(/\s+\|\s+/)[0] ?? cleaned
  const candidate = SEPARATOR.test(beforePipe) ? beforePipe : cleaned

  const separator = candidate.match(SEPARATOR)
  if (separator && separator.index !== undefined && separator.index > 0) {
    const artists = splitArtists(candidate.slice(0, separator.index))
    const quotedTitle = tidy(candidate.slice(separator.index + separator[0].length))
    const title = quotedTitle.match(/^["“](.+)["”]$/)?.[1] ?? quotedTitle
    if (artists.length > 0 && title !== '') return { title: tidy(title), artists }
  }

  return { title: cleaned || videoTitle.trim() || 'Untitled', artists: channelArtist ? [channelArtist] : [] }
}
