import { describe, expect, it } from 'vitest'
import { synthesizeDemoTrack } from './synth'
import { peak, rms } from './util'

function same(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

describe('synthesizeDemoTrack', () => {
  const options = { bpm: 126, bars: 16, keyTonic: 9, mode: 'minor' as const, seed: 7 }

  it('is deterministic for a seed and different across seeds', () => {
    const a = synthesizeDemoTrack(options)
    const b = synthesizeDemoTrack(options)
    const c = synthesizeDemoTrack({ ...options, seed: 8 })
    expect(a.channels).toHaveLength(2)
    expect(same(a.channels[0], b.channels[0])).toBe(true)
    expect(same(a.channels[1], b.channels[1])).toBe(true)
    expect(same(a.channels[0], c.channels[0])).toBe(false)
  })

  it('has exactly the requested length, grid and level', () => {
    const track = synthesizeDemoTrack({ ...options, firstBeatSec: 0.25 })
    expect(track.sampleRate).toBe(44100)
    expect(track.grid).toEqual({ bpm: 126, firstBeatSec: 0.25 })
    const expected = Math.round((0.25 + (16 * 4 * 60) / 126) * 44100)
    expect(track.channels[0].length).toBe(expected)
    expect(track.channels[1].length).toBe(expected)
    const pk = Math.max(peak(track.channels[0]), peak(track.channels[1]))
    expect(pk).toBeGreaterThan(0.85)
    expect(pk).toBeLessThanOrEqual(0.8911)
    // The lead-in is silent.
    expect(peak(track.channels[0].subarray(0, Math.floor(0.25 * 44100) - 1))).toBe(0)
    // It is a stereo record, not dual mono.
    let differs = false
    for (let i = 0; i < expected && !differs; i++) differs = track.channels[0][i] !== track.channels[1][i]
    expect(differs).toBe(true)
  })

  it('lays out intro, break, drop, break, drop, outro with a valid prime drop', () => {
    const track = synthesizeDemoTrack({ ...options, bars: 64 })
    expect(track.sections.map((s) => s.kind)).toEqual(['intro', 'break', 'drop', 'break', 'drop', 'outro'])
    expect(track.sections.map((s) => (s.endBeat - s.startBeat) / 4)).toEqual([8, 8, 16, 8, 16, 8])
    expect(track.sections[track.sections.length - 1].endBeat).toBe(64 * 4)
    expect(track.markers).toEqual([
      { beat: 32, kind: 'break' },
      { beat: 64, kind: 'drop' },
      { beat: 128, kind: 'break' },
      { beat: 160, kind: 'drop' },
      { beat: 224, kind: 'break' },
    ])
    // README 8d: the prime drop needs a break before and after it.
    expect(track.primeDropBeat).toBe(160)
    expect(track.markers.some((m) => m.kind === 'break' && m.beat < track.primeDropBeat)).toBe(true)
    expect(track.markers.some((m) => m.kind === 'break' && m.beat > track.primeDropBeat)).toBe(true)
  })

  it.each([6, 7, 16, 17, 30, 96])('splits %i bars exactly', (bars) => {
    const track = synthesizeDemoTrack({ ...options, bars, sampleRate: 8000 })
    const total = track.sections.reduce((a, s) => a + (s.endBeat - s.startBeat), 0)
    expect(total).toBe(bars * 4)
    for (const s of track.sections) expect(s.endBeat).toBeGreaterThan(s.startBeat)
  })

  it('honours a custom structure and an explicit prime drop', () => {
    const track = synthesizeDemoTrack({
      ...options,
      sampleRate: 22050,
      structure: [
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 4, prime: true },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 4 },
        { kind: 'outro', bars: 2 },
      ],
    })
    expect(track.channels[0].length).toBe(Math.round(((14 * 4 * 60) / 126) * 22050))
    expect(track.markers[0]).toEqual({ beat: 0, kind: 'break' })
    expect(track.primeDropBeat).toBe(8)
    const none = synthesizeDemoTrack({ ...options, sampleRate: 8000, structure: [{ kind: 'intro', bars: 2 }] })
    expect(none.primeDropBeat).toBe(-1)
    expect(none.markers).toEqual([])
  })

  it('drops the kick and bass in breaks', () => {
    const track = synthesizeDemoTrack({ ...options, bars: 32 })
    const sr = track.sampleRate
    const beat = (60 / 126) * sr
    const level = (kind: string): number => {
      const s = track.sections.find((x) => x.kind === kind)!
      return rms(track.channels[0], Math.round(s.startBeat * beat), Math.round(s.endBeat * beat))
    }
    expect(level('drop')).toBeGreaterThan(2 * level('break'))
    expect(level('break')).toBeGreaterThan(0)
  })

  it('rejects impossible requests', () => {
    expect(() => synthesizeDemoTrack({ ...options, bars: 3 })).toThrow()
    expect(() => synthesizeDemoTrack({ ...options, bpm: 0 })).toThrow()
  })
})
