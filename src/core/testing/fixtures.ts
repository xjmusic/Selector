/**
 * Builders for tests: a seeded PRNG and realistic records with matching analyses.
 * Not used by production code.
 */
import { ANALYSIS_VERSION, PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type {
  Marker,
  MarkerKind,
  Play,
  Playlist,
  PrimeStructure,
  RecordAnalysis,
  RecordId,
  SelectionDecision,
  SelectorRecord,
} from '@shared/types'
import { analysisKeyFor, beatToSec, gridKey } from '../grid'
import { camelotOf } from '../harmony'
import type { SessionLibrary } from '../session'
import { analyzeStructure } from '../structure'

/** mulberry32: small, fast, and good enough to drive property-style tests reproducibly. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function randInt(rng: () => number, min: number, maxInclusive: number): number {
  return min + Math.floor(rng() * (maxInclusive - min + 1))
}

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]
}

export interface SectionSpec {
  kind: MarkerKind
  beats: number
  prime?: boolean
}

export interface RecordSpec {
  id: RecordId
  title?: string
  bpm?: number
  firstBeatSec?: number
  beatsPerBar?: number
  introBeats?: number
  sections: SectionSpec[]
  tonic?: number
  mode?: 'major' | 'minor'
  keyConfidence?: number
  /** 16 values (one bar of sixteenths in 4/4) repeated through the record's low band. */
  lowBar?: number[]
}

export interface BuiltRecord {
  record: SelectorRecord
  analysis: RecordAnalysis
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10]

export function chromaFor(tonic: number, mode: 'major' | 'minor'): number[] {
  const chroma = new Array<number>(12).fill(0.02)
  for (const degree of mode === 'major' ? MAJOR_SCALE : MINOR_SCALE) chroma[(tonic + degree) % 12] += 0.1
  chroma[tonic % 12] += 0.15
  chroma[(tonic + 7) % 12] += 0.08
  const sum = chroma.reduce((a, b) => a + b, 0)
  return chroma.map((v) => v / sum)
}

export const KICK_PATTERNS: readonly number[][] = [
  [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
  [1, 0, 0, 0.6, 1, 0, 0, 0, 1, 0, 0.6, 0, 1, 0, 0, 0],
  [1, 0, 0.5, 0, 0, 0, 1, 0, 0, 0.5, 1, 0, 0, 0, 0.7, 0],
  [1, 0, 0, 0, 0, 0, 0.8, 0, 1, 0, 0, 0.4, 0, 0, 0.8, 0],
]

const LEVELS: Record<MarkerKind | 'intro', { low: number; mid: number; high: number }> = {
  intro: { low: 0.45, mid: 0.35, high: 0.4 },
  drop: { low: 0.9, mid: 0.8, high: 0.75 },
  break: { low: 0.15, mid: 0.45, high: 0.5 },
}

export function buildRecord(spec: RecordSpec): BuiltRecord {
  const bpm = spec.bpm ?? 126
  const beatsPerBar = spec.beatsPerBar ?? 4
  const grid = { bpm, firstBeatSec: spec.firstBeatSec ?? 0.1 }
  const markers: Marker[] = []
  const spans: { kind: MarkerKind | 'intro'; from: number; to: number }[] = []
  let beat = spec.introBeats ?? 32
  if (beat > 0) spans.push({ kind: 'intro', from: 0, to: beat })
  let primeId: string | undefined
  spec.sections.forEach((section, i) => {
    const id = `${spec.id}-m${i}`
    markers.push({ id, beat, kind: section.kind })
    if (section.prime) primeId = id
    spans.push({ kind: section.kind, from: beat, to: beat + section.beats })
    beat += section.beats
  })
  const beatCount = beat
  const durationSec = beatToSec(grid, beatCount) + 0.02

  const low: number[] = []
  const mid: number[] = []
  const high: number[] = []
  const lowPattern: number[] = []
  const lowBar = spec.lowBar ?? KICK_PATTERNS[0]
  for (const span of spans) {
    const level = LEVELS[span.kind]
    for (let b = span.from; b < span.to; b++) {
      low.push(level.low)
      mid.push(level.mid)
      high.push(level.high)
      for (let s = 0; s < PATTERN_STEPS_PER_BEAT; s++) {
        const step = (b * PATTERN_STEPS_PER_BEAT + s) % lowBar.length
        lowPattern.push(lowBar[step] * level.low)
      }
    }
  }
  const tonic = spec.tonic ?? 9
  const mode = spec.mode ?? 'minor'
  const analysis: RecordAnalysis = {
    version: ANALYSIS_VERSION,
    recordId: spec.id,
    gridKey: gridKey(grid),
    durationSec,
    sampleRate: 44100,
    beatCount,
    loudness: { rmsDb: -12, peakDb: -0.3, gainDb: -2 },
    key: { tonic, mode, camelot: camelotOf(tonic, mode), confidence: spec.keyConfidence ?? 0.8, chroma: chromaFor(tonic, mode) },
    bands: { lowMidHz: 180, midHighHz: 2400, energyShare: { low: 0.5, mid: 0.3, high: 0.2 } },
    beatEnergy: { low, mid, high },
    lowPattern,
  }
  const record: SelectorRecord = {
    id: spec.id,
    title: spec.title ?? `Track ${spec.id}`,
    artists: ['Test Artist'],
    sources: [],
    audio: {
      fileName: 'audio.wav',
      format: 'wav',
      sizeBytes: 1,
      importedAt: '2026-01-01T00:00:00.000Z',
      origin: 'manual',
      durationSec,
      sampleRate: 44100,
      channels: 2,
    },
    prep: {
      grid,
      meter: { beatsPerBar, beatUnit: 4, downbeatOffset: 0 },
      markers,
      primeDropMarkerId: primeId,
      confirmed: true,
    },
    analysisKey: analysisKeyFor(grid),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  return { record, analysis }
}

/** A typical club track: intro, alternating breaks and drops, about a dozen labels. */
export function standardSpec(id: RecordId, overrides: Partial<RecordSpec> = {}): RecordSpec {
  return {
    id,
    introBeats: 32,
    sections: [
      { kind: 'drop', beats: 64 },
      { kind: 'break', beats: 32 },
      { kind: 'drop', beats: 64, prime: true },
      { kind: 'break', beats: 32 },
      { kind: 'drop', beats: 64 },
      { kind: 'break', beats: 32 },
    ],
    ...overrides,
  }
}

/** A random but always valid record: 7–12 alternating labels in whole 4-bar phrases. */
export function randomSpec(id: RecordId, rng: () => number): RecordSpec {
  const count = randInt(rng, 7, 12)
  const sections: SectionSpec[] = []
  let kind: MarkerKind = rng() < 0.5 ? 'drop' : 'break'
  for (let i = 0; i < count; i++) {
    sections.push({ kind, beats: pick(rng, [16, 32, 32, 64]) })
    kind = kind === 'drop' ? 'break' : 'drop'
  }
  // A prime drop needs a break on both sides, so it can be neither the first nor the last label.
  const primeChoices = sections.map((s, i) => (s.kind === 'drop' && i > 0 && i < count - 1 ? i : -1)).filter((i) => i >= 0)
  sections[pick(rng, primeChoices)].prime = true
  return {
    id,
    bpm: 118 + randInt(rng, 0, 28) / 2,
    firstBeatSec: rng() * 0.4,
    introBeats: pick(rng, [0, 16, 32]),
    sections,
    tonic: randInt(rng, 0, 11),
    mode: rng() < 0.6 ? 'minor' : 'major',
    keyConfidence: 0.3 + rng() * 0.7,
    lowBar: pick(rng, KICK_PATTERNS),
  }
}

export interface TestLibrary extends SessionLibrary {
  records: SelectorRecord[]
  playlists: Playlist[]
  analyses: Map<RecordId, RecordAnalysis>
  playlist: Playlist
}

export function makePlaylist(id: string, recordIds: RecordId[]): Playlist {
  return { id, provider: 'local', name: `Playlist ${id}`, recordIds, syncEnabled: false }
}

export function libraryOf(built: readonly BuiltRecord[], playlistId = 'pl-1'): TestLibrary {
  const records = built.map((b) => b.record)
  const analyses = new Map(built.map((b) => [b.record.id, b.analysis] as const))
  const playlist = makePlaylist(playlistId, records.map((r) => r.id))
  return { records, playlists: [playlist], analyses, playlist }
}

export function randomLibrary(seed: number, size: number, prefix = 'r'): TestLibrary {
  const rng = seededRng(seed)
  const built: BuiltRecord[] = []
  for (let i = 0; i < size; i++) built.push(buildRecord(randomSpec(`${prefix}${i}`, rng)))
  return libraryOf(built)
}

export function primeOf(built: BuiltRecord): PrimeStructure {
  const structure = analyzeStructure(built.record.prep, built.analysis.beatCount, built.analysis)
  if (!structure.prime) throw new Error(`fixture ${built.record.id} has no prime structure`)
  return structure.prime
}

const EMPTY_DECISION: SelectionDecision = {
  mode: 'auto',
  chosen: '',
  playlistId: 'pl-1',
  excludedRecent: [],
  excludedOther: [],
  candidates: [],
  rationale: [],
}

export function playOf(built: BuiltRecord, anchorMasterBeat: number, id = `play-${built.record.id}`): Play {
  const prime = primeOf(built)
  return {
    id,
    recordId: built.record.id,
    playlistId: 'pl-1',
    anchorMasterBeat,
    prime,
    startRecordBeat: prime.preprimeBreakBeat,
    endRecordBeat: prime.postprimeBreakBeat + prime.mixOutBeats,
    selection: { ...EMPTY_DECISION, chosen: built.record.id },
  }
}
