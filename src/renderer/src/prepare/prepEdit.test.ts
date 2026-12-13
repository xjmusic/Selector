import { describe, expect, it } from 'vitest'
import { beatToSec } from '@core/grid'
import { analyzeStructure } from '@core/structure'
import type { Preparation } from '@shared/types'
import {
  addMarker,
  deleteMarker,
  moveMarker,
  newMarkerId,
  samePrep,
  scaleTempo,
  setDownbeatAt,
  setFirstBeatAt,
  setGrid,
  setMarkerLabel,
  setMeter,
  setPrimeDrop,
  setTempo,
  nearestPhase,
  toggleMarkerKind,
} from './prepEdit'

const base: Preparation = {
  grid: { bpm: 120, firstBeatSec: 0.1 },
  meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
  markers: [
    { id: 'b1', beat: 16, kind: 'break' },
    { id: 'd1', beat: 48, kind: 'drop' },
    { id: 'b2', beat: 112, kind: 'break' },
  ],
  primeDropMarkerId: 'd1',
  confirmed: true,
}

describe('labels', () => {
  it('adds a label in beat order and withdraws the confirmation', () => {
    const { prep, markerId } = addMarker(base, 32, 'drop', 'x')
    expect(markerId).toBe('x')
    expect(prep.markers.map((m) => m.beat)).toEqual([16, 32, 48, 112])
    expect(prep.confirmed).toBe(false)
    expect(base.confirmed).toBe(true)
    expect(base.markers).toHaveLength(3)
  })
  it('never stacks two labels on a beat: the existing one changes kind', () => {
    const same = addMarker(base, 16, 'break', 'x')
    expect(same.prep).toBe(base)
    expect(same.markerId).toBe('b1')
    const changed = addMarker(base, 16, 'drop', 'x')
    expect(changed.markerId).toBe('b1')
    expect(changed.prep.markers).toHaveLength(3)
    expect(changed.prep.markers[0]).toMatchObject({ id: 'b1', kind: 'drop' })
  })
  it('rejects beats that are not whole and non-negative', () => {
    expect(addMarker(base, -1, 'drop').prep).toBe(base)
    expect(addMarker(base, 1.5, 'drop').prep).toBe(base)
  })
  it('moves a label, keeps the order, refuses an occupied beat', () => {
    const moved = moveMarker(base, 'b2', 8)
    expect(moved.markers.map((m) => m.id)).toEqual(['b2', 'b1', 'd1'])
    expect(moved.confirmed).toBe(false)
    expect(moveMarker(base, 'b2', 48)).toBe(base)
    expect(moveMarker(base, 'b2', 112)).toBe(base)
    expect(moveMarker(base, 'nope', 3)).toBe(base)
    expect(moveMarker(base, 'b2', -4)).toBe(base)
  })
  it('deleting the Prime Drop clears the designation', () => {
    const next = deleteMarker(base, 'd1')
    expect(next.markers.map((m) => m.id)).toEqual(['b1', 'b2'])
    expect('primeDropMarkerId' in next).toBe(false)
    expect(deleteMarker(base, 'b1').primeDropMarkerId).toBe('d1')
    expect(deleteMarker(base, 'nope')).toBe(base)
  })
  it('a Prime Drop turned into a Break is no longer prime', () => {
    const next = toggleMarkerKind(base, 'd1')
    expect(next.markers[1].kind).toBe('break')
    expect(next.primeDropMarkerId).toBeUndefined()
    expect(toggleMarkerKind(base, 'b1').primeDropMarkerId).toBe('d1')
  })
  it('only a Drop can be made the Prime Drop', () => {
    expect(setPrimeDrop(base, 'b1')).toBe(base)
    expect(setPrimeDrop(base, 'd1')).toBe(base)
    const two = addMarker(base, 80, 'drop', 'd2').prep
    const next = setPrimeDrop({ ...two, confirmed: true }, 'd2')
    expect(next.primeDropMarkerId).toBe('d2')
    expect(next.confirmed).toBe(false)
  })
  it('label text does not withdraw the confirmation', () => {
    const next = setMarkerLabel(base, 'd1', '  the big one ')
    expect(next.markers[1].label).toBe('the big one')
    expect(next.confirmed).toBe(true)
    expect(setMarkerLabel(next, 'd1', 'the big one')).toBe(next)
    const cleared = setMarkerLabel(next, 'd1', ' ')
    expect('label' in cleared.markers[1]).toBe(false)
  })
  it('makes distinct ids the main process accepts', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newMarkerId()))
    expect(ids.size).toBe(200)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9._:-]+$/)
  })
  it('the edited preparation is what core validates', () => {
    expect(analyzeStructure(base, 200).valid).toBe(true)
    const broken = deleteMarker(base, 'b2')
    expect(analyzeStructure(broken, 200).issues.map((i) => i.code)).toContain('prime.noBreakAfter')
    const fixed = addMarker(broken, 96, 'break', 'b3').prep
    const structure = analyzeStructure(fixed, 200)
    expect(structure.valid).toBe(true)
    expect(structure.prime).toMatchObject({ preprimeBreakBeat: 16, primeDropBeat: 48, postprimeBreakBeat: 96 })
  })
})

describe('grid', () => {
  it('labels ride along with a nudged grid', () => {
    const next = setGrid(base, { bpm: 120.5, firstBeatSec: 0.12 })
    expect(next.grid).toEqual({ bpm: 120.5, firstBeatSec: 0.12 })
    expect(next.markers).toEqual(base.markers)
    expect(next.confirmed).toBe(false)
    expect(setGrid(base, { bpm: 120, firstBeatSec: 0.1000001 })).toBe(base)
  })
  it('a slightly early first beat is kept (a kick on the very first sample)', () => {
    const next = setGrid(base, { bpm: 120, firstBeatSec: -0.004 })
    expect(next.grid?.firstBeatSec).toBe(-0.004)
    expect(next.markers).toEqual(base.markers)
  })
  it('renumbers when beat 0 slides off the front of the file', () => {
    const next = setGrid(base, { bpm: 120, firstBeatSec: -0.6 })
    // Beat 0 (-0.6 s) leaves the audio; the old beat 1 (-0.1 s) is the first one mostly inside it.
    expect(next.grid?.firstBeatSec).toBeCloseTo(-0.1, 9)
    expect(next.markers.map((m) => m.beat)).toEqual([15, 47, 111])
    expect(next.meter?.downbeatOffset).toBe(3)
    for (const [i, marker] of next.markers.entries()) {
      expect(beatToSec(next.grid!, marker.beat)).toBeCloseTo(beatToSec({ bpm: 120, firstBeatSec: -0.6 }, base.markers[i].beat), 9)
    }
  })
  it('does not renumber a label below beat 0', () => {
    const early: Preparation = { ...base, markers: [{ id: 'b0', beat: 1, kind: 'break' }, ...base.markers] }
    const next = setGrid(early, { bpm: 120, firstBeatSec: -1.6 })
    expect(next.markers[0].beat).toBe(0)
    expect(next.grid?.firstBeatSec).toBeCloseTo(-1.1, 9)
  })
  it('"first beat here" renumbers so labels stay on their audio', () => {
    const next = setFirstBeatAt(base, 2.12)
    expect(next).not.toBeNull()
    expect(next!.grid).toEqual({ bpm: 120, firstBeatSec: 2.12 })
    // 2.02 s later is four beats: every label is four beats earlier in the new numbering.
    expect(next!.markers.map((m) => m.beat)).toEqual([12, 44, 108])
    expect(next!.meter?.downbeatOffset).toBe(0)
    expect(next!.confirmed).toBe(false)
    expect(setFirstBeatAt(base, 9)).toBeNull()
    expect(setFirstBeatAt({ markers: [], confirmed: false }, 1)).toBeNull()
  })
  it('doubling and halving the tempo keeps labels on their audio', () => {
    const doubled = scaleTempo(base, 2)
    expect(doubled.grid).toEqual({ bpm: 240, firstBeatSec: 0.1 })
    expect(doubled.markers.map((m) => m.beat)).toEqual([32, 96, 224])
    const back = scaleTempo(doubled, 0.5)
    expect(back.grid?.bpm).toBe(120)
    expect(back.markers.map((m) => m.beat)).toEqual([16, 48, 112])
    expect(scaleTempo({ ...base, grid: { bpm: 200, firstBeatSec: 0 } }, 2).grid?.bpm).toBe(200)
    expect(scaleTempo(scaleTempo({ ...base, grid: { bpm: 124.01, firstBeatSec: 0 } }, 0.5), 2).grid?.bpm).toBe(124.01)
  })
  it('halving merges labels that land on one beat, and drops a Prime Drop lost that way', () => {
    const collide: Preparation = {
      ...base,
      markers: [
        { id: 'b1', beat: 15, kind: 'break' },
        { id: 'd1', beat: 16, kind: 'drop' },
      ],
      primeDropMarkerId: 'd1',
    }
    const merged = scaleTempo(collide, 0.5)
    expect(merged.markers.map((m) => m.id)).toEqual(['b1'])
    expect(merged.primeDropMarkerId).toBeUndefined()
  })
})

describe('meter', () => {
  it('keeps the downbeat inside the bar', () => {
    const next = setMeter(base, { beatsPerBar: 3 })
    expect(next.meter).toEqual({ beatsPerBar: 3, beatUnit: 4, downbeatOffset: 0 })
    expect(next.confirmed).toBe(false)
    expect(setMeter({ ...base, meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 3 } }, { beatsPerBar: 3 }).meter?.downbeatOffset).toBe(0)
    expect(setMeter(base, { beatsPerBar: 4 })).toBe(base)
  })
  it('sets the downbeat from any beat of the record', () => {
    expect(setDownbeatAt(base, 18).meter?.downbeatOffset).toBe(2)
    expect(setDownbeatAt(base, 16)).toBe(base)
    expect(setDownbeatAt({ markers: [], confirmed: false }, 5).meter).toEqual({ beatsPerBar: 4, beatUnit: 4, downbeatOffset: 1 })
  })
})

describe('samePrep', () => {
  it('compares by content', () => {
    expect(samePrep(base, { ...base, markers: base.markers.map((m) => ({ ...m })) })).toBe(true)
    expect(samePrep(base, { ...base, confirmed: false })).toBe(false)
    expect(samePrep(base, moveMarker(base, 'b2', 116))).toBe(false)
    expect(samePrep(base, setMarkerLabel(base, 'b2', 'outro'))).toBe(false)
    expect(samePrep(base, { ...base, grid: undefined })).toBe(false)
  })
})

describe('setTempo: correcting the BPM keeps the labels on their audio', () => {
  const secOf = (prep: Preparation, beat: number): number => beatToSec(prep.grid!, beat)

  it('moves every label to the bar line nearest where it was heard when the tempo is corrected', () => {
    // 116 → 174: the detector's 2:3 reading corrected by hand.
    const detected: Preparation = { ...base, grid: { bpm: 116, firstBeatSec: 0.1 }, confirmed: false }
    const fixed = setTempo(detected, { bpm: 174, firstBeatSec: 0.1 })
    expect(fixed.grid).toEqual({ bpm: 174, firstBeatSec: 0.1 })
    for (const marker of detected.markers) {
      const after = fixed.markers.find((m) => m.id === marker.id)!
      // On a bar line still, and within half a bar of where it was heard.
      expect(after.beat % 4).toBe(0)
      expect(Math.abs(secOf(fixed, after.beat) - secOf(detected, marker.beat))).toBeLessThanOrEqual((2 * 60) / 174 + 1e-9)
    }
    expect(fixed.primeDropMarkerId).toBe('d1')
    expect(fixed.confirmed).toBe(false)
  })

  it('leaves beat numbers alone for a fine-tune, so labels follow the grid', () => {
    const tuned = setTempo(base, { bpm: 120.5, firstBeatSec: 0.1 })
    expect(tuned.markers.map((m) => m.beat)).toEqual(base.markers.map((m) => m.beat))
  })

  it('takes the phase nearest the current one, never a beat away', () => {
    expect(nearestPhase(0.01, 0.48, 120)).toBeCloseTo(0.51, 9)
    expect(nearestPhase(0.3, 0.29, 120)).toBeCloseTo(0.3, 9)
  })
})
