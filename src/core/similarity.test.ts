import { describe, expect, it } from 'vitest'
import { barSimilarity, meanBandEnergy, meanEnergyByBand, normalisedCorrelation } from './similarity'
import { KICK_PATTERNS } from './testing/fixtures'

function repeat(bar: readonly number[], bars: number): { lowPattern: number[] } {
  const lowPattern: number[] = []
  for (let i = 0; i < bars; i++) lowPattern.push(...bar)
  return { lowPattern }
}

describe('normalisedCorrelation', () => {
  it('is 1 for identical shapes regardless of level, 0 for flat or opposite ones', () => {
    const a = KICK_PATTERNS[1]
    expect(normalisedCorrelation(a, a)).toBeCloseTo(1, 9)
    expect(normalisedCorrelation(a, a.map((v) => v * 0.2 + 0.1))).toBeCloseTo(1, 9)
    expect(normalisedCorrelation(a, a.map((v) => 1 - v))).toBe(0)
    expect(normalisedCorrelation(a, new Array(16).fill(0.5))).toBe(0)
    expect(normalisedCorrelation([], [])).toBe(0)
  })
})

describe('barSimilarity', () => {
  it('returns one value per bar and finds where patterns agree', () => {
    const outgoing = { lowPattern: [...repeat(KICK_PATTERNS[0], 2).lowPattern, ...repeat(KICK_PATTERNS[2], 2).lowPattern] }
    const incoming = repeat(KICK_PATTERNS[2], 4)
    const result = barSimilarity({ outgoing, outgoingBeat: 0, incoming, incomingBeat: 0, windowBeats: 16, beatsPerBar: 4 })
    expect(result).toHaveLength(4)
    expect(result[2]).toBeCloseTo(1, 9)
    expect(result[3]).toBeCloseTo(1, 9)
    expect(result[0]).toBeLessThan(0.9)
    for (const v of result) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('respects the aligned beat offsets', () => {
    const outgoing = { lowPattern: [...repeat(KICK_PATTERNS[0], 3).lowPattern, ...repeat(KICK_PATTERNS[3], 1).lowPattern] }
    const incoming = { lowPattern: [...repeat(KICK_PATTERNS[1], 5).lowPattern, ...repeat(KICK_PATTERNS[3], 1).lowPattern] }
    const result = barSimilarity({ outgoing, outgoingBeat: 12, incoming, incomingBeat: 20, windowBeats: 4, beatsPerBar: 4 })
    expect(result).toEqual([expect.closeTo(1, 9)])
  })

  it('handles windows running past the end of either pattern', () => {
    const outgoing = repeat(KICK_PATTERNS[0], 2)
    const incoming = repeat(KICK_PATTERNS[0], 8)
    const result = barSimilarity({ outgoing, outgoingBeat: 4, incoming, incomingBeat: 0, windowBeats: 16, beatsPerBar: 4 })
    expect(result).toHaveLength(4)
    expect(result[0]).toBeCloseTo(1, 9)
    expect(result.slice(1)).toEqual([0, 0, 0])
    // a partial last bar still counts as a bar
    expect(barSimilarity({ outgoing: incoming, outgoingBeat: 0, incoming, incomingBeat: 0, windowBeats: 10, beatsPerBar: 4 })).toHaveLength(3)
  })

  it('is empty for an empty window and zero without analysis', () => {
    const p = repeat(KICK_PATTERNS[0], 2)
    expect(barSimilarity({ outgoing: p, outgoingBeat: 0, incoming: p, incomingBeat: 0, windowBeats: 0, beatsPerBar: 4 })).toEqual([])
    expect(barSimilarity({ outgoing: undefined, outgoingBeat: 0, incoming: p, incomingBeat: 0, windowBeats: 8, beatsPerBar: 4 })).toEqual([0, 0])
    expect(barSimilarity({ outgoing: p, outgoingBeat: -100, incoming: p, incomingBeat: 0, windowBeats: 8, beatsPerBar: 4 })).toEqual([0, 0])
  })
})

describe('band energy helpers', () => {
  const analysis = { beatEnergy: { low: [1, 1, 0, 0], mid: [0.5, 0.5, 0.5, 0.5], high: [0, 0.2, 0.4, 0.6] } }
  it('averages a beat range and clamps it to the audio', () => {
    expect(meanBandEnergy(analysis, 'low', 0, 2)).toBe(1)
    expect(meanBandEnergy(analysis, 'low', 0, 4)).toBe(0.5)
    expect(meanBandEnergy(analysis, 'low', 2, 100)).toBe(0)
    expect(meanBandEnergy(analysis, 'high', -5, 2)).toBeCloseTo(0.1)
    expect(meanBandEnergy(analysis, 'mid', 4, 8)).toBe(0)
    expect(meanBandEnergy(analysis, 'mid', 3, 1)).toBe(0)
    expect(meanEnergyByBand(analysis, 0, 4)).toEqual({ low: 0.5, mid: 0.5, high: expect.closeTo(0.3, 9) })
  })
})
