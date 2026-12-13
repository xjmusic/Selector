import { describe, expect, it } from 'vitest'
import { bucketRange, bucketSize, columnMapping, peakOf } from './waveCols'

const prime = { preprimeBreakBeat: 32, primeDropBeat: 64, postprimeBreakBeat: 128, mixInBeats: 32, primeBeats: 64, mixOutBeats: 64 }

describe('columnMapping', () => {
  it('lands record beats on master beats through the grid and the anchor', () => {
    // 120 BPM: half a second per beat; 100 columns per second: 50 columns per beat.
    const mapping = columnMapping({ anchorMasterBeat: 200, prime }, { bpm: 120, firstBeatSec: 0.25 }, 100)
    expect(mapping.colsPerBeat).toBeCloseTo(50)
    // The Preprime Break (record beat 32, at 16.25 s) sounds on the anchor.
    expect(mapping.colOfBeat(200)).toBeCloseTo(1625)
    // The Prime Drop, 32 beats later.
    expect(mapping.colOfBeat(232)).toBeCloseTo(1625 + 32 * 50)
    expect(mapping.beatOfCol(mapping.colOfBeat(217.3))).toBeCloseTo(217.3)
  })

  it('is independent of the session tempo: one record beat is one master beat', () => {
    const slow = columnMapping({ anchorMasterBeat: 0, prime }, { bpm: 100, firstBeatSec: 0 }, 100)
    expect(slow.colOfBeat(1) - slow.colOfBeat(0)).toBeCloseTo(60)
  })
})

describe('buckets', () => {
  it('merges a power of two of columns, never less than one', () => {
    expect(bucketSize(0.3)).toBe(1)
    expect(bucketSize(1)).toBe(1)
    expect(bucketSize(3.9)).toBe(2)
    expect(bucketSize(4)).toBe(4)
    expect(bucketSize(9)).toBe(8)
    expect(bucketSize(Number.NaN)).toBe(1)
  })

  it('aligns buckets to the waveform, so scrolling does not change which columns merge', () => {
    const mapping = columnMapping({ anchorMasterBeat: 0, prime: { ...prime, preprimeBreakBeat: 0 } }, { bpm: 120, firstBeatSec: 0 }, 100)
    const a = bucketRange(mapping, 10, 20, 10, 100000)
    const b = bucketRange(mapping, 10.013, 20.013, 10, 100000)
    expect(a.bucket).toBe(4)
    expect(b.bucket).toBe(4)
    expect(a.first * a.bucket).toBeLessThanOrEqual(mapping.colOfBeat(10))
    expect((a.end - 1) * a.bucket).toBeGreaterThanOrEqual(mapping.colOfBeat(20) - a.bucket)
    expect(Math.abs(a.first - b.first)).toBeLessThanOrEqual(1)
  })

  it('stays inside the data', () => {
    const mapping = columnMapping({ anchorMasterBeat: 0, prime: { ...prime, preprimeBreakBeat: 0 } }, { bpm: 120, firstBeatSec: 0 }, 100)
    const range = bucketRange(mapping, -50, 1000, 10, 1000)
    expect(range.first).toBe(0)
    expect(range.end * range.bucket).toBeLessThan(1000 + range.bucket)
    const beyond = bucketRange(mapping, 5000, 6000, 10, 1000)
    expect(beyond.end - beyond.first).toBe(0)
  })
})

describe('peakOf', () => {
  it('takes the maximum of the half-open range, treating out-of-range as silence', () => {
    const data = Uint8Array.from([1, 9, 3, 200, 5])
    expect(peakOf(data, 0, 3)).toBe(9)
    expect(peakOf(data, 3, 4)).toBe(200)
    expect(peakOf(data, -10, 2)).toBe(9)
    expect(peakOf(data, 4, 99)).toBe(5)
    expect(peakOf(data, 7, 9)).toBe(0)
    expect(peakOf(data, 2, 2)).toBe(0)
  })
})
