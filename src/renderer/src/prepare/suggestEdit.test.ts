import { describe, expect, it } from 'vitest'
import { analyzeStructure } from '@core/structure'
import type { StructureSuggestion } from '@core/suggest'
import { PATTERN_STEPS_PER_BEAT } from '@shared/types'
import type { BeatGrid, Marker, Meter, Preparation, RecordAnalysis } from '@shared/types'
import { acceptMarker, addMarker, deleteMarker, moveMarker, samePrep, setMarkerLabel, setPrimeDrop, toggleMarkerKind } from './prepEdit'
import { acceptSuggestions, applySuggestion, clearSuggestions, pickPrime, suggestFor, suggestedMarkers } from './suggestEdit'

const GRID: BeatGrid = { bpm: 126, firstBeatSec: 0 }
const METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }
const BEATS = 96 * 4

let counter = 0
const makeId = (): string => `id-${++counter}`

const suggestionOf = (markers: [number, 'drop' | 'break'][], meter: Meter = METER): StructureSuggestion => ({
  meter,
  downbeatConfidence: 1,
  boundaries: markers.map(([bar, kind]) => ({ beat: meter.downbeatOffset + bar * meter.beatsPerBar, kind, strength: 0.5, fullness: 1, inferred: false })),
  markers: markers.map(([bar, kind], i) => ({ id: `suggested-${i + 1}`, beat: meter.downbeatOffset + bar * meter.beatsPerBar, kind, suggested: true })),
  primeCandidates: [],
  confidence: 0.8,
  notes: [],
})

const CLASSIC = suggestionOf([
  [16, 'break'],
  [24, 'drop'],
  [40, 'break'],
  [48, 'drop'],
  [80, 'break'],
])
const empty = (): Preparation => ({ grid: GRID, meter: METER, markers: [], confirmed: false })
const drafted = (): Preparation => applySuggestion(empty(), CLASSIC, makeId)
const shape = (prep: Preparation): string => prep.markers.map((m) => `${m.kind[0]}${m.beat / 4}${m.suggested ? '?' : ''}${m.id === prep.primeDropMarkerId ? '*' : ''}`).join(' ')
const valid = (prep: Preparation): boolean => analyzeStructure(prep, BEATS).valid

describe('applySuggestion', () => {
  it('places the suggestions as a draft: flagged, with fresh ids, never confirmed, no Prime Drop', () => {
    const prep = drafted()
    expect(shape(prep)).toBe('b16? d24? b40? d48? b80?')
    expect(prep.confirmed).toBe(false)
    expect(prep.primeDropMarkerId).toBeUndefined()
    expect(prep.markers.every((m) => !m.id.startsWith('suggested-'))).toBe(true)
    expect(new Set(prep.markers.map((m) => m.id)).size).toBe(5)
  })

  it('keeps every label the human has handled and replaces only untouched suggestions', () => {
    let prep = drafted()
    prep = moveMarker(prep, prep.markers[0].id, 12 * 4)
    prep = addMarker(prep, 60 * 4, 'break', 'mine').prep
    const again = applySuggestion(prep, suggestionOf([[16, 'break'], [24, 'drop'], [48, 'drop'], [60, 'drop'], [88, 'break']]), makeId)
    // The human's Break at 60 wins over the suggested Drop on the same beat; their moved Break stays at 12.
    expect(shape(again)).toBe('b12 b16? d24? d48? b60 b88?')
  })

  it('takes the meter the suggestion was made in', () => {
    const shifted = suggestionOf([[8, 'break'], [16, 'drop'], [32, 'break']], { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 2 })
    const prep = applySuggestion(empty(), shifted, makeId)
    expect(prep.meter?.downbeatOffset).toBe(2)
    expect(prep.markers.map((m) => m.beat)).toEqual([34, 66, 130])
  })

  it('withdraws a confirmation, and changes nothing when the suggestion is already in place', () => {
    const confirmed: Preparation = { ...empty(), confirmed: true }
    expect(applySuggestion(confirmed, CLASSIC, makeId).confirmed).toBe(false)
    const prep = drafted()
    expect(applySuggestion(prep, CLASSIC, makeId)).toBe(prep)
  })
})

describe('a suggestion becomes the human’s label when they handle it', () => {
  it('moving, relabelling, naming, accepting or pressing its own key on it clears the flag; the others keep theirs', () => {
    const prep = drafted()
    const [b16, d24, b40, d48, b80] = prep.markers
    expect(shape(moveMarker(prep, b16.id, 12 * 4))).toBe('b12 d24? b40? d48? b80?')
    expect(shape(toggleMarkerKind(prep, d24.id))).toBe('b16? b24 b40? d48? b80?')
    expect(shape(setMarkerLabel(prep, b40.id, 'vocal'))).toBe('b16? d24? b40 d48? b80?')
    expect(shape(acceptMarker(prep, d48.id))).toBe('b16? d24? b40? d48 b80?')
    expect(shape(addMarker(prep, b80.beat, 'break').prep)).toBe('b16? d24? b40? d48? b80')
    expect(shape(setPrimeDrop(prep, d48.id))).toBe('b16? d24? b40? d48* b80?')
  })

  it('accepting does not withdraw a confirmation, and the flag counts as a difference to save', () => {
    const prep = drafted()
    const accepted = acceptMarker({ ...prep, confirmed: true }, prep.markers[0].id)
    expect(accepted.confirmed).toBe(true)
    expect(samePrep(prep, acceptSuggestions(prep))).toBe(false)
    expect(acceptMarker(accepted, prep.markers[0].id)).toBe(accepted)
  })

  it('clearSuggestions removes only what is still a suggestion', () => {
    let prep = drafted()
    prep = setPrimeDrop(prep, prep.markers[3].id)
    prep = addMarker(prep, 60 * 4, 'break').prep
    const cleared = clearSuggestions(prep)
    expect(shape(cleared)).toBe('d48* b60')
    expect(clearSuggestions(cleared)).toBe(cleared)
    expect(suggestedMarkers(cleared)).toEqual([])
  })

  it('acceptSuggestions (what confirming does) leaves no flag behind and nothing else changed', () => {
    const prep = setPrimeDrop(drafted(), drafted().markers[1].id)
    const drafted2 = drafted()
    const accepted = acceptSuggestions(drafted2)
    expect(accepted.markers.some((m) => 'suggested' in m)).toBe(false)
    expect(accepted.markers.map((m) => [m.id, m.beat, m.kind])).toEqual(drafted2.markers.map((m) => [m.id, m.beat, m.kind]))
    expect(prep.confirmed).toBe(false)
  })
})

describe('pickPrime: "this is my favourite part" in one act', () => {
  const context = { meter: METER, beatCount: BEATS, makeId }

  it('takes the Drop the playhead is in, and the breaks either side become Preprime and Postprime at once', () => {
    const prep = drafted()
    const result = pickPrime(prep, 55 * 4 + 2.4, context)
    expect(shape(result.prep)).toBe('b16? d24? b40? d48* b80?')
    expect(result).toMatchObject({ createdDrop: false, addedBreaks: 0 })
    const structure = analyzeStructure(result.prep, BEATS)
    expect(structure.valid).toBe(true)
    expect(structure.prime).toMatchObject({ preprimeBreakBeat: 40 * 4, primeDropBeat: 48 * 4, postprimeBreakBeat: 80 * 4 })
    expect(result.prep.confirmed).toBe(false)
  })

  it('takes the Drop about to start when P is pressed in the last two bars of the build', () => {
    expect(shape(pickPrime(drafted(), 46 * 4 + 1, context).prep)).toBe('b16? d24? b40? d48* b80?')
    // Further back than that it is the break itself: the selected Drop is used when there is one.
    const prep = drafted()
    expect(shape(pickPrime(prep, 42 * 4, { ...context, selectedMarkerId: prep.markers[1].id }).prep)).toBe('b16? d24* b40? d48? b80?')
  })

  it('makes a Drop where the human is when there is none, with a Break a runway before and after', () => {
    const result = pickPrime(empty(), 40 * 4 + 1.7, context)
    expect(shape(result.prep)).toBe('b24? d40* b56?')
    expect(result).toMatchObject({ createdDrop: true, addedBreaks: 2 })
    expect(valid(result.prep)).toBe(true)
  })

  it('turns a suggested Break on that bar line into the Drop the human says it is', () => {
    const result = pickPrime(drafted(), 40 * 4 + 0.2, { ...context })
    // The playhead is inside the suggested Break at 40: the human calls that part the drop.
    expect(shape(result.prep)).toBe('b16? d24? d40* d48? b80?')
    expect(valid(result.prep)).toBe(true)
  })

  it('pressed in the intro, before every label, takes the most likely signature drop instead of making bar 1 a drop', () => {
    const prep = drafted()
    const result = pickPrime(prep, 0, { ...context, candidateBeats: [48 * 4, 24 * 4] })
    expect(shape(result.prep)).toBe('b16? d24? b40? d48* b80?')
    expect(result).toMatchObject({ createdDrop: false, addedBreaks: 0, tookSuggested: true })
    expect(valid(result.prep)).toBe(true)
    // Without a ranking, the first suggested drop.
    expect(shape(pickPrime(drafted(), 3 * 4, context).prep)).toBe('b16? d24* b40? d48? b80?')
    // With nothing suggested there is nothing to take: the drop is made where the human is.
    expect(pickPrime(empty(), 0, context)).toMatchObject({ createdDrop: true, tookSuggested: false })
  })

  it('always leaves a valid structure when there is room: near the start, near the end, off the default downbeat', () => {
    expect(valid(pickPrime(empty(), 2 * 4, context).prep)).toBe(true)
    expect(shape(pickPrime(empty(), 2 * 4, context).prep)).toBe('b0? d2* b18?')
    const late = pickPrime(empty(), 92 * 4, context)
    expect(shape(late.prep)).toBe('b76? d92* b93?')
    expect(valid(late.prep)).toBe(true)
    const offset: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 3 }
    const shifted = pickPrime({ ...empty(), meter: offset }, 163.5, { ...context, meter: offset })
    expect(shifted.prep.markers.map((m) => m.beat)).toEqual([99, 163, 227])
    expect(analyzeStructure(shifted.prep, BEATS).valid).toBe(true)
  })

  it('does not add breaks for someone labelling by hand, and says nothing can be done past the end', () => {
    let prep = empty()
    prep = addMarker(prep, 8 * 4, 'break').prep
    prep = addMarker(prep, 16 * 4, 'drop').prep
    const result = pickPrime(prep, 20 * 4, context)
    expect(shape(result.prep)).toBe('b8 d16*')
    expect(result.addedBreaks).toBe(0)
    expect(analyzeStructure(result.prep, BEATS).issues.map((i) => i.code)).toContain('prime.noBreakAfter')
    expect(pickPrime(empty(), BEATS + 10, context)).toMatchObject({ markerId: undefined })
  })

  it('is a no-op on the Drop that is already the Prime Drop, and deleting the prime clears it', () => {
    const once = pickPrime(drafted(), 50 * 4, context)
    expect(pickPrime(once.prep, 52 * 4, context).prep).toBe(once.prep)
    expect(deleteMarker(once.prep, once.markerId as string).primeDropMarkerId).toBeUndefined()
  })
})

describe('suggestFor', () => {
  const look = { drums: [0.83, 0.15, 0.95, 1, 0.3, 0.09, 0.09], break: [0.1, 0.74, 0.25, 0.06, 0.06, 0.06, 0.06], drop: [1, 0.46, 0.97, 1, 0.3, 0.47, 0.47] }
  function analysis(lead: number): Pick<RecordAnalysis, 'beatEnergy' | 'lowPattern' | 'beatCount'> {
    const low: number[] = new Array<number>(lead).fill(0)
    const mid = [...low]
    const high = [...low]
    const lowPattern: number[] = new Array<number>(lead * PATTERN_STEPS_PER_BEAT).fill(0)
    for (const [kind, bars] of [['drums', 16], ['break', 8], ['drop', 16], ['break', 8], ['drop', 32], ['break', 8], ['drums', 16]] as const) {
      for (let i = 0; i < bars * 4; i++) {
        low.push(look[kind][0])
        mid.push(look[kind][1])
        high.push(look[kind][2])
        lowPattern.push(...look[kind].slice(3))
      }
    }
    return { beatEnergy: { low, mid, high }, lowPattern, beatCount: low.length }
  }

  it('estimates the bar phase only when allowed; otherwise the suggestions sit on the bar lines the human has', () => {
    const estimated = suggestFor(analysis(2), METER, true)
    expect(estimated.meter.downbeatOffset).toBe(2)
    expect(estimated.markers.every((m: Marker) => (m.beat - 2) % 4 === 0)).toBe(true)
    const kept = suggestFor(analysis(2), METER, false)
    expect(kept.meter.downbeatOffset).toBe(0)
    expect(kept.markers.every((m: Marker) => m.beat % 4 === 0)).toBe(true)
  })
})
