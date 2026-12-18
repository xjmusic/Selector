import { describe, expect, it } from 'vitest'
import { ANALYSIS_VERSION, PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type { BeatGrid, RecordAnalysis, SelectorRecord } from '@shared/types'
import { gridKey } from './grid'
import { quickGridOf, quickPreparation, tagAgrees } from './quickPrep'
import { analyzeStructure } from './structure'

type Kind = 'drums' | 'break' | 'drop'
const LOOK: Record<Kind, { low: number; mid: number; high: number; steps: number[] }> = {
  drums: { low: 0.83, mid: 0.15, high: 0.95, steps: [1, 0.3, 0.09, 0.09] },
  break: { low: 0.1, mid: 0.74, high: 0.25, steps: [0.06, 0.06, 0.06, 0.06] },
  drop: { low: 1, mid: 0.46, high: 0.97, steps: [1, 0.3, 0.47, 0.47] },
}

const DETECTED: BeatGrid = { bpm: 124, firstBeatSec: 0.2 }
const CLASSIC: [Kind, number][] = [
  ['drums', 16],
  ['break', 8],
  ['drop', 16],
  ['break', 8],
  ['drop', 32],
  ['break', 8],
  ['drums', 16],
]

function analysisOf(sections: [Kind, number][], confidence = 0.95, grid: BeatGrid = DETECTED): RecordAnalysis {
  const low: number[] = []
  const mid: number[] = []
  const high: number[] = []
  const lowPattern: number[] = []
  for (const [kind, bars] of sections) {
    for (let beat = 0; beat < bars * 4; beat++) {
      low.push(LOOK[kind].low)
      mid.push(LOOK[kind].mid)
      high.push(LOOK[kind].high)
      lowPattern.push(...LOOK[kind].steps)
    }
  }
  expect(lowPattern.length).toBe(low.length * PATTERN_STEPS_PER_BEAT)
  return {
    version: ANALYSIS_VERSION,
    recordId: 'r1',
    gridKey: gridKey(grid),
    durationSec: grid.firstBeatSec + (low.length * 60) / grid.bpm,
    sampleRate: 44100,
    beatCount: low.length,
    loudness: { rmsDb: -10, peakDb: -1, gainDb: 0 },
    key: { tonic: 9, mode: 'minor', camelot: '8A', confidence: 0.8, chroma: new Array<number>(12).fill(1 / 12) },
    bands: { lowMidHz: 200, midHighHz: 2500, energyShare: { low: 0.4, mid: 0.4, high: 0.2 } },
    beatEnergy: { low, mid, high },
    lowPattern,
    suggestedGrid: { ...DETECTED, confidence },
  }
}

function recordOf(patch: Partial<SelectorRecord> = {}): SelectorRecord {
  return {
    id: 'r1',
    title: 'Low Tide',
    artists: ['Deep Unit'],
    sources: [],
    audio: { fileName: 'a.flac', format: 'flac', sizeBytes: 1, importedAt: '2026-12-01T00:00:00.000Z', origin: 'manual' },
    prep: { markers: [], confirmed: false },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...patch,
  }
}

const exact = (bpm: number): number => bpm

describe('quickPreparation', () => {
  it('prepares an analysed record from its suggestions: valid, confirmed, flagged as not heard, Prime Drop on the strongest drop', () => {
    const analysis = analysisOf(CLASSIC)
    const record = recordOf()
    const grid = quickGridOf(record, analysis, exact)
    expect(grid).toEqual(DETECTED)
    const result = quickPreparation(record, analysis, grid)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.prep.confirmed).toBe(true)
    expect(result.prep.quick).toBe(true)
    expect(result.prep.markers.every((m) => m.suggested === undefined)).toBe(true)
    const structure = analyzeStructure(result.prep, analysis.beatCount, analysis)
    expect(structure.valid).toBe(true)
    // The 32-bar drop out of a break is the signature drop, not the first 16-bar one.
    expect(structure.prime?.primeDropBeat).toBe(48 * 4)
  })

  it('uses the cues a DJ saved in Serato: the Drop with a cue on it is the Prime Drop, a cue in the intro is a Break', () => {
    const analysis = analysisOf(CLASSIC)
    const secOfBar = (bar: number): number => DETECTED.firstBeatSec + (bar * 4 * 60) / DETECTED.bpm
    // Positions 40 ms late, as on Serato's MP3 timeline.
    const serato = { bpm: 124, cues: [{ index: 0, sec: secOfBar(8) + 0.04, name: 'mix in' }, { index: 1, sec: secOfBar(24) + 0.04 }], loops: [] }
    const result = quickPreparation(recordOf({ serato }), analysis, DETECTED)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const structure = analyzeStructure(result.prep, analysis.beatCount, analysis)
    expect(structure.valid).toBe(true)
    expect(structure.prime?.primeDropBeat).toBe(24 * 4)
    expect(result.prep.markers.find((m) => m.beat === 8 * 4)).toEqual({ id: expect.any(String), beat: 32, kind: 'break', label: 'mix in' })
    // Serato's tempo counts as the tag's: one that disagrees with the grid sends the record to Prepare.
    expect(quickPreparation(recordOf({ serato: { ...serato, bpm: 93 } }), analysis, DETECTED)).toEqual({ ok: false, reason: expect.stringMatching(/tag says 93 BPM/) })
  })

  it('refuses a record whose tempo does not hold, or whose tag disagrees, and says why', () => {
    const shaky = quickPreparation(recordOf(), analysisOf(CLASSIC, 0.5), DETECTED)
    expect(shaky).toEqual({ ok: false, reason: expect.stringMatching(/does not hold steadily/) })
    const tagged = quickPreparation(recordOf({ tagHints: { bpm: 174 } }), analysisOf(CLASSIC), DETECTED)
    expect(tagged).toEqual({ ok: false, reason: expect.stringMatching(/tag says 174 BPM/) })
    // A tag that agrees is no reason to refuse.
    expect(quickPreparation(recordOf({ tagHints: { bpm: 124 } }), analysisOf(CLASSIC), DETECTED).ok).toBe(true)
  })

  it('refuses a record with no clear structure rather than guessing a Prime Drop', () => {
    const flat = analysisOf([['drums', 80]])
    expect(quickPreparation(recordOf(), flat, DETECTED).ok).toBe(false)
  })

  it('leaves records the human has started by hand, and those already prepared, alone', () => {
    const analysis = analysisOf(CLASSIC)
    const handLabelled = recordOf({ prep: { grid: DETECTED, markers: [{ id: 'x', beat: 64, kind: 'drop' }], confirmed: false } })
    expect(quickPreparation(handLabelled, analysis, DETECTED)).toEqual({ ok: false, reason: expect.stringMatching(/by hand/) })
    const done = recordOf({ prep: { grid: DETECTED, markers: [], confirmed: true } })
    expect(quickPreparation(done, analysis, DETECTED).ok).toBe(false)
  })

  it('needs the analysis of exactly the grid it prepares with', () => {
    const analysis = analysisOf(CLASSIC)
    const other: BeatGrid = { bpm: 124.5, firstBeatSec: 0.2 }
    expect(quickPreparation(recordOf(), analysis, other)).toEqual({ ok: false, reason: expect.stringMatching(/not of this grid/) })
  })

  it('agrees with a tag within one percent and not with a double or half', () => {
    expect(tagAgrees(undefined, 124)).toBe(true)
    expect(tagAgrees(124.5, 124)).toBe(true)
    expect(tagAgrees(174, 116)).toBe(false)
    expect(tagAgrees(248, 124)).toBe(false)
  })
})
