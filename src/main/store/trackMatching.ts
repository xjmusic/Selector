import type { RemoteTrack, SelectorRecord } from '@shared/types'

/**
 * Folds case, accents and punctuation so "Beyoncé – Déjà Vu" and
 * "beyonce - deja vu" compare equal.
 */
export function normaliseText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export const normaliseIsrc = (isrc: string | undefined): string | undefined => {
  const cleaned = isrc?.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return cleaned ? cleaned : undefined
}

export const sourceKey = (provider: string, trackId: string): string => `${provider}\u0000${trackId}`

interface Described {
  title: string
  artists: string[]
}

/**
 * Every way a side's artist credit may be spelled, normalised: each name on
 * its own, plus all of them joined with "&". The joined form is what makes an
 * act with an ampersand in its name match itself across providers: YouTube
 * titles are split on "&" (["Above", "Beyond"], see youtubeTitle.splitArtists)
 * while Spotify reports the act as one artist ("Above & Beyond"), and neither
 * half equals the whole.
 */
function artistForms(artists: readonly string[]): Set<string> {
  const forms = new Set(artists.map(normaliseText).filter((name) => name !== ''))
  if (forms.size > 1) forms.add(normaliseText(artists.join(' & ')))
  return forms
}

/**
 * Same title and at least one artist in common (as a single name, or as the
 * whole credit, see `artistForms`). Providers disagree about how many artists
 * a track has (featured guests, remixers), so demanding identical artist lists
 * would duplicate records; demanding none in common, or accepting tracks with
 * no artist at all, would merge different songs that share a title.
 */
export function sameArtistAndTitle(a: Described, b: Described): boolean {
  const title = normaliseText(a.title)
  if (title === '' || title !== normaliseText(b.title)) return false
  const formsA = artistForms(a.artists)
  for (const form of artistForms(b.artists)) if (formsA.has(form)) return true
  return false
}

/**
 * Index over the library for README 7b matching. Lookup precedence: the exact
 * provider track, then ISRC, then artist + title.
 */
export class RecordMatcher {
  private readonly bySource = new Map<string, SelectorRecord>()
  private readonly byIsrc = new Map<string, SelectorRecord>()
  private readonly byTitle = new Map<string, SelectorRecord[]>()

  constructor(records: Iterable<SelectorRecord>) {
    for (const record of records) this.add(record)
  }

  add(record: SelectorRecord): void {
    for (const source of record.sources) this.bySource.set(sourceKey(source.provider, source.trackId), record)
    const isrc = normaliseIsrc(record.isrc)
    if (isrc && !this.byIsrc.has(isrc)) this.byIsrc.set(isrc, record)
    const title = normaliseText(record.title)
    if (title !== '') {
      const bucket = this.byTitle.get(title)
      if (!bucket) this.byTitle.set(title, [record])
      else if (!bucket.includes(record)) bucket.push(record)
    }
  }

  find(track: RemoteTrack): SelectorRecord | undefined {
    const exact = this.bySource.get(sourceKey(track.provider, track.trackId))
    if (exact) return exact
    const isrc = normaliseIsrc(track.isrc)
    const sameIsrc = isrc ? this.byIsrc.get(isrc) : undefined
    if (sameIsrc) return sameIsrc
    return this.byTitle.get(normaliseText(track.title))?.find((record) => sameArtistAndTitle(record, track))
  }
}
