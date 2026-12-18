import { MAX_IMPORT_BUFFER_BYTES } from '@shared/ipc'
import {
  BANDS,
  type AudioFormat,
  type Band,
  type BeatGrid,
  type Marker,
  type Meter,
  type Playlist,
  type Preparation,
  type RecordAnalysis,
  type RemoteTrack,
  type SelectorRecord,
  type SeratoHints,
  type SyncProvider,
  type WaveformData,
} from '@shared/types'
import {
  ValidationError,
  asArray,
  asBoolean,
  asFiniteNumber,
  asId,
  asInteger,
  asNumberArray,
  asObject,
  asOneOf,
  asOptionalString,
  asString,
  asStringArray,
} from '../validate'
import { audioFormatOf, sanitiseFileName } from './audioFiles'

/**
 * Everything here rebuilds the value field by field instead of passing the
 * input through, so unknown keys, prototypes and non-JSON values from the
 * renderer never reach library.json.
 */

const MAX_MARKERS = 2000
const MAX_NOTES = 20_000
// 30 minutes at 200 points/second is 360k columns; this leaves generous headroom.
const MAX_WAVEFORM_COLUMNS = 8_000_000

export const SYNC_PROVIDERS: readonly SyncProvider[] = ['spotify', 'youtube']

function sanitiseGrid(input: unknown): BeatGrid {
  const grid = asObject(input, 'prep.grid')
  return {
    bpm: asFiniteNumber(grid.bpm, 'prep.grid.bpm', { min: 20, max: 400 }),
    firstBeatSec: asFiniteNumber(grid.firstBeatSec, 'prep.grid.firstBeatSec', { min: -3600, max: 36_000 }),
  }
}

function sanitiseMeter(input: unknown): Meter {
  const meter = asObject(input, 'prep.meter')
  const beatsPerBar = asInteger(meter.beatsPerBar, 'prep.meter.beatsPerBar', { min: 1, max: 64 })
  return {
    beatsPerBar,
    beatUnit: asInteger(meter.beatUnit, 'prep.meter.beatUnit', { min: 1, max: 64 }),
    downbeatOffset: asInteger(meter.downbeatOffset, 'prep.meter.downbeatOffset', { min: 0, max: beatsPerBar - 1 }),
  }
}

function sanitiseMarker(input: unknown, index: number): Marker {
  const name = `prep.markers[${index}]`
  const marker = asObject(input, name)
  const label = asOptionalString(marker.label, `${name}.label`, { max: 200 })
  return {
    id: asId(marker.id, `${name}.id`),
    beat: asInteger(marker.beat, `${name}.beat`, { min: 0, max: 1_000_000 }),
    kind: asOneOf(marker.kind, `${name}.kind`, ['drop', 'break'] as const),
    ...(label ? { label } : {}),
    // Anything but a literal true means "the human's own label", which is also what older libraries hold.
    ...(marker.suggested === true ? { suggested: true } : {}),
  }
}

/**
 * Validates the shape of a Preparation. Musical validity (README 8d: a prime
 * drop with a break on either side) is the `core` validator's job and is shown
 * to the human as issues; here only things that would corrupt the library or
 * crash a consumer are rejected.
 */
export function sanitisePrep(input: unknown, context: { hasAudio: boolean }): Preparation {
  const prep = asObject(input, 'prep')
  const markers = asArray(prep.markers, 'prep.markers', MAX_MARKERS).map(sanitiseMarker)
  const ids = new Set<string>()
  for (const marker of markers) {
    if (ids.has(marker.id)) throw new ValidationError(`prep.markers contains the id "${marker.id}" more than once`)
    ids.add(marker.id)
  }
  // Stable sort: consumers walk markers in beat order to find the breaks around the prime drop.
  markers.sort((a, b) => a.beat - b.beat)

  const grid = prep.grid === undefined || prep.grid === null ? undefined : sanitiseGrid(prep.grid)
  const meter = prep.meter === undefined || prep.meter === null ? undefined : sanitiseMeter(prep.meter)
  const requestedPrime = asOptionalString(prep.primeDropMarkerId, 'prep.primeDropMarkerId', { max: 200 })
  // A dangling reference (its marker was just deleted) is cleared rather than rejected.
  const primeDropMarkerId = requestedPrime && ids.has(requestedPrime) ? requestedPrime : undefined
  const notes = asOptionalString(prep.notes, 'prep.notes', { max: MAX_NOTES })
  // "Confirmed" means playable, which is impossible without audio, a grid and a prime drop.
  const confirmed = asBoolean(prep.confirmed, 'prep.confirmed') && context.hasAudio && !!grid && !!primeDropMarkerId

  return {
    ...(grid ? { grid } : {}),
    ...(meter ? { meter } : {}),
    markers,
    ...(primeDropMarkerId ? { primeDropMarkerId } : {}),
    confirmed,
    // Only a confirmed record can have been confirmed without being heard.
    ...(confirmed && prep.quick === true ? { quick: true } : {}),
    ...(notes ? { notes } : {}),
  }
}

function sanitiseBandNumbers(input: unknown, name: string): Record<Band, number> {
  const value = asObject(input, name)
  return {
    low: asFiniteNumber(value.low, `${name}.low`),
    mid: asFiniteNumber(value.mid, `${name}.mid`),
    high: asFiniteNumber(value.high, `${name}.high`),
  }
}

export function sanitiseAnalysis(input: unknown, recordId: string): RecordAnalysis {
  const a = asObject(input, 'analysis')
  if (a.recordId !== recordId) throw new ValidationError('analysis.recordId does not match the record')
  const beatCount = asInteger(a.beatCount, 'analysis.beatCount', { min: 0, max: 1_000_000 })
  const loudness = asObject(a.loudness, 'analysis.loudness')
  const key = asObject(a.key, 'analysis.key')
  const bands = asObject(a.bands, 'analysis.bands')
  const beatEnergyIn = asObject(a.beatEnergy, 'analysis.beatEnergy')
  const beatEnergy = {} as Record<Band, number[]>
  for (const band of BANDS) {
    beatEnergy[band] = asNumberArray(beatEnergyIn[band], `analysis.beatEnergy.${band}`).slice()
  }
  const chroma = asNumberArray(key.chroma, 'analysis.key.chroma', 12).slice()
  if (chroma.length !== 12) throw new ValidationError('analysis.key.chroma must have 12 bins')

  const analysis: RecordAnalysis = {
    version: asInteger(a.version, 'analysis.version', { min: 0 }),
    recordId,
    gridKey: asString(a.gridKey, 'analysis.gridKey', { max: 200, allowEmpty: true }),
    durationSec: asFiniteNumber(a.durationSec, 'analysis.durationSec', { min: 0 }),
    sampleRate: asFiniteNumber(a.sampleRate, 'analysis.sampleRate', { min: 1 }),
    beatCount,
    loudness: {
      rmsDb: asFiniteNumber(loudness.rmsDb, 'analysis.loudness.rmsDb'),
      peakDb: asFiniteNumber(loudness.peakDb, 'analysis.loudness.peakDb'),
      gainDb: asFiniteNumber(loudness.gainDb, 'analysis.loudness.gainDb'),
      ...(loudness.lufs === undefined || loudness.lufs === null ? {} : { lufs: asFiniteNumber(loudness.lufs, 'analysis.loudness.lufs') }),
    },
    key: {
      tonic: asInteger(key.tonic, 'analysis.key.tonic', { min: 0, max: 11 }),
      mode: asOneOf(key.mode, 'analysis.key.mode', ['major', 'minor'] as const),
      camelot: asString(key.camelot, 'analysis.key.camelot', { max: 8 }),
      confidence: asFiniteNumber(key.confidence, 'analysis.key.confidence'),
      chroma,
    },
    bands: {
      lowMidHz: asFiniteNumber(bands.lowMidHz, 'analysis.bands.lowMidHz', { min: 0 }),
      midHighHz: asFiniteNumber(bands.midHighHz, 'analysis.bands.midHighHz', { min: 0 }),
      energyShare: sanitiseBandNumbers(bands.energyShare, 'analysis.bands.energyShare'),
    },
    beatEnergy,
    lowPattern: asNumberArray(a.lowPattern, 'analysis.lowPattern').slice(),
  }
  if (a.suggestedGrid !== undefined && a.suggestedGrid !== null) {
    const suggested = asObject(a.suggestedGrid, 'analysis.suggestedGrid')
    analysis.suggestedGrid = {
      bpm: asFiniteNumber(suggested.bpm, 'analysis.suggestedGrid.bpm', { min: 0 }),
      firstBeatSec: asFiniteNumber(suggested.firstBeatSec, 'analysis.suggestedGrid.firstBeatSec'),
      confidence: asFiniteNumber(suggested.confidence, 'analysis.suggestedGrid.confidence'),
    }
  }
  return analysis
}

// The limit is shared with the preload, which refuses oversized bytes before they cross IPC; this side is the boundary.
export { MAX_IMPORT_BUFFER_BYTES }

export interface BufferImport {
  /** Safe on every OS and carrying one of AUDIO_EXTENSIONS. */
  fileName: string
  format: AudioFormat
  /** A view of the caller's bytes (not a copy: these can be hundreds of megabytes). */
  bytes: Uint8Array
  title: string
  artists: string[]
}

/**
 * Validates the `file` argument of `library.importBuffer`. The renderer names
 * the file, so the name is reduced to a safe leaf: it can never be a path.
 */
export function sanitiseBufferImport(input: unknown): BufferImport {
  const file = asObject(input, 'file')
  const fileName = sanitiseFileName(asString(file.fileName, 'file.fileName', { max: 255 }))
  const format = audioFormatOf(fileName)
  const title = asString(file.title, 'file.title', { max: 500 }).trim()
  const artists = asStringArray(file.artists, 'file.artists', { max: 300, allowEmpty: true }, 100)
    .map((artist) => artist.trim())
    .filter((artist) => artist !== '')

  // Over IPC an ArrayBuffer arrives as an ArrayBuffer and a typed array as a view (or a Buffer); accept exactly those.
  const data = file.data
  let bytes: Uint8Array
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
  else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  else throw new ValidationError('file.data must be an ArrayBuffer or a typed array')
  if (bytes.byteLength === 0) throw new ValidationError('file.data is empty')
  if (bytes.byteLength > MAX_IMPORT_BUFFER_BYTES) {
    throw new ValidationError(`file.data is too large (at most ${MAX_IMPORT_BUFFER_BYTES / (1024 * 1024)} MB)`)
  }
  return { fileName, format, bytes, title, artists }
}

function asBytes(value: unknown, name: string): Uint8Array {
  // Depending on the Electron version a renderer Uint8Array arrives as a
  // Uint8Array or a Buffer; both are views. Plain arrays are accepted for callers in tests.
  if (ArrayBuffer.isView(value)) {
    if (value.byteLength > MAX_WAVEFORM_COLUMNS) throw new ValidationError(`${name} is too long`)
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
  }
  if (value instanceof ArrayBuffer) return asBytes(new Uint8Array(value), name)
  if (Array.isArray(value)) {
    const numbers = asNumberArray(value, name, MAX_WAVEFORM_COLUMNS)
    return Uint8Array.from(numbers, (n) => Math.max(0, Math.min(255, Math.round(n))))
  }
  throw new ValidationError(`${name} must be a Uint8Array`)
}

export function sanitiseWaveform(input: unknown): WaveformData {
  const w = asObject(input, 'waveform')
  const waveform: WaveformData = {
    pointsPerSecond: asFiniteNumber(w.pointsPerSecond, 'waveform.pointsPerSecond', { min: 0.001, max: 100_000 }),
    durationSec: asFiniteNumber(w.durationSec, 'waveform.durationSec', { min: 0 }),
    low: asBytes(w.low, 'waveform.low'),
    mid: asBytes(w.mid, 'waveform.mid'),
    high: asBytes(w.high, 'waveform.high'),
  }
  if (waveform.mid.length !== waveform.low.length || waveform.high.length !== waveform.low.length) {
    throw new ValidationError('waveform.low, waveform.mid and waveform.high must have the same length')
  }
  return waveform
}

const optionalText = (value: unknown, max = 2000): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.slice(0, max) : undefined

/** Provider data is external input too: keep what is usable, never throw on optional fields. */
export function sanitiseRemoteTrack(input: unknown, index: number): RemoteTrack {
  const name = `tracks[${index}]`
  const t = asObject(input, name)
  const track: RemoteTrack = {
    provider: asOneOf(t.provider, `${name}.provider`, SYNC_PROVIDERS),
    trackId: asString(t.trackId, `${name}.trackId`, { max: 500 }),
    title: asString(t.title, `${name}.title`, { max: 1000, allowEmpty: true }).trim() || 'Untitled',
    artists: asStringArray(t.artists, `${name}.artists`, { max: 500, allowEmpty: true }, 200)
      .map((artist) => artist.trim())
      .filter((artist) => artist !== ''),
  }
  const album = optionalText(t.album)
  const isrc = optionalText(t.isrc, 32)
  const artworkUrl = optionalText(t.artworkUrl, 4000)
  const url = optionalText(t.url, 4000)
  if (album) track.album = album
  if (isrc) track.isrc = isrc
  if (artworkUrl) track.artworkUrl = artworkUrl
  if (url) track.url = url
  if (typeof t.durationMs === 'number' && Number.isFinite(t.durationMs) && t.durationMs >= 0) track.durationMs = t.durationMs
  return track
}

/**
 * The newest library.json this build reads. 2 = a record's audio may be a file left where the DJ keeps it
 * (`audio.storage: 'referenced'`, issue #13); a library without such a record is still written as 1.
 */
export const LIBRARY_SCHEMA_VERSION = 2

/** Not corruption: the file is fine, this build is just too old to read it. */
export class NewerSchemaError extends Error {
  constructor(schemaVersion: number) {
    super(`This library was written by a newer version of XJ Selector (schema ${schemaVersion}); update the app to open it`)
    this.name = 'NewerSchemaError'
  }
}

export interface LibraryFile {
  schemaVersion: number
  records: SelectorRecord[]
  playlists: Playlist[]
}

/** Serato's hints as stored at import: anything out of shape is dropped, entry by entry. */
function cleanSerato(value: unknown): SeratoHints | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const isSec = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -60 && v <= 24 * 3600
  const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 64
  const named = (v: unknown): { name?: string } => (typeof v === 'string' && v !== '' && v.length <= 64 ? { name: v } : {})
  const cues: SeratoHints['cues'] = []
  for (const item of Array.isArray(raw.cues) ? raw.cues.slice(0, 64) : []) {
    const cue = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    if (isIndex(cue.index) && isSec(cue.sec)) cues.push({ index: cue.index, sec: cue.sec, ...named(cue.name) })
  }
  const loops: SeratoHints['loops'] = []
  for (const item of Array.isArray(raw.loops) ? raw.loops.slice(0, 64) : []) {
    const loop = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    if (isIndex(loop.index) && isSec(loop.startSec) && isSec(loop.endSec) && loop.endSec > loop.startSec) {
      loops.push({ index: loop.index, startSec: loop.startSec, endSec: loop.endSec, ...named(loop.name) })
    }
  }
  const bpm = typeof raw.bpm === 'number' && Number.isFinite(raw.bpm) && raw.bpm > 0 && raw.bpm < 1000 ? raw.bpm : undefined
  if (bpm === undefined && cues.length === 0 && loops.length === 0) return undefined
  const gridMarkers = typeof raw.gridMarkers === 'number' && Number.isInteger(raw.gridMarkers) && raw.gridMarkers > 0 && raw.gridMarkers <= 4096 ? raw.gridMarkers : undefined
  return {
    ...(bpm !== undefined ? { bpm } : {}),
    ...(bpm !== undefined && isSec(raw.beatSec) ? { beatSec: raw.beatSec } : {}),
    ...(gridMarkers !== undefined ? { gridMarkers } : {}),
    cues,
    loops,
  }
}

/**
 * The optional fields v0.1.1 added to a record (tag hints, detected tempo,
 * analysis failure, cover file, content key). They are conveniences: one that
 * is malformed in a hand-edited or damaged library.json is dropped, in place,
 * rather than failing the whole library or reaching a consumer in a shape it
 * does not expect.
 */
function scrubImportFields(record: Record<string, unknown>): void {
  const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value !== '' && value.length <= max
  const isBpm = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1000

  if (record.detectedBpm !== undefined && !isBpm(record.detectedBpm)) delete record.detectedBpm
  if (record.artworkFile !== undefined && !(isText(record.artworkFile, 16) && /^cover\.(jpg|png|webp|gif)$/.test(record.artworkFile))) delete record.artworkFile

  if (record.tagHints !== undefined) {
    const hints = typeof record.tagHints === 'object' && record.tagHints !== null ? (record.tagHints as Record<string, unknown>) : {}
    const cleaned: { bpm?: number; key?: string } = {}
    if (isBpm(hints.bpm)) cleaned.bpm = hints.bpm
    if (isText(hints.key, 32)) cleaned.key = hints.key
    if (cleaned.bpm === undefined && cleaned.key === undefined) delete record.tagHints
    else record.tagHints = cleaned
  }

  if (record.serato !== undefined) {
    const cleaned = cleanSerato(record.serato)
    if (cleaned) record.serato = cleaned
    else delete record.serato
  }

  if (record.analysisError !== undefined) {
    const failure = typeof record.analysisError === 'object' && record.analysisError !== null ? (record.analysisError as Record<string, unknown>) : {}
    if (isText(failure.message, 20_000) && isText(failure.audioImportedAt, 64)) {
      record.analysisError = { message: failure.message, audioImportedAt: failure.audioImportedAt }
    } else delete record.analysisError
  }

  if (typeof record.audio === 'object' && record.audio !== null) {
    const audio = record.audio as Record<string, unknown>
    if (audio.contentKey !== undefined && !isText(audio.contentKey, 128)) delete audio.contentKey
    if (audio.audioKey !== undefined && !isText(audio.audioKey, 128)) delete audio.audioKey
    if (audio.storage === undefined || audio.storage === 'managed') {
      delete audio.storage
      delete audio.reference
    } else {
      // A file left in place: without a usable path there is no audio to speak of. The record keeps its grid and
      // labels, and the file can be located again.
      const reference = typeof audio.reference === 'object' && audio.reference !== null ? (audio.reference as Record<string, unknown>) : {}
      const usable = audio.storage === 'referenced' && isText(reference.path, 4096) && typeof reference.mtimeMs === 'number' && Number.isFinite(reference.mtimeMs)
      if (usable) audio.reference = { path: reference.path, mtimeMs: reference.mtimeMs, verifiedAt: isText(reference.verifiedAt, 64) ? reference.verifiedAt : '' }
      else delete record.audio
    }
  }
}

/**
 * Structural check of library.json, strict enough to tell a truncated or
 * foreign file from a real library (so the .bak is used instead) without
 * re-validating every field of a file this app wrote itself.
 */
export function parseLibraryFile(raw: unknown): LibraryFile {
  const file = asObject(raw, 'library.json')
  const schemaVersion = asInteger(file.schemaVersion, 'schemaVersion', { min: 1 })
  if (schemaVersion > LIBRARY_SCHEMA_VERSION) {
    throw new NewerSchemaError(schemaVersion)
  }
  const records = asArray(file.records, 'records', 1_000_000).map((item, index) => {
    const record = asObject(item, `records[${index}]`)
    asString(record.id, `records[${index}].id`)
    asString(record.title, `records[${index}].title`, { allowEmpty: true, max: 100_000 })
    asArray(record.artists, `records[${index}].artists`)
    asArray(record.sources, `records[${index}].sources`)
    const prep = asObject(record.prep, `records[${index}].prep`)
    asArray(prep.markers, `records[${index}].prep.markers`)
    scrubImportFields(record)
    return item as SelectorRecord
  })
  const playlists = asArray(file.playlists, 'playlists', 1_000_000).map((item, index) => {
    const playlist = asObject(item, `playlists[${index}]`)
    asString(playlist.id, `playlists[${index}].id`)
    asString(playlist.name, `playlists[${index}].name`, { allowEmpty: true, max: 100_000 })
    asArray(playlist.recordIds, `playlists[${index}].recordIds`, 1_000_000)
    return item as Playlist
  })
  return { schemaVersion, records, playlists }
}
