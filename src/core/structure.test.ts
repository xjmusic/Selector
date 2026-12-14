import { describe, expect, it } from 'vitest'
import type { Marker, Preparation } from '@shared/types'
import { analysisKeyFor } from './grid'
import { analyzeStructure, isPlayable, isTooShortToMix, playabilityOf, recordStatus } from './structure'
import { buildRecord, randomSpec, seededRng, standardSpec } from './testing/fixtures'

const codes = (prep: Preparation, beatCount: number, severity: 'error' | 'warning'): string[] =>
  analyzeStructure(prep, beatCount)
    .issues.filter((i) => i.severity === severity)
    .map((i) => i.code)

function basePrep(markers: Marker[], primeDropMarkerId?: string): Preparation {
  return {
    grid: { bpm: 126, firstBeatSec: 0 },
    meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
    markers,
    primeDropMarkerId,
    confirmed: true,
  }
}

const good: Marker[] = [
  { id: 'a', beat: 32, kind: 'drop' },
  { id: 'b', beat: 96, kind: 'break' },
  { id: 'c', beat: 128, kind: 'drop' },
  { id: 'd', beat: 192, kind: 'break' },
  { id: 'e', beat: 224, kind: 'drop' },
  { id: 'f', beat: 288, kind: 'break' },
]

describe('analyzeStructure — validation (README 8a–8d)', () => {
  it('accepts a well-formed record with no issues at all', () => {
    const s = analyzeStructure(basePrep(good, 'c'), 320)
    expect(s.issues).toEqual([])
    expect(s.valid).toBe(true)
    expect(s.beatCount).toBe(320)
    expect(s.prime).toEqual({
      preprimeBreakBeat: 96,
      primeDropBeat: 128,
      postprimeBreakBeat: 192,
      mixInBeats: 32,
      primeBeats: 64,
      mixOutBeats: 128,
      // the next Drop (beat 224) ends the mix out of this record
      postprimeBreakBeats: 32,
    })
  })

  it('warns when the Postprime Break is shorter than a comfortable runway before the next Drop', () => {
    const shortBreak: Marker[] = [...good.slice(0, 4), { id: 'e', beat: 208, kind: 'drop' }, { id: 'f', beat: 288, kind: 'break' }]
    const s = analyzeStructure(basePrep(shortBreak, 'c'), 320)
    expect(s.prime?.postprimeBreakBeats).toBe(16)
    const issue = s.issues.find((i) => i.code === 'runway.postprime.short')
    expect(issue?.message).toMatch(/only 4 bars before the next Drop/)
    expect(s.valid).toBe(true)
  })

  it('reports grid and meter errors', () => {
    expect(codes({ ...basePrep(good, 'c'), grid: undefined }, 320, 'error')).toContain('grid.missing')
    for (const bpm of [39.9, 250.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(codes({ ...basePrep(good, 'c'), grid: { bpm, firstBeatSec: 0 } }, 320, 'error')).toContain('grid.bpm')
    }
    expect(codes({ ...basePrep(good, 'c'), grid: { bpm: 40, firstBeatSec: 0 } }, 320, 'error')).toEqual([])
    expect(codes({ ...basePrep(good, 'c'), grid: { bpm: 250, firstBeatSec: 0 } }, 320, 'error')).toEqual([])
    expect(codes({ ...basePrep(good, 'c'), meter: undefined }, 320, 'error')).toContain('meter.missing')
    expect(codes({ ...basePrep(good, 'c'), meter: { beatsPerBar: 0, beatUnit: 4, downbeatOffset: 0 } }, 320, 'error')).toContain('meter.beatsPerBar')
    for (const downbeatOffset of [-1, 4, 1.5]) {
      expect(codes({ ...basePrep(good, 'c'), meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset } }, 320, 'error')).toContain('meter.downbeatOffset')
    }
  })

  it('reports marker placement errors', () => {
    const withBad = (extra: Marker): string[] => codes(basePrep([...good, extra], 'c'), 320, 'error')
    expect(withBad({ id: 'x', beat: 1.5, kind: 'drop' })).toEqual(['marker.beat.invalid'])
    expect(withBad({ id: 'x', beat: -4, kind: 'drop' })).toEqual(['marker.beat.invalid'])
    expect(withBad({ id: 'x', beat: 320, kind: 'break' })).toEqual(['marker.beat.beyond'])
    expect(withBad({ id: 'x', beat: 96, kind: 'drop' })).toEqual(['marker.duplicate'])
    // an unknown beat count cannot condemn a marker for being too late
    expect(codes(basePrep([...good, { id: 'x', beat: 5000, kind: 'break' }], 'c'), 0, 'error')).toEqual([])
  })

  it('enforces the Prime Drop rules', () => {
    expect(codes(basePrep(good), 320, 'error')).toEqual(['prime.missing'])
    expect(codes(basePrep(good, 'b'), 320, 'error')).toEqual(['prime.notDrop'])
    expect(codes(basePrep(good, 'gone'), 320, 'error')).toEqual(['prime.notDrop'])
    expect(codes(basePrep(good, 'a'), 320, 'error')).toEqual(['prime.noBreakBefore'])
    const noAfter: Marker[] = [...good.slice(0, 5)]
    expect(codes(basePrep(noAfter, 'e'), 320, 'error')).toEqual(['prime.noBreakAfter'])
    expect(codes(basePrep([{ id: 'only', beat: 16, kind: 'drop' }], 'only'), 320, 'error')).toEqual([
      'prime.noBreakBefore',
      'prime.noBreakAfter',
    ])
    expect(analyzeStructure(basePrep(good, 'a'), 320).prime).toBeUndefined()
  })

  it('uses the nearest breaks around the Prime Drop', () => {
    const markers: Marker[] = [
      { id: 'b0', beat: 16, kind: 'break' },
      { id: 'b1', beat: 48, kind: 'break' },
      { id: 'd0', beat: 64, kind: 'drop' },
      { id: 'p', beat: 96, kind: 'drop' },
      { id: 'd1', beat: 160, kind: 'drop' },
      { id: 'b2', beat: 192, kind: 'break' },
      { id: 'b3', beat: 224, kind: 'break' },
    ]
    const s = analyzeStructure(basePrep(markers, 'p'), 256)
    expect(s.valid).toBe(true)
    expect(s.prime?.preprimeBreakBeat).toBe(48)
    expect(s.prime?.postprimeBreakBeat).toBe(192)
    expect(s.sections.map((x) => x.role)).toEqual(['intro', 'break', 'preprime-break', 'drop', 'prime-drop', 'drop', 'postprime-break', 'break'])
  })

  it('warns about oddities without invalidating the record', () => {
    const odd: Marker[] = [
      { id: 'a', beat: 0, kind: 'break' },
      { id: 'b', beat: 18, kind: 'drop' },
      { id: 'c', beat: 56, kind: 'break' },
    ]
    const s = analyzeStructure(basePrep(odd, 'b'), 80)
    expect(s.valid).toBe(true)
    const warnings = s.issues.filter((i) => i.severity === 'warning').map((i) => i.code)
    expect(warnings).toContain('marker.offBar')
    expect(warnings).toContain('section.phrase')
    expect(warnings).toContain('markers.count')
    expect(warnings).toContain('intro.none')
    expect(warnings).toContain('runway.mixIn.short')
    expect(warnings).toContain('runway.mixOut.short')
    const many: Marker[] = Array.from({ length: 21 }, (_, i) => ({ id: `m${i}`, beat: 16 + i * 16, kind: i % 2 ? 'drop' : 'break' }) as Marker)
    expect(codes(basePrep(many, 'm1'), 400, 'warning')).toContain('markers.count')
  })

  it('says a stab is too short to mix, once, instead of listing everything it lacks', () => {
    // 12 s at 126 BPM: 25 beats, about 6 bars.
    const s = analyzeStructure(basePrep([]), 25)
    expect(s.valid).toBe(false)
    expect(s.issues.map((i) => i.code)).toEqual(['record.tooShort'])
    expect(s.issues[0].message).toMatch(/^Too short to mix \(0:12\)/)
    expect(isTooShortToMix(12, 126)).toBe(true)
    expect(isTooShortToMix(12, undefined)).toBe(true)
    // a 46-second jingle still counts as a record
    expect(isTooShortToMix(46, 100)).toBe(false)
    expect(isTooShortToMix(undefined, 126)).toBe(false)
    // 12 bars, one phrase each for the three parts, is the least that can be mixed
    expect(isTooShortToMix((12 * 4 * 60) / 126, 126)).toBe(false)
    expect(isTooShortToMix((11 * 4 * 60) / 126, 126)).toBe(true)
  })
})

describe('analyzeStructure — sections and insights (README 8e)', () => {
  it('derives contiguous sections that cover the whole record', () => {
    const rng = seededRng(7)
    for (let i = 0; i < 100; i++) {
      const { record, analysis } = buildRecord(randomSpec(`r${i}`, rng))
      const s = analyzeStructure(record.prep, analysis.beatCount, analysis)
      expect(s.valid).toBe(true)
      expect(s.sections[0].startBeat).toBe(0)
      expect(s.sections[s.sections.length - 1].endBeat).toBe(analysis.beatCount)
      s.sections.forEach((section, index) => {
        expect(section.index).toBe(index)
        expect(section.beats).toBe(section.endBeat - section.startBeat)
        expect(section.beats).toBeGreaterThan(0)
        expect(section.bars).toBe(section.beats / 4)
        if (index > 0) expect(section.startBeat).toBe(s.sections[index - 1].endBeat)
        expect(section.energy).toBeDefined()
      })
      expect(s.sections.filter((x) => x.role === 'prime-drop')).toHaveLength(1)
      expect(s.sections.filter((x) => x.role === 'preprime-break')).toHaveLength(1)
      expect(s.sections.filter((x) => x.role === 'postprime-break')).toHaveLength(1)
      expect(s.sections.some((x) => x.role === 'intro')).toBe(record.prep.markers[0].beat > 0)
      const p = s.prime
      expect(p).toBeDefined()
      if (!p) continue
      expect(p.preprimeBreakBeat + p.mixInBeats).toBe(p.primeDropBeat)
      expect(p.primeDropBeat + p.primeBeats).toBe(p.postprimeBreakBeat)
      expect(p.postprimeBreakBeat + p.mixOutBeats).toBe(analysis.beatCount)
    }
  })

  it('fills section energy from the analysis', () => {
    const { record, analysis } = buildRecord(standardSpec('x'))
    const s = analyzeStructure(record.prep, analysis.beatCount, analysis)
    const prime = s.sections.find((x) => x.role === 'prime-drop')
    const pre = s.sections.find((x) => x.role === 'preprime-break')
    expect(prime?.energy?.low).toBeCloseTo(0.9)
    expect(pre?.energy?.low).toBeCloseTo(0.15)
    expect(analyzeStructure(record.prep, analysis.beatCount).sections[0].energy).toBeUndefined()
  })

  it('writes informative insights', () => {
    const { record, analysis } = buildRecord(standardSpec('x', { tonic: 9, mode: 'minor' }))
    const text = analyzeStructure(record.prep, analysis.beatCount, analysis).insights.join('\n')
    expect(text).toContain('126.00 BPM in 4/4')
    expect(text).toContain('6 labels: 3 Drops and 3 Breaks')
    expect(text).toContain('Prime Drop at bar 33 (beat 128')
    expect(text).toContain('runs 16 bars')
    expect(text).toContain('Mix-in runway: 8 bars (15.2 s')
    expect(text).toContain('Mix-out runway: 32 bars')
    expect(text).toContain('2nd of 3 drops')
    expect(text).toContain('whole number of 4-bar phrases')
    expect(text).toContain('symmetric')
    expect(text).toContain('Drops carry more low end than breaks')
    expect(text).toContain('A minor (Camelot 8A)')
    expect(text).toContain('Energy peaks in the')
    // without analysis only the label-derived insights remain
    const bare = analyzeStructure(record.prep, analysis.beatCount).insights.join('\n')
    expect(bare).toContain('Mix-in runway')
    expect(bare).not.toContain('Camelot')
  })

  it('mentions problems in the insights of a broken record', () => {
    const s = analyzeStructure(basePrep(good), 320)
    expect(s.insights.join('\n')).toContain('must be fixed')
  })
})

describe('recordStatus / isPlayable', () => {
  it('walks wanted → acquired → prepared', () => {
    const { record, analysis } = buildRecord(standardSpec('x'))
    expect(recordStatus({ ...record, audio: undefined })).toBe('wanted')
    expect(recordStatus({ ...record, prep: { ...record.prep, confirmed: false } })).toBe('acquired')
    expect(recordStatus({ ...record, analysisKey: undefined })).toBe('acquired')
    expect(recordStatus({ ...record, analysisKey: analysisKeyFor({ bpm: 100, firstBeatSec: 0 }) })).toBe('acquired')
    expect(recordStatus({ ...record, prep: { ...record.prep, primeDropMarkerId: undefined } })).toBe('acquired')
    expect(recordStatus(record)).toBe('prepared')
    expect(isPlayable(record, analysis)).toBe(true)
  })

  it('explains why a record is not playable', () => {
    const { record, analysis } = buildRecord(standardSpec('x'))
    const reason = (r: typeof record, a: typeof analysis | null): string => {
      const p = playabilityOf(r, a)
      return p.playable ? '' : p.reason
    }
    expect(reason({ ...record, audio: undefined }, analysis)).toMatch(/no audio/)
    expect(reason({ ...record, prep: { ...record.prep, confirmed: false } }, analysis)).toMatch(/not confirmed/)
    expect(reason(record, null)).toMatch(/analysis missing/)
    expect(reason(record, { ...analysis, gridKey: 'other' })).toMatch(/stale/)
    expect(reason(record, { ...analysis, version: analysis.version + 1 })).toMatch(/stale/)
    expect(reason({ ...record, prep: { ...record.prep, primeDropMarkerId: undefined } }, analysis)).toMatch(/invalid structure/)
    expect(reason({ ...record, prep: { ...record.prep, grid: undefined } }, analysis)).toMatch(/grid/)
    expect(isPlayable(record, undefined)).toBe(false)
  })
})
