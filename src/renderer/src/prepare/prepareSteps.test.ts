import { describe, expect, it } from 'vitest'
import { analyzeStructure } from '@core/structure'
import type { BeatGrid, Marker, Meter, Preparation } from '@shared/types'
import { PREPARE_STEP_IDS, PREPARE_STEP_TITLE, currentPrepareStep, drumsDetector, firstDrumBarBeat, heardGridBeats, prepareStepCopy, prepareSteps, type PrepareStepInput } from './prepareSteps'

const GRID: BeatGrid = { bpm: 126, firstBeatSec: 0 }
const METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }
const BEATS = 96 * 4
const marker = (id: string, bar: number, kind: Marker['kind'], suggested = false): Marker => ({ id, beat: bar * 4, kind, ...(suggested ? { suggested: true } : {}) })
const FULL: Marker[] = [marker('b1', 16, 'break'), marker('d1', 24, 'drop'), marker('b2', 40, 'break'), marker('d2', 48, 'drop'), marker('b3', 80, 'break')]

function input(prep: Partial<Preparation>, extra: Partial<PrepareStepInput> = {}): PrepareStepInput {
  const full: Preparation = { grid: GRID, meter: METER, markers: [], confirmed: false, ...prep }
  return { prep: full, structure: analyzeStructure(full, BEATS), isPrepared: false, gridChecked: false, analysing: false, audioReady: true, ...extra }
}
const done = (i: PrepareStepInput): string => prepareSteps(i).map((s) => (s.done ? '✓' : '·')).join('')
const current = (i: PrepareStepInput) => currentPrepareStep(prepareSteps(i))

describe('prepareSteps', () => {
  it('lists the four steps in order', () => {
    expect(prepareSteps(input({})).map((s) => s.id)).toEqual(PREPARE_STEP_IDS)
    expect(Object.keys(PREPARE_STEP_TITLE)).toEqual([...PREPARE_STEP_IDS])
  })

  it('starts on the grid: without one, and with a detected one nobody has checked yet', () => {
    expect(current(input({ grid: undefined }))).toBe('grid')
    expect(current(input({ grid: undefined }, { gridChecked: true }))).toBe('grid')
    expect(current(input({}))).toBe('grid')
    expect(done(input({}))).toBe('····')
  })

  it('moves to the favourite part once the grid is checked', () => {
    expect(current(input({}, { gridChecked: true }))).toBe('prime')
    expect(done(input({ markers: FULL }, { gridChecked: true }))).toBe('✓···')
  })

  it('a grid that fails validation is not checked, whatever the human said', () => {
    expect(current(input({ grid: { bpm: 900, firstBeatSec: 0 } }, { gridChecked: true }))).toBe('grid')
    expect(current(input({ meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 9 } }, { gridChecked: true }))).toBe('grid')
  })

  it('only listening checks the grid: a Prime Drop does not tick it, a confirmation by hand stands in on reopening', () => {
    expect(done(input({ markers: FULL, primeDropMarkerId: 'd2' }))).toBe('·✓✓·')
    expect(current(input({ markers: FULL, primeDropMarkerId: 'd2' }))).toBe('grid')
    expect(done(input({ markers: FULL, primeDropMarkerId: 'd2', confirmed: true }))).toBe('✓✓✓·')
    // Accepted from suggestions without being opened: nobody has heard the grid.
    expect(done(input({ markers: FULL, primeDropMarkerId: 'd2', confirmed: true, quick: true }))).toBe('·✓✓·')
  })

  it('suggested Breaks around the Prime Drop are not checked until the human says they sound right', () => {
    const suggested = FULL.map((m) => ({ ...m, suggested: true as const }))
    const unheard = input({ markers: suggested, primeDropMarkerId: 'd2' }, { gridChecked: true })
    expect(done(unheard)).toBe('✓✓··')
    expect(current(unheard)).toBe('breaks')
    expect(prepareStepCopy('breaks', unheard, 5, 4)).toMatchObject({ action: 'Breaks sound right' })
    expect(prepareStepCopy('breaks', unheard, 5, 4).help).toMatch(/check them by ear/)
    expect(current(input({ markers: suggested, primeDropMarkerId: 'd2' }, { gridChecked: true, breaksChecked: true }))).toBe('confirm')
    // Breaks the human placed or moved are their own: nothing to check.
    const own = suggested.map((m) => (m.id === 'b2' || m.id === 'b3' ? { id: m.id, beat: m.beat, kind: m.kind } : m))
    expect(current(input({ markers: own, primeDropMarkerId: 'd2' }, { gridChecked: true }))).toBe('confirm')
  })

  it('asks for the breaks when the Prime Drop lacks one before or after', () => {
    const noBefore = input({ markers: [marker('d1', 24, 'drop'), marker('b2', 40, 'break')], primeDropMarkerId: 'd1' }, { gridChecked: true })
    expect(done(noBefore)).toBe('✓✓··')
    expect(current(noBefore)).toBe('breaks')
    expect(prepareStepCopy('breaks', noBefore, 0, 4).help).toMatch(/Add a Break before the Prime Drop/)
    const noAfter = input({ markers: [marker('b1', 16, 'break'), marker('d1', 24, 'drop')], primeDropMarkerId: 'd1' }, { gridChecked: true })
    expect(current(noAfter)).toBe('breaks')
    expect(prepareStepCopy('breaks', noAfter, 0, 4)).toMatchObject({ action: 'Break here', shortcut: 'B' })
    expect(prepareStepCopy('breaks', noAfter, 0, 4).help).toMatch(/Add a Break after the Prime Drop/)
  })

  it('a Prime Drop that is no longer a Drop sends the human back to step 2', () => {
    const broken = input({ markers: FULL.map((m) => (m.id === 'd2' ? { ...m, kind: 'break' as const } : m)), primeDropMarkerId: 'd2' }, { gridChecked: true })
    expect(done(broken)).toBe('✓···')
    expect(current(broken)).toBe('prime')
  })

  it('is all done only when the record is prepared; an edit after confirming brings step 4 back', () => {
    const prepared = input({ markers: FULL, primeDropMarkerId: 'd2', confirmed: true }, { isPrepared: true })
    expect(done(prepared)).toBe('✓✓✓✓')
    expect(current(prepared)).toBeNull()
    const edited = input({ markers: FULL, primeDropMarkerId: 'd2', confirmed: false }, { isPrepared: false, gridChecked: true })
    expect(current(edited)).toBe('confirm')
  })

  it('short runways warn at the confirm step without blocking it', () => {
    const short = input({ markers: [marker('b1', 20, 'break'), marker('d1', 24, 'drop'), marker('b2', 40, 'break')], primeDropMarkerId: 'd1' }, { gridChecked: true })
    expect(current(short)).toBe('confirm')
    const copy = prepareStepCopy('confirm', short, 0, 4)
    expect(copy.help).toMatch(/Only 4 bars from the Break to the Prime Drop/)
    expect(copy.action).toBe('Confirm — ready to play')
  })
})

describe('prepareStepCopy', () => {
  it('gives each step one primary action in words a DJ uses', () => {
    expect(prepareStepCopy('grid', input({}), 0, 4)).toMatchObject({ action: 'Grid sounds right' })
    expect(prepareStepCopy('prime', input({}), 0, 4)).toMatchObject({ action: 'This is my favourite part', shortcut: 'P' })
    expect(prepareStepCopy('confirm', input({ markers: FULL, primeDropMarkerId: 'd2' }), 0, 4)).toMatchObject({ action: 'Confirm — ready to play', shortcut: 'Ctrl+Enter' })
    expect(prepareStepCopy(null, input({}), 0, 4).action).toBeUndefined()
  })

  it('says the grid is on its way while the analysis runs, and what to do when no tempo was found', () => {
    expect(prepareStepCopy('grid', input({ grid: undefined }, { analysing: true }), 0, 4)).toEqual({ help: 'Analysing… the grid appears in a moment.' })
    expect(prepareStepCopy('grid', input({ grid: undefined }), 0, 4).help).toMatch(/tap along/)
  })

  it('points at the suggestions when there are some, and explains labelling by hand when there are none', () => {
    expect(prepareStepCopy('prime', input({}), 5, 4).help).toMatch(/suggested on the waveform/)
    expect(prepareStepCopy('prime', input({}), 0, 4).help).toMatch(/Press D on its first beat, then P/)
  })
})

describe('checking the grid on a record with a beatless intro', () => {
  // 48 bars of pads (almost no low end), then drums for 32 bars.
  const low = [...new Array<number>(192).fill(0.02), ...new Array<number>(128).fill(0.9)]
  const analysis = { beatEnergy: { low, mid: low.map(() => 0.5), high: low.map(() => 0.5) } }
  const meter = { beatsPerBar: 4, downbeatOffset: 0 }

  it('finds the bar where the drums come in', () => {
    expect(firstDrumBarBeat(analysis, meter)).toBe(192)
    expect(firstDrumBarBeat(null, meter)).toBeNull()
  })

  it('counts no listening over the pads, and every beat over the drums', () => {
    const drums = drumsDetector(analysis)
    expect(drums).not.toBeNull()
    let heard = 0
    for (let beat = 0; beat < 16; beat += 0.25) heard += heardGridBeats(beat, beat + 0.25, drums)
    expect(heard).toBe(0)
    for (let beat = 192; beat < 196; beat += 0.25) heard += heardGridBeats(beat, beat + 0.25, drums)
    expect(heard).toBeCloseTo(4, 9)
  })

  it('does not count a seek as listening, and counts everything when there is no analysis', () => {
    expect(heardGridBeats(10, 50, null)).toBe(0)
    expect(heardGridBeats(50, 10, null)).toBe(0)
    expect(heardGridBeats(10, 10.5, null)).toBe(0.5)
  })

  it('tells the human where the drums come in', () => {
    const copy = prepareStepCopy('grid', { ...input({}), drumsFromBar: 49 }, 0, 4)
    expect(copy.help).toMatch(/The drums come in at bar 49/)
  })

  it('says a stab is too short instead of walking through the steps', () => {
    const copy = prepareStepCopy('grid', { ...input({}), tooShort: 'Too short to mix (0:12): XJ Selector needs room.' }, 0, 4)
    expect(copy.action).toBeUndefined()
    expect(copy.help).toMatch(/^Too short to mix/)
  })
})
