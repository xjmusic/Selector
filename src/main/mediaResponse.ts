import { createReadStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeOf, imageTypeOf } from './store/audioFiles'

/** Inclusive byte range. */
export interface ByteRange {
  start: number
  end: number
}

/**
 * Parses a single-range HTTP Range header against a resource of `size` bytes.
 * - `null`            no (usable) Range header: serve the whole resource
 * - `'unsatisfiable'` syntactically valid but outside the resource: answer 416
 * Multi-range requests are served whole, which RFC 9110 permits. The unit is matched case-insensitively, as RFC 9110
 * says. The deck worker's windowed WAV/AIFF decode (issue #16, step 4) reads records only through this, a header
 * probe and then the window's bytes; src/main/mediaRange.test.ts checks its reader against `serveAudio`.
 */
export function parseRange(header: string | null, size: number): ByteRange | null | 'unsatisfiable' {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return null
  const [, first, last] = match
  if (first === '' && last === '') return null
  if (first === '') {
    // Suffix form: the final N bytes.
    const suffix = Number(last)
    if (suffix === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(first)
  if (!Number.isSafeInteger(start) || start >= size) return 'unsatisfiable'
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1)
  if (!Number.isSafeInteger(end) || end < start) return null
  return { start, end }
}

/** The part of LibraryStore the media protocol needs. */
export interface AudioLocator {
  audioPathOf(recordId: string): string | null
  /**
   * The same, looking at the disk first: for audio left where the DJ keeps it, whose drive may be gone or whose
   * file may have been written to. `version` is the `v` of the URL (the `audio.importedAt` the caller has). When
   * present it is used instead of `audioPathOf`.
   */
  openAudio?(recordId: string, version?: string): Promise<string | null>
  /** Cover art stored with the record; optional so a locator that only knows audio still serves audio. */
  artworkPathOf?(recordId: string): string | null
}

// The renderer is loaded from file:// (or the dev server), so every request to
// this scheme is cross-origin and needs CORS headers to be readable by fetch().
const BASE_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  // A record's audio can be replaced; never let Chromium serve the old file from cache.
  'Cache-Control': 'no-store',
}

const plain = (status: number, message: string, extra: Record<string, string> = {}): Response =>
  new Response(message, { status, headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...extra } })

/**
 * Answers `selector-media://art/<recordId>` with the cover art the import took
 * from the record's audio file. As with audio, the URL carries a record id and
 * nothing else; the file served is the one the library names for that record.
 */
async function serveArtwork(request: Request, recordId: string, library: AudioLocator): Promise<Response> {
  const filePath = library.artworkPathOf?.(recordId) ?? null
  const type = filePath ? imageTypeOf(filePath) : undefined
  if (!filePath || !type) return plain(404, 'No artwork for this record')
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat || !stat.isFile()) return plain(404, 'The artwork file is missing from the library')
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'Content-Type': type,
    'Content-Length': String(stat.size),
    // The bytes came out of a file the user supplied: they are an image of the type named here and nothing else.
    'X-Content-Type-Options': 'nosniff',
  }
  if (request.method === 'HEAD' || stat.size === 0) return new Response(null, { status: 200, headers })
  const body = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream<Uint8Array>
  return new Response(body, { status: 200, headers })
}

/**
 * Answers `selector-media://audio/<recordId>` (and hands `…://art/<recordId>`
 * to `serveArtwork`). The only thing taken from the URL is a record id, which
 * is looked up in the library; the path served is the one the library holds
 * for that record, so no URL can name a file.
 */
export async function serveAudio(request: Request, library: AudioLocator): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed', { Allow: 'GET, HEAD' })

  let recordId: string
  let host: string
  let version: string | undefined
  try {
    const url = new URL(request.url)
    const segments = url.pathname.split('/').filter((segment) => segment !== '')
    host = url.hostname
    if ((host !== 'audio' && host !== 'art') || segments.length !== 1) return plain(404, 'Not found')
    recordId = decodeURIComponent(segments[0])
    version = url.searchParams.get('v') ?? undefined
  } catch {
    return plain(400, 'Bad request')
  }
  if (host === 'art') return serveArtwork(request, recordId, library)

  const filePath = library.openAudio ? await library.openAudio(recordId, version) : library.audioPathOf(recordId)
  if (!filePath) return plain(404, 'No audio for this record, or its file cannot be read right now')
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat || !stat.isFile()) return plain(404, 'Audio file is missing from the library')

  const size = stat.size
  const range = parseRange(request.headers.get('range'), size)
  if (range === 'unsatisfiable') return plain(416, 'Range not satisfiable', { 'Content-Range': `bytes */${size}` })

  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  const length = size === 0 ? 0 : end - start + 1
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'Content-Type': contentTypeOf(filePath),
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    // The file is the user's own and may sit anywhere on disk: it is audio of the type named here and nothing else.
    'X-Content-Type-Options': 'nosniff',
  }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  const status = range ? 206 : 200
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers })

  const stream = createReadStream(filePath, { start, end })
  // Node's and the DOM's ReadableStream types differ only nominally.
  const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
  return new Response(body, { status, headers })
}
