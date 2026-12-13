import { describe, expect, it } from 'vitest'
import { analyzeRecord } from '@dsp/analyze'
import { synthesizeDemoTrack } from '@dsp/synth'
import { NO_STRUCTURE, REALISTIC_CASES, arrange } from '@dsp/testing/arrangement'
import { PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type { BeatGrid, Marker, Meter, RecordAnalysis } from '@shared/types'
import { analyzeStructure } from './structure'
import { DOWNBEAT_TRUST, LOW_CONFIDENCE, suggestStructure, type StructureSuggestion } from './suggest'
import { seededRng } from './testing/fixtures'

type Kind = 'drums' | 'break' | 'drop'
type Features = Pick<RecordAnalysis, 'beatEnergy' | 'lowPattern' | 'beatCount'>

/** Per-beat features as the analysis measures them on the demo synth (see the table in the module's history): drums only, a break, a full drop. */
const LOOK: Record<Kind, { low: number; mid: number; high: number; steps: number[] }> = {
  drums: { low: 0.83, mid: 0.15, high: 0.95, steps: [1, 0.3, 0.09, 0.09] },
  break: { low: 0.1, mid: 0.74, high: 0.25, steps: [0.06, 0.06, 0.06, 0.06] },
  drop: { low: 1, mid: 0.46, high: 0.97, steps: [1, 0.3, 0.47, 0.47] },
}

/** An analysis made by hand: exact section features, no audio. `leadBeats` of silence come first, which shifts the bar phase. */
function features(sections: [Kind, number][], beatsPerBar = 4, leadBeats = 0): Features {
  const low: number[] = new Array<number>(leadBeats).fill(0)
  const mid: number[] = new Array<number>(leadBeats).fill(0)
  const high: number[] = new Array<number>(leadBeats).fill(0)
  const lowPattern: number[] = new Array<number>(leadBeats * PATTERN_STEPS_PER_BEAT).fill(0)
  for (const [kind, bars] of sections) {
    const look = LOOK[kind]
    for (let beat = 0; beat < bars * beatsPerBar; beat++) {
      low.push(look.low)
      mid.push(look.mid)
      high.push(look.high)
      lowPattern.push(...look.steps)
    }
  }
  return { beatEnergy: { low, mid, high }, lowPattern, beatCount: low.length }
}

const GRID: BeatGrid = { bpm: 126, firstBeatSec: 0 }
const shape = (suggestion: StructureSuggestion): string =>
  suggestion.boundaries.map((b) => `${b.kind[0]}${(b.beat - suggestion.meter.downbeatOffset) / suggestion.meter.beatsPerBar}${b.inferred ? '?' : ''}`).join(' ')

/** README 8d must hold whichever suggested Drop the human designates. */
function expectEveryDropToValidate(suggestion: StructureSuggestion, beatCount: number, grid: BeatGrid = GRID): void {
  const drops = suggestion.markers.filter((m) => m.kind === 'drop')
  for (const drop of drops) {
    const structure = analyzeStructure({ grid, meter: suggestion.meter, markers: suggestion.markers, primeDropMarkerId: drop.id, confirmed: false }, beatCount)
    expect(structure.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toEqual([])
    expect(structure.prime).toBeDefined()
  }
}

describe('suggestStructure on exact features', () => {
  const classic: [Kind, number][] = [
    ['drums', 16],
    ['break', 8],
    ['drop', 16],
    ['break', 8],
    ['drop', 32],
    ['break', 8],
    ['drums', 16],
  ]

  it('puts a Drop or a Break on the bar line where each section starts, flagged as suggested', () => {
    const analysis = features(classic)
    const suggestion = suggestStructure(analysis)
    expect(shape(suggestion)).toBe('b16 d24 b40 d48 b80')
    expect(suggestion.meter).toEqual<Meter>({ beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 })
    expect(suggestion.markers.every((m) => m.suggested === true)).toBe(true)
    expect(new Set(suggestion.markers.map((m) => m.id)).size).toBe(suggestion.markers.length)
    expect(suggestion.confidence).toBeGreaterThan(LOW_CONFIDENCE)
    expectEveryDropToValidate(suggestion, analysis.beatCount)
  })

  it('never designates the Prime Drop: it only ranks the candidates', () => {
    const suggestion = suggestStructure(features(classic))
    expect(suggestion).not.toHaveProperty('primeDropMarkerId')
    // The 32-bar drop out of a break, past the first third, outranks the 16-bar one.
    expect(suggestion.primeCandidates.map((c) => c.beat)).toEqual([48 * 4, 24 * 4])
    expect(suggestion.primeCandidates[0].score).toBeGreaterThan(suggestion.primeCandidates[1].score)
    for (const candidate of suggestion.primeCandidates) {
      expect(suggestion.markers.find((m) => m.id === candidate.markerId)).toMatchObject<Partial<Marker>>({ kind: 'drop', beat: candidate.beat })
    }
  })

  it('does not label drums that only lead into or out of a break', () => {
    // The drums returning after the last break are the way to the end, not a new section.
    const suggestion = suggestStructure(features(classic))
    expect(suggestion.boundaries.some((b) => b.beat === 88 * 4)).toBe(false)
  })

  it('labels drums that follow a Drop as its Break: that is where the record is mixed out', () => {
    const suggestion = suggestStructure(features([['drums', 8], ['break', 8], ['drop', 16], ['drums', 16]]))
    expect(shape(suggestion)).toBe('b8 d16 b32')
    expect(suggestion.boundaries.every((b) => !b.inferred)).toBe(true)
  })

  it('finds the bar phase from where the sections change, and says how sure it is', () => {
    for (const lead of [1, 2, 3]) {
      const analysis = features(classic, 4, lead)
      const suggestion = suggestStructure(analysis)
      expect(suggestion.meter.downbeatOffset).toBe(lead)
      expect(suggestion.downbeatConfidence).toBeGreaterThanOrEqual(DOWNBEAT_TRUST)
      expect(shape(suggestion)).toBe('b16 d24 b40 d48 b80')
      expectEveryDropToValidate(suggestion, analysis.beatCount)
    }
  })

  it('keeps to a downbeat the human gave, and to their meter', () => {
    const three = features(classic, 3)
    const suggestion = suggestStructure(three, { beatsPerBar: 3, beatUnit: 4, downbeatOffset: 0 })
    expect(suggestion.meter).toEqual<Meter>({ beatsPerBar: 3, beatUnit: 4, downbeatOffset: 0 })
    expect(suggestion.downbeatConfidence).toBe(1)
    expect(shape(suggestion)).toBe('b16 d24 b40 d48 b80')
    expect(suggestion.markers.every((m) => m.beat % 3 === 0)).toBe(true)
  })

  it('places a Break on a phrase line when a Drop has none after it, and says so', () => {
    const analysis = features([['drums', 16], ['break', 16], ['drop', 48]])
    const suggestion = suggestStructure(analysis)
    expect(shape(suggestion)).toBe('b16 d32 b64?')
    expect(suggestion.notes.join(' ')).toMatch(/check it by ear/i)
    expectEveryDropToValidate(suggestion, analysis.beatCount)
  })

  it('places a Break before a Drop that comes straight out of the intro', () => {
    const analysis = features([['drums', 32], ['drop', 32], ['break', 16], ['drums', 8]])
    const suggestion = suggestStructure(analysis)
    expect(shape(suggestion)).toBe('b16? d32 b64')
    expectEveryDropToValidate(suggestion, analysis.beatCount)
  })

  it('moves a boundary one bar off the phrase grid back onto it', () => {
    // A one-bar fill before each drop: the audio changes a bar early, the section does not.
    const withFills: [Kind, number][] = [['drums', 16], ['break', 7], ['drop', 1], ['drop', 16], ['break', 7], ['drop', 1], ['drop', 16], ['break', 8], ['drums', 8]]
    expect(shape(suggestStructure(features(withFills)))).toBe('b16 d24 b40 d48 b64')
  })

  it('suggests nothing for a record too short to have sections', () => {
    const suggestion = suggestStructure(features([['drums', 4], ['drop', 4]]))
    expect(suggestion.markers).toEqual([])
    expect(suggestion.primeCandidates).toEqual([])
    expect(suggestion.confidence).toBe(0)
    expect(suggestion.notes.length).toBeGreaterThan(0)
  })

  it('suggests nothing for an empty or featureless analysis', () => {
    expect(suggestStructure({ beatEnergy: { low: [], mid: [], high: [] }, lowPattern: [], beatCount: 0 }).markers).toEqual([])
    const flat = features([['drop', 96]])
    const suggestion = suggestStructure(flat)
    expect(suggestion.markers).toEqual([])
    expect(suggestion.notes.join(' ')).toMatch(/no section stood out/i)
  })

  it('does not change its input and gives the same answer twice', () => {
    const analysis = features(classic)
    const copy = JSON.stringify(analysis)
    const first = suggestStructure(analysis)
    expect(JSON.stringify(analysis)).toBe(copy)
    expect(suggestStructure(analysis)).toEqual(first)
  })

  it('every suggested Drop validates as the Prime Drop, whatever the structure (300 random records)', () => {
    const rng = seededRng(20261213)
    const kinds: Kind[] = ['drums', 'break', 'drop']
    const lengths = [4, 4, 8, 8, 12, 16, 16, 32, 5, 7]
    for (let round = 0; round < 300; round++) {
      const sections: [Kind, number][] = []
      const count = 2 + Math.floor(rng() * 9)
      for (let i = 0; i < count; i++) sections.push([kinds[Math.floor(rng() * 3)], lengths[Math.floor(rng() * lengths.length)]])
      const beatsPerBar = [3, 4, 4, 4, 6][Math.floor(rng() * 5)]
      const analysis = features(sections, beatsPerBar, Math.floor(rng() * beatsPerBar))
      // A little measurement noise, so sections are not perfectly flat.
      for (const band of ['low', 'mid', 'high'] as const) analysis.beatEnergy[band] = analysis.beatEnergy[band].map((v) => Math.max(0, Math.min(1, v + (rng() - 0.5) * 0.08)))
      const suggestion = suggestStructure(analysis, { beatsPerBar })
      const beats = suggestion.markers.map((m) => m.beat)
      expect(new Set(beats).size).toBe(beats.length)
      expect([...beats].sort((a, b) => a - b)).toEqual(beats)
      expect(beats.every((b) => Number.isInteger(b) && b >= 0 && b < analysis.beatCount && (b - suggestion.meter.downbeatOffset) % beatsPerBar === 0)).toBe(true)
      expect(suggestion.primeCandidates.length).toBe(suggestion.markers.filter((m) => m.kind === 'drop').length)
      expectEveryDropToValidate(suggestion, analysis.beatCount)
    }
  })
})

describe('suggestStructure on rendered audio', () => {
  it('recovers the demo synth exactly from its own detected grid', () => {
    const track = synthesizeDemoTrack({
      bpm: 126,
      bars: 0,
      keyTonic: 9,
      mode: 'minor',
      seed: 7,
      sampleRate: 22050,
      firstBeatSec: 0.08 + 60 / 126,
      structure: [
        { kind: 'intro', bars: 8 },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16 },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16 },
        { kind: 'outro', bars: 8 },
      ],
    })
    const { analysis } = analyzeRecord({ recordId: 'demo', channels: track.channels, sampleRate: track.sampleRate })
    const suggestion = suggestStructure(analysis)
    // One beat of silence leads in, and the detected grid starts inside it: bars start on beat 1.
    expect(suggestion.meter.downbeatOffset).toBe(1)
    expect(suggestion.downbeatConfidence).toBeGreaterThanOrEqual(DOWNBEAT_TRUST)
    expect(suggestion.markers.map((m) => `${m.kind[0]}${m.beat - 1}`)).toEqual(track.markers.map((m) => `${m.kind[0]}${m.beat}`))
    expectEveryDropToValidate(suggestion, analysis.beatCount, analysis.suggestedGrid)
  })

  /**
   * Structures real records have and the demo synth does not. The meter is the human's to set (README 8b), so
   * records not in 4/4 are analysed against their true grid; so is the broken-beat record, whose detected
   * grid locks onto the off-beat (a limit of the tempo detector, not of the suggestions).
   */
  it.each(REALISTIC_CASES.map((c) => [c.name, c] as const))('%s: every label a DJ would set, nothing else, and any Drop can be the Prime Drop', (_name, c) => {
    const track = arrange({ ...c.options, sampleRate: 22050 })
    const trueGrid = track.beatsPerBar !== 4 || c.name === 'broken-beat'
    const { analysis } = analyzeRecord({ recordId: c.name, channels: track.channels, sampleRate: track.sampleRate, ...(trueGrid ? { grid: track.grid } : {}) })
    const grid = trueGrid ? track.grid : analysis.suggestedGrid
    expect(grid).toBeDefined()
    if (!grid) return
    if (!trueGrid) expect(grid.bpm).toBeCloseTo(c.options.bpm, 1)
    const suggestion = suggestStructure(analysis, { beatsPerBar: track.beatsPerBar })
    const got = suggestion.boundaries.filter((b) => !b.inferred).map((b) => `${b.kind} ${b.beat}`)
    for (const truth of track.truth) {
      const found = suggestion.boundaries.find((b) => b.beat === truth.beat)
      expect(found, `${truth.kind} at beat ${truth.beat} (got ${got.join(', ')})`).toBeDefined()
      expect(found?.kind).toBe(truth.kind)
    }
    // Anything beyond the truth must be a mix point the function itself calls inferred, never a claimed section.
    const extra = suggestion.boundaries.filter((b) => !track.truth.some((t) => t.beat === b.beat))
    expect(extra.every((b) => b.inferred)).toBe(true)
    expect(extra.length).toBeLessThanOrEqual(1)
    expect(track.truth.filter((t) => t.kind === 'drop').map((t) => t.beat)).toContain(suggestion.primeCandidates[0]?.beat)
    expect(suggestion.primeCandidates.slice(0, 3).map((p) => p.beat)).toContain(c.primeBeat)
    expectEveryDropToValidate(suggestion, analysis.beatCount, grid)
  })

  it('suggests little for a record that is one groove from start to end, and what it suggests still validates', () => {
    const track = arrange({ ...NO_STRUCTURE, sampleRate: 22050 })
    const { analysis } = analyzeRecord({ recordId: 'groove', channels: track.channels, sampleRate: track.sampleRate })
    const suggestion = suggestStructure(analysis)
    expect(suggestion.markers.length).toBeLessThanOrEqual(3)
    expectEveryDropToValidate(suggestion, analysis.beatCount, analysis.suggestedGrid)
  })
})
