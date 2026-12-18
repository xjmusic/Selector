/**
 * Embedded tags of an audio file, read without decoding it, and a sniff of what the file really is.
 *
 * Covers ID3v2.2/2.3/2.4 (at the start of a file and inside WAV `id3 ` / AIFF `ID3 ` chunks), ID3v1,
 * RIFF LIST/INFO, AIFF NAME/AUTH, FLAC (Vorbis comment + picture), Ogg Vorbis / Opus comments and MP4
 * `ilst` atoms. The format is decided by magic bytes, never by the file's extension.
 *
 * Dependency-free. Reads only the parts of the file that hold metadata (positional reads on one file handle),
 * and every length taken from the file is checked against a hard cap and against the file size before anything
 * is allocated or looped over, so a damaged or hostile file costs a bounded amount of time and memory and yields
 * `{}` at worst. Nothing here throws for bad content; only I/O errors on open propagate.
 */
import { open, type FileHandle } from 'node:fs/promises'
import type { SeratoHints } from '@shared/types'
import { SeratoCollector, seratoObjectOf } from './seratoTags'

export interface TagArtwork {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
  /** File extension without the dot. */
  extension: 'jpg' | 'png' | 'webp' | 'gif'
  data: Uint8Array
}

export interface AudioTags {
  title?: string
  artists?: string[]
  album?: string
  /** Tempo as tagged, only when it is a plausible number (40..250). */
  bpm?: number
  /** Key as tagged, verbatim ("Am", "8A", "F#m"…); parsed by core. */
  key?: string
  isrc?: string
  artwork?: TagArtwork
  /** Serato DJ's beat grid, hot cues and loops, when the file carries them (see seratoTags.ts). */
  serato?: SeratoHints
  /** Which containers contributed, for diagnostics: 'id3v2.3', 'flac', 'mp4', 'riff-info', 'ogg', 'id3v1'… */
  sources: string[]
}

// --- caps -------------------------------------------------------------------------------------
/** Read up front; enough for the tags of most files without artwork. */
const HEAD_BYTES = 64 * 1024
/** Largest metadata region (ID3v2 tag, moov atom, Vorbis comment packet) that is read at all. */
const MAX_TAG_BYTES = 24 * 1024 * 1024
const MAX_ARTWORK_BYTES = 12 * 1024 * 1024
const MAX_TEXT_CHARS = 500
const MAX_FRAMES = 2000
const MAX_CHUNKS = 256
const MAX_ATOM_DEPTH_ITEMS = 4000
const MAX_OGG_PAGES = 4000

const latin1 = new TextDecoder('latin1')
const utf8 = new TextDecoder('utf-8')
const utf16le = new TextDecoder('utf-16le')
const utf16be = new TextDecoder('utf-16be')

const ascii = (b: Uint8Array, at: number, n: number): string => (at >= 0 && at + n <= b.length ? latin1.decode(b.subarray(at, at + n)) : '')
const u32be = (b: Uint8Array, at: number): number => (at + 4 <= b.length ? ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0 : 0)
const u32le = (b: Uint8Array, at: number): number => (at + 4 <= b.length ? (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0 : 0)
const u24be = (b: Uint8Array, at: number): number => (at + 3 <= b.length ? (b[at] << 16) | (b[at + 1] << 8) | b[at + 2] : 0)
const syncsafe = (b: Uint8Array, at: number): number =>
  at + 4 <= b.length ? ((b[at] & 0x7f) << 21) | ((b[at + 1] & 0x7f) << 14) | ((b[at + 2] & 0x7f) << 7) | (b[at + 3] & 0x7f) : 0

function clean(text: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/\u0000+$/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS)
  return t === '' ? undefined : t
}

/** "A, B feat. C" / "A; B" / "A\0B" → names. A lone "/" inside a name ("AC/DC") is left alone. */
export function splitArtists(text: string): string[] {
  const out: string[] = []
  // No " x " separator: it reads as a collaboration in some scenes and as part of a name in others.
  for (const part of text.split(/\u0000|\s*;\s*|\s+\/\s+|\s*,\s+|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i)) {
    const name = clean(part)
    if (name && !out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name)
    if (out.length >= 20) break
  }
  return out
}

export function parseBpm(text: string | undefined): number | undefined {
  if (!text) return undefined
  const v = Number.parseFloat(text.replace(',', '.'))
  return Number.isFinite(v) && v >= 40 && v <= 250 ? Math.round(v * 100) / 100 : undefined
}

export function sniffImage(data: Uint8Array): Pick<TagArtwork, 'mime' | 'extension'> | null {
  if (data.length < 12) return null
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { mime: 'image/jpeg', extension: 'jpg' }
  if (data[0] === 0x89 && ascii(data, 1, 3) === 'PNG') return { mime: 'image/png', extension: 'png' }
  if (ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') return { mime: 'image/webp', extension: 'webp' }
  if (ascii(data, 0, 4) === 'GIF8') return { mime: 'image/gif', extension: 'gif' }
  return null
}

function artworkOf(data: Uint8Array): TagArtwork | undefined {
  if (data.length === 0 || data.length > MAX_ARTWORK_BYTES) return undefined
  const kind = sniffImage(data)
  // A copy: `data` is a view into a tag buffer that should be freed.
  return kind ? { ...kind, data: data.slice() } : undefined
}

/** Fills only what is still missing: earlier (richer) sources win. */
function merge(into: AudioTags, from: Partial<AudioTags>, source: string): void {
  let used = false
  const fill = <K extends 'title' | 'artists' | 'album' | 'bpm' | 'key' | 'isrc' | 'artwork' | 'serato'>(key: K): void => {
    const value = from[key]
    if (value === undefined || into[key] !== undefined) return
    if (Array.isArray(value) && value.length === 0) return
    into[key] = value
    used = true
  }
  fill('title')
  fill('artists')
  fill('album')
  fill('bpm')
  fill('key')
  fill('isrc')
  fill('artwork')
  fill('serato')
  if (used) into.sources.push(source)
}

// --- bounded file access -----------------------------------------------------------------------
/** Positional reads on something of known size. Short (possibly empty) at the end; never more than MAX_TAG_BYTES at once. */
interface Source {
  readonly size: number
  read(position: number, length: number): Promise<Uint8Array>
}

const wanted = (size: number, position: number, length: number): number =>
  !Number.isSafeInteger(position) || position < 0 || position >= size || !(length > 0) ? 0 : Math.min(length, size - position, MAX_TAG_BYTES)

function fileSource(handle: FileHandle, size: number): Source {
  return {
    size,
    async read(position, length) {
      const want = wanted(size, position, length)
      if (want === 0) return new Uint8Array(0)
      const buffer = new Uint8Array(want)
      let got = 0
      while (got < want) {
        const { bytesRead } = await handle.read(buffer, got, want - got, position + got)
        if (bytesRead <= 0) break
        got += bytesRead
      }
      return got === want ? buffer : buffer.subarray(0, got)
    },
  }
}

function memorySource(bytes: Uint8Array): Source {
  return {
    size: bytes.length,
    async read(position, length) {
      const want = wanted(bytes.length, position, length)
      return want === 0 ? new Uint8Array(0) : bytes.subarray(position, position + want)
    },
  }
}

// --- ID3v2 -----------------------------------------------------------------------------------
const V22: Record<string, string> = { TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TBP: 'TBPM', TKE: 'TKEY', TRC: 'TSRC', PIC: 'APIC', TXX: 'TXXX' }

function removeUnsync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length)
  let n = 0
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i]
    if (b[i] === 0xff && b[i + 1] === 0x00) i++
  }
  return out.subarray(0, n)
}

/** Decodes an encoded string and returns it with the offset just past its terminator. */
function id3String(b: Uint8Array, at: number, encoding: number, terminated: boolean): { text: string; next: number } {
  const wide = encoding === 1 || encoding === 2
  let end = b.length
  if (terminated) {
    end = at
    if (wide) while (end + 1 < b.length && !(b[end] === 0 && b[end + 1] === 0)) end += 2
    else while (end < b.length && b[end] !== 0) end++
    if (end > b.length) end = b.length
  }
  const bytes = b.subarray(at, Math.min(end, b.length))
  let text: string
  if (encoding === 1) {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) text = utf16be.decode(bytes.subarray(2))
    else if (bytes[0] === 0xff && bytes[1] === 0xfe) text = utf16le.decode(bytes.subarray(2))
    else text = utf16le.decode(bytes)
  } else if (encoding === 2) text = utf16be.decode(bytes)
  else if (encoding === 3) text = utf8.decode(bytes)
  else text = latin1.decode(bytes)
  return { text, next: Math.min(b.length, end + (terminated ? (wide ? 2 : 1) : 0)) }
}

const isFrameId = (b: Uint8Array, at: number, n: number): boolean => {
  if (at + n > b.length) return false
  for (let i = 0; i < n; i++) {
    const c = b[at + i]
    if (!((c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39))) return false
  }
  return true
}

/** Parses a complete ID3v2 tag (header included). Returns what it could read; never throws. */
export function parseId3v2(tag: Uint8Array): { tags: Partial<AudioTags>; version: string } | null {
  if (tag.length < 10 || ascii(tag, 0, 3) !== 'ID3') return null
  const major = tag[3]
  if (major < 2 || major > 4) return null
  const flags = tag[5]
  const declared = syncsafe(tag, 6)
  let body = tag.subarray(10, Math.min(tag.length, 10 + declared))
  if (major === 2 && flags & 0x40) return { tags: {}, version: '2.2' } // v2.2 "compression": never defined, skip the tag
  if (flags & 0x80 && major <= 3) body = removeUnsync(body)
  let at = 0
  if (major >= 3 && flags & 0x40) {
    // Extended header: v2.3 size excludes its own 4 bytes, v2.4 size is syncsafe and includes them.
    const size = major === 3 ? u32be(body, 0) + 4 : syncsafe(body, 0)
    if (size < 4 || size > body.length) return { tags: {}, version: `2.${major}` }
    at = size
  }
  const idLength = major === 2 ? 3 : 4
  const headerLength = major === 2 ? 6 : 10
  const out: Partial<AudioTags> = {}
  let otherPicture: TagArtwork | undefined
  const serato = new SeratoCollector()
  for (let count = 0; count < MAX_FRAMES && at + headerLength <= body.length; count++) {
    if (body[at] === 0 || !isFrameId(body, at, idLength)) break // padding or garbage: the frames are over
    let id = ascii(body, at, idLength)
    let size: number
    let formatFlags = 0
    if (major === 2) size = u24be(body, at + 3)
    else {
      size = major === 4 ? syncsafe(body, at + 4) : u32be(body, at + 4)
      formatFlags = body[at + 9]
      if (major === 4) {
        // Some writers (old iTunes) stored plain big-endian sizes in v2.4 tags. Trust whichever leads to a plausible next frame.
        const plain = u32be(body, at + 4)
        if (plain !== size) {
          const ok = (s: number): boolean => {
            const next = at + 10 + s
            return next === body.length || (next < body.length && (body[next] === 0 || isFrameId(body, next, 4)))
          }
          if (!ok(size) && ok(plain)) size = plain
        }
      }
    }
    const start = at + headerLength
    if (size <= 0 || start + size > body.length) break
    at = start + size
    if (major === 2) id = V22[id] ?? id
    let data = body.subarray(start, start + size)
    if (major === 4) {
      if (formatFlags & 0x0c) continue // compressed or encrypted
      if (formatFlags & 0x40) data = data.subarray(1) // grouping identity byte
      if (formatFlags & 0x01) data = data.subarray(4) // data length indicator
      if (formatFlags & 0x02 || flags & 0x80) data = removeUnsync(data)
    } else if (major === 3) {
      if (formatFlags & 0xc0) continue // compressed or encrypted
      if (formatFlags & 0x20) data = data.subarray(1)
    }
    if (data.length < 2) continue

    if (id === 'APIC') {
      if (out.artwork) continue
      const encoding = data[0]
      let p = 1
      if (major === 2) p += 3 // three-letter image format
      else p = id3String(data, p, 0, true).next // MIME type, always Latin-1
      const pictureType = data[p]
      p = id3String(data, p + 1, encoding, true).next // description
      if (p >= data.length) continue
      const art = artworkOf(data.subarray(p))
      if (!art) continue
      if (pictureType === 3) out.artwork = art
      else otherPicture ??= art
      continue
    }
    if (id === 'GEOB' || id === 'GEO') {
      // General object: MIME type (Latin-1), file name and description (in the frame's encoding), then the bytes.
      const encoding = data[0]
      if (encoding > 3) continue
      const mime = id3String(data, 1, 0, true)
      const fileName = id3String(data, mime.next, encoding, true)
      const description = id3String(data, fileName.next, encoding, true)
      const kind = seratoObjectOf(description.text)
      if (kind && description.text.toLowerCase().startsWith('serato') && description.next < data.length) serato.add(kind, data.subarray(description.next))
      continue
    }
    if (id[0] !== 'T') continue
    const encoding = data[0]
    if (encoding > 3) continue
    if (id === 'TXXX') {
      const description = id3String(data, 1, encoding, true)
      const name = description.text.trim().toUpperCase()
      const value = clean(id3String(data, description.next, encoding, false).text)
      if (!value) continue
      if ((name === 'INITIALKEY' || name === 'INITIAL KEY' || name === 'KEY') && !out.key) out.key = value
      else if ((name === 'BPM' || name === 'TEMPO') && out.bpm === undefined) out.bpm = parseBpm(value)
      else if (name === 'ISRC' && !out.isrc) out.isrc = value
      continue
    }
    const raw = id3String(data, 1, encoding, false).text
    const value = clean(raw.replace(/\u0000+/g, id === 'TPE1' ? ' ; ' : ' '))
    if (!value) continue
    if (id === 'TIT2') out.title ??= value
    else if (id === 'TPE1') out.artists ??= splitArtists(raw.replace(/\u0000+$/g, ''))
    else if (id === 'TALB') out.album ??= value
    else if (id === 'TBPM') out.bpm ??= parseBpm(value)
    else if (id === 'TKEY') out.key ??= value
    else if (id === 'TSRC') out.isrc ??= value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || undefined
  }
  out.artwork ??= otherPicture
  const seratoHints = serato.result()
  if (seratoHints) out.serato = seratoHints
  return { tags: out, version: `2.${major}` }
}

/** Reads the ID3v2 tag that starts at `position`, if one does. Returns the parsed tags and the offset of what follows it. */
async function readId3v2At(src: Source, position: number, head?: Uint8Array): Promise<{ tags: Partial<AudioTags>; version: string; end: number } | null> {
  const header = head && position === 0 ? head : await src.read(position, 10)
  if (header.length < 10 || ascii(header, 0, 3) !== 'ID3' || header[3] === 0xff || header[4] === 0xff) return null
  if ((header[6] | header[7] | header[8] | header[9]) & 0x80) return null
  const total = 10 + syncsafe(header, 6) + (header[5] & 0x10 ? 10 : 0)
  const end = position + total
  if (total > MAX_TAG_BYTES) return { tags: {}, version: `2.${header[3]}`, end }
  const tag = head && position === 0 && head.length >= total ? head.subarray(0, total) : await src.read(position, total)
  const parsed = parseId3v2(tag)
  return parsed ? { ...parsed, end } : null
}

export function parseId3v1(tail: Uint8Array): Partial<AudioTags> | null {
  if (tail.length < 128) return null
  const t = tail.subarray(tail.length - 128)
  if (ascii(t, 0, 3) !== 'TAG') return null
  const field = (at: number, n: number): string | undefined => clean(latin1.decode(t.subarray(at, at + n)))
  const artist = field(33, 30)
  return { title: field(3, 30), artists: artist ? splitArtists(artist) : undefined, album: field(63, 30) }
}

// --- Vorbis comments (FLAC, Ogg Vorbis, Opus) ---------------------------------------------------
export function parseFlacPicture(block: Uint8Array): TagArtwork | undefined {
  // type(4) mimeLen(4) mime descLen(4) desc width height depth colours (4 each) dataLen(4) data
  let p = 4
  const mimeLength = u32be(block, p)
  p += 4 + mimeLength
  if (mimeLength > 256 || p + 4 > block.length) return undefined
  const descriptionLength = u32be(block, p)
  p += 4 + descriptionLength + 16
  if (descriptionLength > 65536 || p + 4 > block.length) return undefined
  const dataLength = u32be(block, p)
  p += 4
  if (dataLength > MAX_ARTWORK_BYTES || p + dataLength > block.length) return undefined
  return artworkOf(block.subarray(p, p + dataLength))
}

function base64Bytes(text: string): Uint8Array | null {
  if (text.length > Math.ceil((MAX_ARTWORK_BYTES * 4) / 3) + 1024) return null
  try {
    return new Uint8Array(Buffer.from(text, 'base64'))
  } catch {
    return null
  }
}

export function parseVorbisComment(b: Uint8Array): Partial<AudioTags> {
  const out: Partial<AudioTags> = {}
  let p = 0
  const vendorLength = u32le(b, p)
  p += 4 + vendorLength
  if (p + 4 > b.length) return out
  const count = Math.min(u32le(b, p), MAX_FRAMES)
  p += 4
  const artists: string[] = []
  const serato = new SeratoCollector()
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const length = u32le(b, p)
    p += 4
    if (length > b.length - p) break
    const entry = b.subarray(p, p + length)
    p += length
    const eq = entry.indexOf(0x3d)
    if (eq <= 0 || eq > 64) continue
    const name = latin1.decode(entry.subarray(0, eq)).toUpperCase()
    if (name === 'METADATA_BLOCK_PICTURE') {
      if (out.artwork) continue
      const bytes = base64Bytes(latin1.decode(entry.subarray(eq + 1)))
      if (bytes) out.artwork = parseFlacPicture(bytes)
      continue
    }
    if (name.startsWith('SERATO_')) {
      const kind = seratoObjectOf(name)
      if (kind) serato.addEncoded(kind, latin1.decode(entry.subarray(eq + 1)))
      continue
    }
    if (length > 8192) continue
    const value = clean(utf8.decode(entry.subarray(eq + 1)))
    if (!value) continue
    if (name === 'TITLE') out.title ??= value
    else if (name === 'ARTIST') artists.push(...splitArtists(value))
    else if (name === 'ALBUM') out.album ??= value
    else if (name === 'BPM' || name === 'TEMPO' || name === 'TBPM') out.bpm ??= parseBpm(value)
    else if (name === 'INITIALKEY' || name === 'KEY' || name === 'INITIAL KEY') out.key ??= value
    else if (name === 'ISRC') out.isrc ??= value
  }
  if (artists.length) out.artists = [...new Set(artists)].slice(0, 20)
  const seratoHints = serato.result()
  if (seratoHints) out.serato = seratoHints
  return out
}

async function readFlac(src: Source, position: number, into: AudioTags): Promise<void> {
  let at = position + 4
  const found: Partial<AudioTags> = {}
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const header = await src.read(at, 4)
    if (header.length < 4) break
    const type = header[0] & 0x7f
    const length = u24be(header, 1)
    at += 4
    if (type === 4 && length <= MAX_TAG_BYTES) Object.assign(found, { ...parseVorbisComment(await src.read(at, length)), ...(found.artwork ? { artwork: found.artwork } : {}) })
    else if (type === 6 && !found.artwork && length <= MAX_ARTWORK_BYTES + 70000) {
      const block = await src.read(at, length)
      // Picture type 3 is the front cover; take the first usable picture otherwise.
      found.artwork = parseFlacPicture(block)
    }
    at += length
    if (header[0] & 0x80 || type === 127) break
  }
  merge(into, found, 'flac')
}

// --- RIFF/WAVE and AIFF ---------------------------------------------------------------------------
/** Text of unknown encoding (RIFF INFO, AIFF NAME/AUTH: nominally a system code page): UTF-8 when it decodes cleanly, else Latin-1. */
function textOf(bytes: Uint8Array): string {
  const text = utf8.decode(bytes)
  return text.includes('\ufffd') ? latin1.decode(bytes) : text
}

function parseRiffInfo(list: Uint8Array): Partial<AudioTags> {
  const out: Partial<AudioTags> = {}
  let p = 4 // past 'INFO'
  for (let i = 0; i < MAX_CHUNKS && p + 8 <= list.length; i++) {
    const id = ascii(list, p, 4)
    const size = u32le(list, p + 4)
    p += 8
    if (size > list.length - p) break
    const bytes = list.subarray(p, p + Math.min(size, 4096))
    const value = clean(textOf(bytes))
    p += size + (size & 1)
    if (!value) continue
    if (id === 'INAM') out.title ??= value
    else if (id === 'IART') out.artists ??= splitArtists(value)
    else if (id === 'IPRD') out.album ??= value
    else if (id === 'IBPM' || id === 'TBPM') out.bpm ??= parseBpm(value)
    else if (id === 'IKEY') out.key ??= value
    else if (id === 'ISRC') out.isrc ??= value
  }
  return out
}

async function readChunked(src: Source, into: AudioTags, kind: 'riff' | 'aiff'): Promise<void> {
  const size32 = kind === 'riff' ? u32le : u32be
  const native: Partial<AudioTags> = {}
  let at = 12
  for (let i = 0; i < MAX_CHUNKS && at + 8 <= src.size; i++) {
    const header = await src.read(at, 12)
    if (header.length < 8) break
    const id = ascii(header, 0, 4)
    const size = size32(header, 4)
    const body = at + 8
    if (id.toLowerCase() === 'id3 ') {
      const parsed = await readId3v2At(src, body)
      if (parsed) merge(into, parsed.tags, `${kind}-id3v${parsed.version}`)
    } else if (kind === 'riff' && id === 'LIST' && ascii(header, 8, 4) === 'INFO' && size <= 1024 * 1024) {
      merge(into, parseRiffInfo(await src.read(body, size)), 'riff-info')
    } else if (kind === 'aiff' && (id === 'NAME' || id === 'AUTH') && size <= 4096) {
      // Kept aside: the ID3 chunk usually comes last in the file and is the richer source.
      const value = clean(textOf(await src.read(body, size)))
      if (value) Object.assign(native, id === 'NAME' ? { title: value } : { artists: splitArtists(value) })
    }
    // Chunks are word-aligned. A size that runs past the end of the file ends the walk at the loop condition.
    at = body + size + (size & 1)
  }
  merge(into, native, 'aiff-text')
}

// --- MP4 / M4A ----------------------------------------------------------------------------------
interface Atom {
  type: string
  start: number
  end: number
}

/** Child atoms of [from, to) in `b`. Stops at the first atom whose size is impossible. */
function atoms(b: Uint8Array, from: number, to: number, budget: { left: number }): Atom[] {
  const out: Atom[] = []
  let p = from
  while (p + 8 <= to && budget.left-- > 0) {
    let size = u32be(b, p)
    let header = 8
    if (size === 1) {
      if (p + 16 > to || u32be(b, p + 8) !== 0) break
      size = u32be(b, p + 12)
      header = 16
    } else if (size === 0) size = to - p
    if (size < header || p + size > to) break
    out.push({ type: ascii(b, p + 4, 4), start: p + header, end: p + size })
    p += size
  }
  return out
}

export function parseMoov(moov: Uint8Array): Partial<AudioTags> {
  const out: Partial<AudioTags> = {}
  const budget = { left: MAX_ATOM_DEPTH_ITEMS }
  const child = (parent: { start: number; end: number }, type: string): Atom | undefined => atoms(moov, parent.start, parent.end, budget).find((a) => a.type === type)
  const udta = child({ start: 0, end: moov.length }, 'udta')
  if (!udta) return out
  const meta = child(udta, 'meta')
  if (!meta) return out
  // ISO 'meta' is a full box (4 bytes of version/flags before its children); QuickTime's is not. Try both.
  const ilst = child({ start: meta.start + 4, end: meta.end }, 'ilst') ?? child(meta, 'ilst')
  if (!ilst) return out
  const payload = (item: Atom): { type: number; data: Uint8Array } | null => {
    const data = atoms(moov, item.start, item.end, budget).find((a) => a.type === 'data')
    if (!data || data.end - data.start < 8) return null
    return { type: u32be(moov, data.start) & 0xffffff, data: moov.subarray(data.start + 8, data.end) }
  }
  const text = (item: Atom): string | undefined => {
    const p = payload(item)
    if (!p || p.data.length > 8192) return undefined
    return clean(p.type === 2 ? utf16be.decode(p.data) : utf8.decode(p.data))
  }
  const serato = new SeratoCollector()
  for (const item of atoms(moov, ilst.start, ilst.end, budget)) {
    switch (item.type) {
      case '\u00a9nam': out.title ??= text(item); break
      case '\u00a9ART': { const v = text(item); if (v && !out.artists) out.artists = splitArtists(v); break }
      case '\u00a9alb': out.album ??= text(item); break
      case 'tmpo': { const p = payload(item); if (p && p.data.length >= 2 && out.bpm === undefined) out.bpm = parseBpm(String((p.data[0] << 8) | p.data[1])); break }
      case 'covr': { const p = payload(item); if (p && !out.artwork) out.artwork = artworkOf(p.data); break }
      case '----': {
        // Free-form: 'mean' (com.apple.iTunes), 'name' (the field), 'data'.
        const name = atoms(moov, item.start, item.end, budget).find((a) => a.type === 'name')
        if (!name) break
        const field = latin1.decode(moov.subarray(name.start + 4, Math.min(name.end, name.start + 4 + 64))).toUpperCase()
        const mean = atoms(moov, item.start, item.end, budget).find((a) => a.type === 'mean')
        if (mean && latin1.decode(moov.subarray(mean.start + 4, Math.min(mean.end, mean.start + 4 + 64))).toLowerCase() === 'com.serato.dj') {
          const kind = seratoObjectOf(field)
          const p = payload(item)
          if (kind && p) serato.addEncoded(kind, latin1.decode(p.data))
          break
        }
        const value = text(item)
        if (!value) break
        if (field === 'INITIALKEY' || field === 'KEY' || field === 'INITIAL KEY') out.key ??= value
        else if (field === 'ISRC') out.isrc ??= value
        else if (field === 'BPM' && out.bpm === undefined) out.bpm = parseBpm(value)
        break
      }
    }
  }
  const seratoHints = serato.result()
  if (seratoHints) out.serato = seratoHints
  return out
}

/** Reads the `moov` atom (wherever it sits among the top-level atoms), or null when there is none of a sane size. */
async function readMoov(src: Source): Promise<Uint8Array | null> {
  let at = 0
  for (let i = 0; i < MAX_CHUNKS && at + 8 <= src.size; i++) {
    const header = await src.read(at, 16)
    if (header.length < 8) break
    let size = u32be(header, 0)
    let headerLength = 8
    if (size === 1) {
      // 64-bit size: anything that does not fit in 2^53 is not a real file.
      const high = u32be(header, 8)
      if (header.length < 16 || high > 0x1fffff) break
      size = high * 2 ** 32 + u32be(header, 12)
      headerLength = 16
    } else if (size === 0) size = src.size - at
    if (size < headerLength) break
    if (ascii(header, 4, 4) === 'moov') {
      const length = size - headerLength
      return length <= MAX_TAG_BYTES ? src.read(at + headerLength, length) : null
    }
    at += size
  }
  return null
}

async function readMp4(src: Source, into: AudioTags): Promise<void> {
  const moov = await readMoov(src)
  if (moov) merge(into, parseMoov(moov), 'mp4')
}

/**
 * Fourcc of the first audio track's sample entry ('mp4a' for AAC, 'alac' for Apple Lossless…), or undefined.
 * moov.trak.mdia.(hdlr | minf.stbl.stsd): the handler says whether the track is sound, the stsd names its codec.
 */
export function audioCodecOfMoov(moov: Uint8Array): string | undefined {
  const budget = { left: MAX_ATOM_DEPTH_ITEMS }
  const children = (parent: { start: number; end: number }): Atom[] => atoms(moov, parent.start, parent.end, budget)
  let fallback: string | undefined
  for (const trak of children({ start: 0, end: moov.length })) {
    if (trak.type !== 'trak') continue
    const mdia = children(trak).find((a) => a.type === 'mdia')
    if (!mdia) continue
    const inMdia = children(mdia)
    const hdlr = inMdia.find((a) => a.type === 'hdlr')
    const minf = inMdia.find((a) => a.type === 'minf')
    const stbl = minf && children(minf).find((a) => a.type === 'stbl')
    const stsd = stbl && children(stbl).find((a) => a.type === 'stsd')
    // stsd: version/flags (4), entry count (4), then the first entry: size (4), fourcc (4).
    if (!stsd || stsd.end - stsd.start < 16) continue
    const codec = ascii(moov, stsd.start + 12, 4)
    if (!/^[\x20-\x7e]{4}$/.test(codec)) continue
    // hdlr: version/flags (4), pre_defined (4), handler type (4).
    if (hdlr && ascii(moov, hdlr.start + 8, 4) === 'soun') return codec
    fallback ??= codec
  }
  return fallback
}

// --- Ogg ----------------------------------------------------------------------------------------
async function readOgg(src: Source, into: AudioTags): Promise<void> {
  // The comment header is the second packet of the stream. Packets are rebuilt from page segments (lacing).
  let at = 0
  let packet: Uint8Array[] = []
  let packetBytes = 0
  let packetIndex = 0
  let serial: number | null = null
  for (let page = 0; page < MAX_OGG_PAGES; page++) {
    const header = await src.read(at, 27 + 255)
    if (header.length < 27 || ascii(header, 0, 4) !== 'OggS') return
    const segments = header[26]
    if (header.length < 27 + segments) return
    const pageSerial = u32le(header, 14)
    let bodyLength = 0
    for (let s = 0; s < segments; s++) bodyLength += header[27 + s]
    const bodyAt = at + 27 + segments
    at = bodyAt + bodyLength
    serial ??= pageSerial
    if (pageSerial !== serial) continue // another multiplexed stream
    const body = await src.read(bodyAt, bodyLength)
    if (body.length < bodyLength) return
    let p = 0
    for (let s = 0; s < segments; s++) {
      const lace = header[27 + s]
      if (packetIndex === 1) {
        packetBytes += lace
        if (packetBytes > MAX_TAG_BYTES) return
        packet.push(body.subarray(p, p + lace))
      }
      p += lace
      if (lace < 255) {
        if (packetIndex === 1) {
          const whole = new Uint8Array(packetBytes)
          let o = 0
          for (const part of packet) { whole.set(part, o); o += part.length }
          if (ascii(whole, 1, 6) === 'vorbis' && whole[0] === 3) merge(into, parseVorbisComment(whole.subarray(7)), 'ogg-vorbis')
          else if (ascii(whole, 0, 8) === 'OpusTags') merge(into, parseVorbisComment(whole.subarray(8)), 'ogg-opus')
          else if (whole[0] === 0x84 || ascii(whole, 0, 4) === '\u0004\u0000\u0000\u0000') { /* Ogg FLAC comment: not handled */ }
          return
        }
        packetIndex++
        packet = []
        packetBytes = 0
      }
    }
  }
}

// --- entry point --------------------------------------------------------------------------------
async function readTags(src: Source): Promise<AudioTags> {
  const tags: AudioTags = { sources: [] }
  try {
    const head = await src.read(0, HEAD_BYTES)
    let at = 0
    const id3 = await readId3v2At(src, 0, head)
    if (id3) {
      merge(tags, id3.tags, `id3v${id3.version}`)
      at = id3.end
    }
    const magic = at === 0 ? head : await src.read(at, 12)
    if (ascii(magic, 0, 4) === 'fLaC') await readFlac(src, at, tags)
    else if (at === 0 && ascii(magic, 0, 4) === 'RIFF' && ascii(magic, 8, 4) === 'WAVE') await readChunked(src, tags, 'riff')
    else if (at === 0 && ascii(magic, 0, 4) === 'FORM' && ascii(magic, 8, 3) === 'AIF') await readChunked(src, tags, 'aiff')
    else if (at === 0 && ascii(magic, 4, 4) === 'ftyp') await readMp4(src, tags)
    else if (at === 0 && ascii(magic, 0, 4) === 'OggS') await readOgg(src, tags)
    // ID3v1 at the very end fills whatever is still missing (MP3 and raw AAC only carry it, but it is harmless to look).
    if (src.size >= 128 && (!tags.title || !tags.artists || !tags.album)) {
      const v1 = parseId3v1(await src.read(src.size - 128, 128))
      if (v1) merge(tags, v1, 'id3v1')
    }
  } catch {
    // A parser bug or an unreadable region must not cost the import: keep what was read so far.
  }
  return tags
}

/** Embedded tags of the audio file at `filePath`. Content problems yield fewer (or no) fields, never an exception. */
export async function readAudioTags(filePath: string): Promise<AudioTags> {
  const handle = await open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    return await readTags(fileSource(handle, size))
  } finally {
    await handle.close()
  }
}

/** The same for a file already in memory. Never throws. */
export function readAudioTagsOfBytes(bytes: Uint8Array): Promise<AudioTags> {
  return readTags(memorySource(bytes))
}

// --- what a file really is ------------------------------------------------------------------------
export type AudioContainer = 'mp3' | 'aac' | 'wav' | 'aiff' | 'flac' | 'mp4' | 'ogg'

export interface AudioSniff {
  /** The container recognised from the file's own bytes; null when it is none the app can play. */
  container: AudioContainer | null
  /** MP4 only: fourcc of the audio sample entry, e.g. 'mp4a' or 'alac'. */
  codec?: string
}

const MPEG_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MPEG_BITRATES_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]
const MPEG_BITRATES_V1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448]
const MPEG_BITRATES_V2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256]
const MPEG_BITRATES_V2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const MPEG_RATES = [44100, 48000, 32000]

/** Length in bytes of the MPEG audio or ADTS frame whose header starts at `at`; 0 when those four bytes are no frame header. */
function frameLengthAt(b: Uint8Array, at: number): { length: number; kind: 'mp3' | 'aac' } | null {
  if (at + 6 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return null
  const version = (b[at + 1] >> 3) & 3 // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (b[at + 1] >> 1) & 3 // 1 = Layer III, 2 = Layer II, 3 = Layer I
  if (layer === 0) {
    // ADTS (raw AAC): twelve sync bits, layer always 00. The frame length is 13 bits across bytes 3..5.
    if ((b[at + 1] & 0xf0) !== 0xf0) return null
    const length = ((b[at + 3] & 3) << 11) | (b[at + 4] << 3) | (b[at + 5] >> 5)
    return length >= 7 ? { length, kind: 'aac' } : null
  }
  if (version === 1) return null
  const bitrateIndex = b[at + 2] >> 4
  const rateIndex = (b[at + 2] >> 2) & 3
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const padding = (b[at + 2] >> 1) & 1
  const v1 = version === 3
  const rate = MPEG_RATES[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const table = v1 ? (layer === 1 ? MPEG_BITRATES_V1_L3 : layer === 2 ? MPEG_BITRATES_V1_L2 : MPEG_BITRATES_V1_L1) : layer === 3 ? MPEG_BITRATES_V2_L1 : MPEG_BITRATES_V2_L23
  const bitrate = table[bitrateIndex] * 1000
  const length = layer === 3 ? (Math.floor((12 * bitrate) / rate) + padding) * 4 : Math.floor(((layer === 1 && !v1 ? 72 : 144) * bitrate) / rate) + padding
  return length > 4 ? { length, kind: 'mp3' } : null
}

/**
 * Whether `b` holds a run of MPEG audio (or ADTS) frames: a plausible header that is followed, exactly one frame
 * later, by another. One header alone proves nothing (0xFF 0xFB turns up in any binary); two in step is what a
 * decoder would lock on to. Text never matches: valid UTF-8 and ASCII contain no 0xFF.
 */
export function findFrames(b: Uint8Array): 'mp3' | 'aac' | null {
  for (let at = 0; at + 6 <= b.length; at++) {
    if (b[at] !== 0xff) continue
    const first = frameLengthAt(b, at)
    if (!first) continue
    const next = at + first.length
    // A single frame that runs to the very end of what was read is accepted only if it started the buffer.
    if (next + 6 > b.length) {
      if (at === 0 && next >= b.length) return first.kind
      continue
    }
    const second = frameLengthAt(b, next)
    if (second && second.kind === first.kind) return first.kind
  }
  return null
}

/**
 * What the file at `filePath` really is, from its own bytes. Used at import to turn away what cannot be played
 * (a download that is really an HTML error page, Apple Lossless in an .m4a) before it becomes a record.
 * Reads at most 2 x 64 KiB plus, for MP4, the moov atom. Content problems yield `{ container: null }`; only a
 * failure to open the file throws.
 */
async function sniff(src: Source): Promise<AudioSniff> {
  try {
    const head = await src.read(0, HEAD_BYTES)
    if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return { container: 'wav' }
    // RF64 is the 64-bit form of WAVE that long broadcast recordings use.
    if (ascii(head, 0, 4) === 'RF64' && ascii(head, 8, 4) === 'WAVE') return { container: 'wav' }
    if (ascii(head, 0, 4) === 'FORM' && ascii(head, 8, 3) === 'AIF') return { container: 'aiff' }
    if (ascii(head, 0, 4) === 'OggS') return { container: 'ogg' }
    if (ascii(head, 4, 4) === 'ftyp') {
      const moov = await readMoov(src)
      const codec = moov ? audioCodecOfMoov(moov) : undefined
      return { container: 'mp4', ...(codec ? { codec } : {}) }
    }
    // FLAC and MPEG audio may sit behind an ID3v2 tag (and, rarely, a second one).
    let at = 0
    for (let i = 0; i < 4; i++) {
      const header = at === 0 ? head : await src.read(at, 10)
      if (header.length < 10 || ascii(header, 0, 3) !== 'ID3' || (header[6] | header[7] | header[8] | header[9]) & 0x80) break
      at += 10 + syncsafe(header, 6) + (header[5] & 0x10 ? 10 : 0)
    }
    const body = at === 0 ? head : await src.read(at, HEAD_BYTES)
    if (ascii(body, 0, 4) === 'fLaC') return { container: 'flac' }
    return { container: findFrames(body) }
  } catch {
    return { container: null }
  }
}

export async function sniffAudio(filePath: string): Promise<AudioSniff> {
  const handle = await open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    return await sniff(fileSource(handle, size))
  } finally {
    await handle.close()
  }
}

/** The same for a file already in memory. Never throws. */
export function sniffAudioOfBytes(bytes: Uint8Array): Promise<AudioSniff> {
  return sniff(memorySource(bytes))
}
