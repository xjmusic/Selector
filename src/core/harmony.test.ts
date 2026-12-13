import { describe, expect, it } from 'vitest'
import type { KeyEstimate } from '@shared/types'
import {
  camelotCompatibility,
  camelotDistance,
  camelotOf,
  chromaSimilarity,
  harmonicCompatibility,
  parseCamelot,
} from './harmony'
import { chromaFor } from './testing/fixtures'

function key(tonic: number, mode: 'major' | 'minor', confidence = 1): KeyEstimate {
  return { tonic, mode, camelot: camelotOf(tonic, mode), confidence, chroma: chromaFor(tonic, mode) }
}

describe('camelot', () => {
  it('maps keys to the standard wheel', () => {
    expect(camelotOf(0, 'major')).toBe('8B')
    expect(camelotOf(9, 'minor')).toBe('8A')
    expect(camelotOf(7, 'major')).toBe('9B')
    expect(camelotOf(4, 'minor')).toBe('9A')
    expect(camelotOf(11, 'major')).toBe('1B')
    expect(camelotOf(8, 'minor')).toBe('1A')
    expect(camelotOf(5, 'major')).toBe('7B')
    expect(camelotOf(6, 'major')).toBe('2B')
    expect(camelotOf(3, 'minor')).toBe('2A')
  })

  it('covers all 24 codes exactly once', () => {
    const codes = new Set<string>()
    for (let t = 0; t < 12; t++) {
      codes.add(camelotOf(t, 'major'))
      codes.add(camelotOf(t, 'minor'))
    }
    expect(codes.size).toBe(24)
    for (const code of codes) expect(parseCamelot(code)).toBeDefined()
  })

  it('measures distance round the wheel', () => {
    expect(camelotDistance('8A', '8A')).toBe(0)
    expect(camelotDistance('8A', '9A')).toBe(1)
    expect(camelotDistance('12A', '1A')).toBe(1)
    expect(camelotDistance('8A', '8B')).toBe(1)
    expect(camelotDistance('8A', '9B')).toBe(2)
    expect(camelotDistance('8A', '2A')).toBe(6)
    expect(camelotDistance('8A', 'nonsense')).toBe(7)
    expect(camelotDistance('1A', '7B')).toBe(camelotDistance('7B', '1A'))
  })

  it('ranks the classic moves in the expected order', () => {
    const same = camelotCompatibility('8A', '8A')
    const adjacent = camelotCompatibility('8A', '9A')
    const relative = camelotCompatibility('8A', '8B')
    const diagonal = camelotCompatibility('8A', '9B')
    const twoSteps = camelotCompatibility('8A', '10A')
    const tritone = camelotCompatibility('8A', '2A')
    expect(same).toBe(1)
    expect(adjacent).toBeGreaterThan(0.8)
    expect(relative).toBeGreaterThan(0.8)
    expect(diagonal).toBeLessThan(relative)
    expect(diagonal).toBeGreaterThan(0.4)
    expect(twoSteps).toBeGreaterThan(0.4)
    expect(twoSteps).toBeLessThan(adjacent)
    expect(tritone).toBeLessThan(0.1)
    for (let n = 1; n <= 12; n++) {
      for (const letter of ['A', 'B']) {
        const value = camelotCompatibility('8A', `${n}${letter}`)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('harmonicCompatibility', () => {
  it('is 1 for the same confident key and stays within 0..1 for every pair', () => {
    expect(harmonicCompatibility(key(9, 'minor'), key(9, 'minor'))).toBeCloseTo(1, 9)
    for (let a = 0; a < 12; a++) {
      for (let b = 0; b < 12; b++) {
        for (const mode of ['major', 'minor'] as const) {
          const value = harmonicCompatibility(key(a, 'minor'), key(b, mode))
          expect(value).toBeGreaterThanOrEqual(0)
          expect(value).toBeLessThanOrEqual(1)
        }
      }
    }
  })

  it('prefers compatible keys and puts the tritone last', () => {
    const from = key(9, 'minor') // 8A
    const scores = {
      same: harmonicCompatibility(from, key(9, 'minor')),
      adjacent: harmonicCompatibility(from, key(4, 'minor')), // 9A
      relative: harmonicCompatibility(from, key(0, 'major')), // 8B
      twoSteps: harmonicCompatibility(from, key(11, 'minor')), // 10A
      tritone: harmonicCompatibility(from, key(3, 'minor')), // 2A
    }
    expect(scores.same).toBeGreaterThan(scores.adjacent)
    expect(scores.adjacent).toBeGreaterThan(scores.twoSteps)
    expect(scores.relative).toBeGreaterThan(scores.twoSteps)
    expect(scores.twoSteps).toBeGreaterThan(scores.tritone)
    for (let t = 0; t < 12; t++) {
      expect(harmonicCompatibility(from, key(t, 'minor'))).toBeGreaterThanOrEqual(scores.tritone)
    }
  })

  it('lets an uncertain key pull the verdict towards neutral', () => {
    const from = key(9, 'minor')
    const clashSure = harmonicCompatibility(from, key(3, 'minor', 1))
    const clashUnsure = harmonicCompatibility(from, key(3, 'minor', 0.05))
    const matchSure = harmonicCompatibility(from, key(9, 'minor', 1))
    const matchUnsure = harmonicCompatibility(from, key(9, 'minor', 0.05))
    expect(clashUnsure).toBeGreaterThan(clashSure)
    expect(matchUnsure).toBeLessThan(matchSure)
    expect(matchSure - clashSure).toBeGreaterThan(matchUnsure - clashUnsure)
  })

  it('survives malformed chroma', () => {
    const broken = { ...key(9, 'minor'), chroma: [] }
    expect(chromaSimilarity(broken.chroma, key(9, 'minor').chroma)).toBeUndefined()
    expect(chromaSimilarity(new Array(12).fill(1 / 12), key(9, 'minor').chroma)).toBeUndefined()
    expect(harmonicCompatibility(broken, key(9, 'minor'))).toBeCloseTo(1, 9)
    expect(Number.isFinite(harmonicCompatibility({ ...broken, confidence: Number.NaN }, key(2, 'major')))).toBe(true)
  })
})
