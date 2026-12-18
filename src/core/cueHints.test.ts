import { describe, expect, it } from 'vitest'
import type { SeratoHints } from '@shared/types'
import { cueHintsOf, kindOfCueName } from './cueHints'

const grid = { bpm: 120, firstBeatSec: 0.25 }

describe('cue hints', () => {
  it('reads a Drop or a Break from a cue name', () => {
    expect(kindOfCueName('Drop')).toBe('drop')
    expect(kindOfCueName('2nd chorus')).toBe('drop')
    expect(kindOfCueName('BREAKDOWN')).toBe('break')
    expect(kindOfCueName('mix in')).toBe('break')
    expect(kindOfCueName('break before the drop')).toBe('break')
    expect(kindOfCueName('drop, then break')).toBe('drop')
    expect(kindOfCueName('vox')).toBeUndefined()
    expect(kindOfCueName('dropkick')).toBeUndefined()
    expect(kindOfCueName(undefined)).toBeUndefined()
  })

  it('puts cues and loop starts on the nearest beat, absorbing the offset of Serato’s MP3 timeline', () => {
    const serato: SeratoHints = {
      cues: [
        { index: 0, sec: 0.3, name: 'intro' }, // beat 0, 50 ms late
        { index: 1, sec: 32.25 + 0.05, name: 'Drop' }, // beat 64, 50 ms late
        { index: 2, sec: 16.25 - 0.04 }, // beat 32, 40 ms early
      ],
      loops: [{ index: 0, startSec: 48.25, endSec: 50.25, name: 'vox' }],
    }
    expect(cueHintsOf(serato, grid)).toEqual([
      { beat: 0, name: 'intro', kind: 'break' },
      { beat: 32 },
      { beat: 64, name: 'Drop', kind: 'drop' },
      { beat: 96, name: 'vox' },
    ])
  })

  it('keeps one hint per beat, the named one, and drops what lies before the grid', () => {
    const serato: SeratoHints = {
      cues: [
        { index: 0, sec: 8.25 },
        { index: 1, sec: 8.27, name: 'Break' },
        { index: 2, sec: -5 },
      ],
      loops: [{ index: 0, startSec: 8.2, endSec: 9 }],
    }
    expect(cueHintsOf(serato, grid)).toEqual([{ beat: 16, name: 'Break', kind: 'break' }])
  })

  it('is empty without Serato data or a grid', () => {
    expect(cueHintsOf(undefined, grid)).toEqual([])
    expect(cueHintsOf({ cues: [{ index: 0, sec: 1 }], loops: [] }, undefined)).toEqual([])
  })
})
