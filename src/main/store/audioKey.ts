import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'

/** Bytes hashed at each end of the audio. */
const EDGE_BYTES = 256 * 1024
/** Boxes, chunks and metadata blocks walked before giving up on a file: far more than a real one has. */
const MAX_STEPS = 10_000

/** Reads up to `length` bytes at `position`; shorter at the end of the file. */
export type ReadAt = (position: number, length: number) => Promise<Uint8Array>

interface Span {
  start: number
  length: number
}

const ascii = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length))
const u32be = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const u32le = (b: Uint8Array, at: number): number => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const syncsafe = (b: Uint8Array, at: number): number => ((b[at] & 0x7f) << 21) | ((b[at + 1] & 0x7f) << 14) | ((b[at + 2] & 0x7f) << 7) | (b[at + 3] & 0x7f)

/** Offset of the first byte after any ID3v2 tags at the head of the file (some writers stack two). */
async function afterId3v2(read: ReadAt, size: number): Promise<number> {
  let at = 0
  for (let step = 0; step < 8; step++) {
    const head = await read(at, 10)
    if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') break
    const next = at + 10 + syncsafe(head, 6) + (head[5] & 0x10 ? 10 : 0)
    if (next <= at || next > size) break
    at = next
  }
  return at
}

/** Offset where the tags at the tail of the file begin (ID3v1, then APEv2 before it), or `size` if there are none. */
async function beforeTailTags(read: ReadAt, size: number, floor: number): Promise<number> {
  let end = size
  if (end - floor >= 128) {
    const tail = await read(end - 128, 3)
    if (tail.length === 3 && ascii(tail, 0, 3) === 'TAG') end -= 128
  }
  if (end - floor >= 32) {
    const footer = await read(end - 32, 32)
    if (footer.length === 32 && ascii(footer, 0, 8) === 'APETAGEX') {
      // The size counts the items and this footer; a header, when the flag says there is one, comes on top.
      const tagSize = u32le(footer, 12) + (u32le(footer, 20) & 0x80000000 ? 32 : 0)
      if (tagSize >= 32 && end - tagSize >= floor) end -= tagSize
    }
  }
  return end
}

/** RIFF (little-endian sizes) and AIFF (big-endian): the one chunk that holds the samples. */
async function chunkSpan(read: ReadAt, size: number, wanted: string, littleEndian: boolean): Promise<Span | null> {
  let at = 12
  for (let step = 0; step < MAX_STEPS && at + 8 <= size; step++) {
    const head = await read(at, 8)
    if (head.length < 8) return null
    const length = littleEndian ? u32le(head, 4) : u32be(head, 4)
    if (ascii(head, 0, 4) === wanted) return { start: at + 8, length: Math.min(length, size - at - 8) }
    at += 8 + length + (length % 2)
  }
  return null
}

async function flacSpan(read: ReadAt, size: number): Promise<Span | null> {
  let at = await afterId3v2(read, size)
  const magic = await read(at, 4)
  if (magic.length < 4 || ascii(magic, 0, 4) !== 'fLaC') return null
  at += 4
  for (let step = 0; step < MAX_STEPS; step++) {
    const head = await read(at, 4)
    if (head.length < 4) return null
    at += 4 + ((head[1] << 16) | (head[2] << 8) | head[3])
    if (at > size) return null
    if (head[0] & 0x80) return { start: at, length: size - at }
  }
  return null
}

/** Every `mdat` box at the top level of an MP4 file, in file order. Tags live in `moov`, wherever it sits. */
async function mdatSpans(read: ReadAt, size: number): Promise<Span[] | null> {
  const spans: Span[] = []
  let at = 0
  for (let step = 0; step < MAX_STEPS && at + 8 <= size; step++) {
    const head = await read(at, 16)
    if (head.length < 8) return null
    let boxSize = u32be(head, 0)
    let headerSize = 8
    if (boxSize === 1) {
      if (head.length < 16) return null
      boxSize = u32be(head, 8) * 2 ** 32 + u32be(head, 12)
      headerSize = 16
    } else if (boxSize === 0) boxSize = size - at
    if (boxSize < headerSize || at + boxSize > size) return null
    if (ascii(head, 4, 4) === 'mdat') spans.push({ start: at + headerSize, length: boxSize - headerSize })
    at += boxSize
  }
  return spans.length > 0 ? spans : null
}

/** Where the audio itself sits in the file, or null when the container is not one this can take apart. */
async function payloadSpans(read: ReadAt, size: number): Promise<Span[] | null> {
  const head = await read(0, 12)
  if (head.length < 12) return null
  const magic = ascii(head, 0, 4)
  if (magic === 'RIFF' && ascii(head, 8, 4) === 'WAVE') {
    const span = await chunkSpan(read, size, 'data', true)
    return span ? [span] : null
  }
  if (magic === 'FORM' && (ascii(head, 8, 4) === 'AIFF' || ascii(head, 8, 4) === 'AIFC')) {
    const span = await chunkSpan(read, size, 'SSND', false)
    return span ? [span] : null
  }
  if (ascii(head, 4, 4) === 'ftyp') return mdatSpans(read, size)
  // Ogg: a longer comment renumbers and re-checksums every page, so the bytes of the audio pages change with a
  // retag. Not taken apart here; the caller falls back to the whole-file key.
  if (magic === 'OggS') return null
  const start = await afterId3v2(read, size)
  const first = await read(start, 4)
  if (first.length === 4 && ascii(first, 0, 4) === 'fLaC') {
    const span = await flacSpan(read, size)
    return span ? [span] : null
  }
  // MPEG audio and ADTS: frames start with eleven or twelve set bits.
  if (first.length >= 2 && first[0] === 0xff && (first[1] & 0xe0) === 0xe0) {
    const end = await beforeTailTags(read, size, start)
    return end > start ? [{ start, length: end - start }] : null
  }
  return null
}

/**
 * Fingerprint of a file's audio with its tags left out: the length of the audio
 * plus a hash of its first and last 256 KiB. A file whose title was fixed in
 * Mp3tag, or that Serato wrote a cue into, keeps its key; a different recording
 * (or a new encode of the same one) gets another. Null when the container
 * cannot be taken apart (Ogg, anything unrecognised): the caller then has only
 * the whole-file content key to go by, and a retag reads as a changed file,
 * which errs on the side of the DJ checking again.
 */
export async function audioKeyFrom(read: ReadAt, size: number): Promise<string | null> {
  let spans: Span[] | null
  try {
    spans = await payloadSpans(read, size)
  } catch {
    return null
  }
  if (!spans) return null
  const total = spans.reduce((sum, span) => sum + span.length, 0)
  if (total <= 0) return null
  const hash = createHash('sha1')
  /** Bytes [from, from + length) of the audio, numbered as if the spans were laid end to end. */
  const feed = async (from: number, length: number): Promise<void> => {
    let skipped = 0
    for (const span of spans) {
      const lo = Math.max(from, skipped)
      const hi = Math.min(from + length, skipped + span.length)
      if (hi > lo) hash.update(await read(span.start + (lo - skipped), hi - lo))
      skipped += span.length
    }
  }
  if (total <= 2 * EDGE_BYTES) await feed(0, total)
  else {
    await feed(0, EDGE_BYTES)
    await feed(total - EDGE_BYTES, EDGE_BYTES)
  }
  return `a1:${total}:${hash.digest('hex')}`
}

export async function audioKeyOf(filePath: string): Promise<string | null> {
  let handle: fs.FileHandle
  try {
    handle = await fs.open(filePath, 'r')
  } catch {
    return null
  }
  try {
    const { size } = await handle.stat()
    const read: ReadAt = async (position, length) => {
      const want = Math.max(0, Math.min(length, size - position))
      const buffer = Buffer.alloc(want)
      let got = 0
      while (got < want) {
        const { bytesRead } = await handle.read(buffer, got, want - got, position + got)
        if (bytesRead <= 0) break
        got += bytesRead
      }
      return buffer.subarray(0, got)
    }
    return await audioKeyFrom(read, size)
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

/**
 * Identity of a file's content for spotting a file that is already in the
 * library: its size plus a hash of its first and last 256 KiB. Reading every
 * file whole would mean gigabytes before the first copy; size and name alone
 * miss a renamed copy and confuse two files that share a name. A retagged copy
 * has a different head and counts as a new file. Good enough to skip a copy;
 * never a reason to delete anything.
 */
export async function contentKeyOf(filePath: string, sizeBytes: number): Promise<string> {
  const hash = createHash('sha1')
  const handle = await fs.open(filePath, 'r')
  try {
    const readAt = async (position: number, length: number): Promise<void> => {
      const buffer = Buffer.alloc(length)
      let got = 0
      while (got < length) {
        const { bytesRead } = await handle.read(buffer, got, length - got, position + got)
        if (bytesRead <= 0) break
        got += bytesRead
      }
      hash.update(buffer.subarray(0, got))
    }
    if (sizeBytes <= 2 * EDGE_BYTES) await readAt(0, sizeBytes)
    else {
      await readAt(0, EDGE_BYTES)
      await readAt(sizeBytes - EDGE_BYTES, EDGE_BYTES)
    }
  } finally {
    await handle.close()
  }
  return `${sizeBytes}:${hash.digest('hex')}`
}

/** The same for bytes already in memory (tests). */
export const audioKeyOfBytes = (bytes: Uint8Array): Promise<string | null> =>
  audioKeyFrom(async (position, length) => bytes.subarray(Math.max(0, position), Math.max(0, Math.min(bytes.length, position + length))), bytes.length)
