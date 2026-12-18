/**
 * Serato DJ's tag objects, built byte by byte for tests and for generated fixture files.
 * The layouts are the ones seratoTags.ts reads (see its header for where they come from).
 */
type Part = Uint8Array | number[] | string

export const bytesOf = (...parts: Part[]): Uint8Array => {
  const arrays = parts.map((part) => (typeof part === 'string' ? new TextEncoder().encode(part) : part instanceof Uint8Array ? part : Uint8Array.from(part)))
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0))
  let at = 0
  for (const a of arrays) {
    out.set(a, at)
    at += a.length
  }
  return out
}
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const float32 = (value: number): number[] => {
  const view = new DataView(new ArrayBuffer(4))
  view.setFloat32(0, value, false)
  return [...new Uint8Array(view.buffer)]
}

export interface FixtureCue {
  index: number
  ms: number
  name?: string
}
export interface FixtureLoop {
  index: number
  startMs: number
  endMs: number
  name?: string
}

/** "Serato BeatGrid": markers before the last carry a beat count, the last one the tempo. */
export function seratoBeatGrid(last: { sec: number; bpm: number }, earlier: { sec: number; beats: number }[] = []): Uint8Array {
  return bytesOf([1, 0], be32(earlier.length + 1), ...earlier.map((m) => [...float32(m.sec), ...be32(m.beats)]), float32(last.sec), float32(last.bpm), [0])
}

const entry = (type: string, data: Uint8Array): Uint8Array => bytesOf(type, [0], be32(data.length), data)

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Serato's base64: lines of 72 characters, no padding. Written out here so the builders also run in the app window. */
function seratoBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i
    const n = (bytes[i] << 16) | ((left > 1 ? bytes[i + 1] : 0) << 8) | (left > 2 ? bytes[i + 2] : 0)
    out += BASE64[n >> 18] + BASE64[(n >> 12) & 63] + (left > 1 ? BASE64[(n >> 6) & 63] : '') + (left > 2 ? BASE64[n & 63] : '')
  }
  return out.replace(/(.{72})/g, '$1\n')
}

/** "Serato Markers2" as Serato DJ Pro writes it: a track colour, the cues and loops, the BPM lock, zero padding. */
export function seratoMarkers2(cues: FixtureCue[], loops: FixtureLoop[] = [], padTo = 470): Uint8Array {
  const inner = bytesOf(
    [1, 1],
    entry('COLOR', bytesOf([0, 0xff, 0xff, 0xff])),
    ...cues.map((cue) => entry('CUE', bytesOf([0, cue.index], be32(cue.ms), [0, 0xcc, 0x00, 0x00, 0, 0], cue.name ?? '', [0]))),
    ...loops.map((loop) => entry('LOOP', bytesOf([0, loop.index], be32(loop.startMs), be32(loop.endMs), [0xff, 0xff, 0xff, 0xff, 0, 0x27, 0xaa, 0xe1, 0, 0], loop.name ?? '', [0]))),
    entry('BPMLOCK', bytesOf([0])),
    [0],
  )
  const body = bytesOf([1, 1], seratoBase64(inner))
  return body.length >= padTo ? body : bytesOf(body, new Uint8Array(padTo - body.length))
}

/** "Serato Autotags": BPM, auto gain and gain as text. */
export const seratoAutotags = (bpm: number): Uint8Array => bytesOf([1, 1], bpm.toFixed(2), [0], '-3.257', [0], '0.000', [0])

/** The data of an ID3 `GEOB` frame that carries a Serato object. */
export const seratoGeob = (description: string, payload: Uint8Array): Uint8Array => bytesOf([0], 'application/octet-stream', [0], [0], description, [0], payload)

/** The FLAC / MP4 form: base64 of the MIME type, an empty name, the description and the payload. */
export const seratoEncoded = (description: string, payload: Uint8Array): string => seratoBase64(bytesOf('application/octet-stream', [0, 0], description, [0], payload))

/**
 * A WAV file with an `id3 ` chunk appended that holds the given Serato objects, the way Serato DJ tags a WAV:
 * `objects` maps a description ("Serato BeatGrid", "Serato Markers2") to its payload.
 */
export function wavWithSerato(wav: Uint8Array, objects: Record<string, Uint8Array>): Uint8Array {
  const frames = bytesOf(
    ...Object.entries(objects).map(([description, payload]) => {
      const body = seratoGeob(description, payload)
      return bytesOf('GEOB', be32(body.length), [0, 0], body)
    }),
  )
  const size = frames.length
  const id3 = bytesOf('ID3', [3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f], frames)
  const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
  const out = bytesOf(wav, wav.length & 1 ? [0] : [], 'id3 ', le32(id3.length), id3, id3.length & 1 ? [0] : [])
  out.set(le32(out.length - 8), 4)
  return out
}
