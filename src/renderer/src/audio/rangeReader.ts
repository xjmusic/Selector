/**
 * Ranged reads of a record's audio file through the media protocol (`selector-media://audio/<id>`, served by
 * src/main/mediaResponse.ts), for the windowed WAV/AIFF decode (@dsp/pcmWindow, issue #16 step 4). Runs in the deck
 * worker: a dedicated worker fetches the privileged scheme like the page does.
 *
 * Each read is one request with a `Range: bytes=<first>-<last>` header (a CORS-safelisted header, so no preflight),
 * and its body is handed on piece by piece as the network service delivers it: nothing here holds more than the
 * piece in hand. A server that ignores Range (200 with the whole file) still gives the right bytes: everything
 * before the range is skipped and the request is cancelled once the range is through.
 */
import type { RangeRead, RangeReader } from '@dsp/pcmWindow'

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** Parses Content-Range: `bytes <first>-<last>/<size>` (206), or `bytes *` + `/<size>` (416). */
export function parseContentRange(header: string | null): { start: number; end: number; size: number } | { size: number } | null {
  if (!header) return null
  const whole = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim())
  if (whole) {
    const [start, end, size] = [Number(whole[1]), Number(whole[2]), Number(whole[3])]
    return Number.isSafeInteger(size) && start <= end && end < size ? { start, end, size } : null
  }
  const unsatisfied = /^bytes\s+\*\/(\d+)$/i.exec(header.trim())
  return unsatisfied && Number.isSafeInteger(Number(unsatisfied[1])) ? { size: Number(unsatisfied[1]) } : null
}

async function* nothing(): AsyncGenerator<Uint8Array> {}

/**
 * The bytes `[from, to)` of a body whose first byte is file byte `bodyStart`. Cancels the body when it stops early
 * (the range is through, or the consumer stopped), so the main process stops reading the file.
 */
async function* slice(body: ReadableStream<Uint8Array>, bodyStart: number, from: number, to: number): AsyncGenerator<Uint8Array> {
  const reader = body.getReader()
  let position = bodyStart
  let done = false
  try {
    while (position < to) {
      const next = await reader.read()
      if (next.done) {
        done = true
        return
      }
      const piece = next.value
      const pieceStart = position
      position += piece.length
      const a = Math.max(from, pieceStart)
      const b = Math.min(to, position)
      if (b > a) yield piece.subarray(a - pieceStart, b - pieceStart)
    }
  } finally {
    if (!done) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** A `RangeReader` over the file at `url` (a media-protocol URL). `signal` aborts every request it makes. */
export function httpRangeReader(url: string, options: { fetch?: Fetch; signal?: AbortSignal } = {}): RangeReader {
  const fetchFn: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  return {
    async read(offset: number, length: number): Promise<RangeRead> {
      const first = Math.max(0, Math.floor(offset))
      const last = first + Math.max(1, Math.floor(length)) - 1
      const response = await fetchFn(url, { headers: { Range: `bytes=${first}-${last}` }, ...(options.signal ? { signal: options.signal } : {}) })
      if (response.status === 416) {
        // Asked from the end of the file on: nothing to read. The size is in the header.
        const range = parseContentRange(response.headers.get('content-range'))
        await response.body?.cancel().catch(() => undefined)
        if (!range) throw new Error('The audio file could not be read by range (416 without a size)')
        return { size: range.size, pieces: nothing() }
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(response.status === 404 ? 'The audio file is not in the library' : `The audio file could not be read (status ${response.status})`)
      }
      let size: number
      let bodyStart: number
      if (response.status === 206) {
        const range = parseContentRange(response.headers.get('content-range'))
        if (!range || !('start' in range) || range.start > first) {
          await response.body?.cancel().catch(() => undefined)
          throw new Error(`The audio file was answered with the wrong range (${response.headers.get('content-range') ?? 'none'})`)
        }
        size = range.size
        bodyStart = range.start
      } else {
        // The whole file: its length is the file's size. A missing header is not a size (Number(null) is 0, which
        // would read as an empty file and fail as "not a WAV" with the real reason hidden).
        const length = response.headers.get('content-length')
        size = length === null || length.trim() === '' ? Number.NaN : Number(length)
        bodyStart = 0
        if (!Number.isSafeInteger(size) || size < 0) {
          await response.body?.cancel().catch(() => undefined)
          throw new Error('The audio file was served without its size')
        }
      }
      const to = Math.min(size, last + 1)
      if (!response.body || to <= first) {
        await response.body?.cancel().catch(() => undefined)
        return { size, pieces: nothing() }
      }
      return { size, pieces: slice(response.body, bodyStart, first, to) }
    },
  }
}
