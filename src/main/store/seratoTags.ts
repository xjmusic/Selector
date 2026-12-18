/**
 * What Serato DJ stores inside an audio file: its beat grid, hot cues and saved loops.
 *
 * Serato writes binary objects into the file's tags:
 * - ID3v2 (MP3, and the ID3 chunk of AIFF and WAV): `GEOB` frames described "Serato BeatGrid",
 *   "Serato Markers2" and "Serato Autotags".
 * - FLAC: Vorbis comments `SERATO_BEATGRID`, `SERATO_MARKERS_V2`, `SERATO_AUTOGAIN`, each the base64 of
 *   `application/octet-stream\0\0<description>\0<payload>`.
 * - MP4: free-form atoms of mean `com.serato.dj` named `beatgrid`, `markersv2`, `autgain`, encoded as in FLAC.
 *
 * The layouts are not published by Serato; they are known from the community's reverse engineering
 * (the "serato-tags" notes by Jan Holthuis, also used by Mixxx). Everything here is therefore tolerant:
 * a payload that does not parse yields nothing, never an exception, and every count is capped.
 *
 * Dependency-free apart from `Buffer` for base64.
 */
import type { SeratoCue, SeratoHints, SeratoLoop } from '@shared/types'

const MAX_ENTRIES = 256
const MAX_GRID_MARKERS = 4096
const MAX_NAME_CHARS = 64
/** Longest record a position may point into, seconds (a day): beyond it the value is damage. */
const MAX_SEC = 24 * 3600
const MIN_BPM = 20
const MAX_BPM = 999

const latin1 = new TextDecoder('latin1')
const utf8 = new TextDecoder('utf-8')
const u32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const f32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset + at, 4).getFloat32(0, false)
const plausibleBpm = (bpm: number): boolean => Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM
const plausibleSec = (sec: number): boolean => Number.isFinite(sec) && sec >= -60 && sec <= MAX_SEC

export type SeratoObject = 'beatgrid' | 'markers2' | 'autotags'

/** Which Serato object a GEOB description, Vorbis comment name or MP4 free-form name stands for. */
export function seratoObjectOf(name: string): SeratoObject | undefined {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (key === 'seratobeatgrid' || key === 'beatgrid') return 'beatgrid'
  if (key === 'seratomarkers2' || key === 'seratomarkersv2' || key === 'markersv2') return 'markers2'
  if (key === 'seratoautotags' || key === 'seratoautogain' || key === 'autgain' || key === 'autotags') return 'autotags'
  return undefined
}

export interface SeratoGrid {
  bpm: number
  /** Position of the last (tempo-carrying) marker, seconds. */
  beatSec: number
  markers: number
}

/**
 * "Serato BeatGrid": 2 header bytes, a 32-bit marker count, then for every marker but the last a position
 * (float seconds) and the number of beats to the next marker, and for the last one a position and a BPM.
 */
export function parseSeratoBeatGrid(b: Uint8Array): SeratoGrid | undefined {
  if (b.length < 6 + 8) return undefined
  const count = u32(b, 2)
  if (count < 1 || count > MAX_GRID_MARKERS || 6 + count * 8 > b.length) return undefined
  const last = 6 + (count - 1) * 8
  const beatSec = f32(b, last)
  const bpm = f32(b, last + 4)
  if (!plausibleBpm(bpm) || !plausibleSec(beatSec)) return undefined
  return { bpm, beatSec, markers: count }
}

/** Serato leaves base64 without padding, broken into lines, and sometimes one character over a whole group. */
function base64Loose(text: string): Uint8Array {
  let clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  if (clean.length % 4 === 1) clean += 'A'
  return new Uint8Array(Buffer.from(clean, 'base64'))
}

function cString(b: Uint8Array, at: number, max: number): { text: string; next: number } | undefined {
  let end = at
  while (end < b.length && end - at <= max && b[end] !== 0) end++
  if (end >= b.length || b[end] !== 0) return undefined
  return { text: utf8.decode(b.subarray(at, end)), next: end + 1 }
}

const nameOf = (text: string): { name?: string } => {
  // eslint-disable-next-line no-control-regex
  const name = text.replace(/[\u0000-\u001f\u007f\ufffd]/g, ' ').trim().slice(0, MAX_NAME_CHARS)
  return name ? { name } : {}
}

/**
 * "Serato Markers2": 2 header bytes, then base64 text. Decoded, that is 2 more header bytes and a list of
 * entries: a zero-terminated type name, a 32-bit length and that many bytes. `CUE` and `LOOP` are read
 * (positions in milliseconds); colours, `BPMLOCK` and `FLIP` are skipped.
 */
export function parseSeratoMarkers2(b: Uint8Array): { cues: SeratoCue[]; loops: SeratoLoop[] } | undefined {
  if (b.length < 4) return undefined
  const inner = base64Loose(latin1.decode(b.subarray(2)))
  if (inner.length < 2) return undefined
  const cues: SeratoCue[] = []
  const loops: SeratoLoop[] = []
  let at = 2
  for (let i = 0; i < MAX_ENTRIES && at < inner.length; i++) {
    const type = cString(inner, at, 32)
    if (!type || type.text === '') break
    if (type.next + 4 > inner.length) break
    const length = u32(inner, type.next)
    const start = type.next + 4
    if (length > inner.length - start) break
    const data = inner.subarray(start, start + length)
    at = start + length
    if (type.text === 'CUE' && data.length >= 13) {
      const index = data[1]
      const sec = u32(data, 2) / 1000
      const name = cString(data, 12, 512)
      if (index < 64 && plausibleSec(sec) && !cues.some((c) => c.index === index)) cues.push({ index, sec, ...nameOf(name?.text ?? '') })
    } else if (type.text === 'LOOP' && data.length >= 21) {
      const index = data[1]
      const startSec = u32(data, 2) / 1000
      const endSec = u32(data, 6) / 1000
      const name = cString(data, 20, 512)
      if (index < 64 && plausibleSec(startSec) && plausibleSec(endSec) && endSec > startSec && !loops.some((l) => l.index === index)) {
        loops.push({ index, startSec, endSec, ...nameOf(name?.text ?? '') })
      }
    }
  }
  cues.sort((a, c) => a.index - c.index)
  loops.sort((a, c) => a.index - c.index)
  return { cues, loops }
}

/** "Serato Autotags": 2 header bytes, then the BPM, auto gain and gain as zero-terminated decimal text. */
export function parseSeratoAutotags(b: Uint8Array): number | undefined {
  const text = cString(b, 2, 16)
  const bpm = text ? Number(text.text) : NaN
  return plausibleBpm(bpm) ? bpm : undefined
}

/** Collects the Serato objects of one file, whatever container they came in. */
export class SeratoCollector {
  private grid: SeratoGrid | undefined
  private markers: { cues: SeratoCue[]; loops: SeratoLoop[] } | undefined
  private analysedBpm: number | undefined

  /** A raw object, as in an ID3 `GEOB` frame's data. */
  add(kind: SeratoObject, payload: Uint8Array): void {
    try {
      if (kind === 'beatgrid') this.grid ??= parseSeratoBeatGrid(payload)
      else if (kind === 'markers2') this.markers ??= parseSeratoMarkers2(payload)
      else this.analysedBpm ??= parseSeratoAutotags(payload)
    } catch {
      // Damage in one object costs that object only.
    }
  }

  /**
   * The FLAC / MP4 form: base64 text of `mime \0 \0 description \0 payload`. The payload is taken after the
   * description when one is found, so a variation in what precedes it does not matter.
   */
  addEncoded(kind: SeratoObject, text: string): void {
    if (text.length > 4 * 1024 * 1024) return
    const bytes = base64Loose(text)
    const marker = kind === 'beatgrid' ? 'Serato BeatGrid' : kind === 'markers2' ? 'Serato Markers2' : 'Serato Autotags'
    const head = latin1.decode(bytes.subarray(0, Math.min(bytes.length, 256)))
    const found = head.indexOf(marker + '\u0000')
    this.add(kind, found >= 0 ? bytes.subarray(found + marker.length + 1) : bytes)
  }

  result(): SeratoHints | undefined {
    const cues = this.markers?.cues ?? []
    const loops = this.markers?.loops ?? []
    const bpm = this.grid?.bpm ?? this.analysedBpm
    if (bpm === undefined && cues.length === 0 && loops.length === 0) return undefined
    return {
      ...(bpm !== undefined ? { bpm: Math.round(bpm * 1000) / 1000 } : {}),
      ...(this.grid ? { beatSec: Math.round(this.grid.beatSec * 1e5) / 1e5, gridMarkers: this.grid.markers } : {}),
      cues,
      loops,
    }
  }
}
