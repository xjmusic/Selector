import { describe, expect, it } from 'vitest'
import { DRAG_TRAVEL_PX, ECHO_RANGE, EQ_RANGE, FILTER_RANGE, arcPath, eqLabel, filterDescription, filterLabel, formatDb, knobAngle, meterFraction, polar, valueFromDrag, valueFromKey, valueFromWheel } from './knobMath'

describe('knob drag', () => {
  it('covers the whole range over the drag travel and clamps beyond it', () => {
    expect(valueFromDrag(0, DRAG_TRAVEL_PX, ECHO_RANGE, false)).toBe(1)
    expect(valueFromDrag(1, -DRAG_TRAVEL_PX * 3, ECHO_RANGE, false)).toBe(0)
    expect(valueFromDrag(1, -60, EQ_RANGE, false)).toBeCloseTo(0.4)
  })

  it('is four times finer with the modifier', () => {
    expect(valueFromDrag(0.2, 60, ECHO_RANGE, true)).toBeCloseTo(0.3)
  })

  it('clicks into neutral when dragged coarsely near it, not when fine', () => {
    expect(valueFromDrag(0.5, 49, EQ_RANGE, false)).toBe(1)
    expect(valueFromDrag(-0.2, 16, FILTER_RANGE, false)).toBe(0)
    expect(valueFromDrag(0.96, 8, EQ_RANGE, true)).toBeCloseTo(0.98)
  })
})

describe('wheel and keys', () => {
  it('wheel up raises by one percent of the range per notch', () => {
    expect(valueFromWheel(1, -100, EQ_RANGE)).toBeCloseTo(1.015)
    expect(valueFromWheel(1, 100, EQ_RANGE)).toBeCloseTo(0.985)
    expect(valueFromWheel(1.5, -100, EQ_RANGE)).toBe(1.5)
    expect(valueFromWheel(0.3, 0, EQ_RANGE)).toBe(0.3)
  })

  it('caps a flung wheel', () => {
    expect(valueFromWheel(0, -100000, ECHO_RANGE)).toBeCloseTo(0.04)
  })

  it('keys step 2%, or 0.5% fine', () => {
    expect(valueFromKey(0, 1, FILTER_RANGE, false)).toBeCloseTo(0.04)
    expect(valueFromKey(0, -1, FILTER_RANGE, true)).toBeCloseTo(-0.01)
    expect(valueFromKey(1, 1, FILTER_RANGE, false)).toBe(1)
  })
})

describe('knob drawing', () => {
  it('sweeps 270°, with an EQ at unity two thirds of the way round', () => {
    expect(knobAngle(0, EQ_RANGE)).toBe(-135)
    expect(knobAngle(1.5, EQ_RANGE)).toBe(135)
    expect(knobAngle(1, EQ_RANGE)).toBeCloseTo(45)
    expect(knobAngle(0, FILTER_RANGE)).toBe(0)
    expect(knobAngle(9, FILTER_RANGE)).toBe(135)
  })

  it('places 0° straight up', () => {
    const top = polar(20, 20, 10, 0)
    expect(top.x).toBeCloseTo(20)
    expect(top.y).toBeCloseTo(10)
    expect(polar(20, 20, 10, 90).x).toBeCloseTo(30)
  })

  it('draws no arc for an empty sweep and a large-arc flag past 180°', () => {
    expect(arcPath(20, 20, 10, 30, 30)).toBe('')
    expect(arcPath(20, 20, 10, -135, 135)).toContain(' 1 1 ')
    expect(arcPath(20, 20, 10, 45, 0)).toContain(' 0 1 ')
  })
})

describe('labels', () => {
  it('reads EQ in dB', () => {
    expect(eqLabel(1)).toBe('0.0 dB')
    expect(eqLabel(0)).toBe('−∞ dB')
    expect(eqLabel(0.5)).toBe('−6.0 dB')
    expect(eqLabel(1.5)).toBe('+3.5 dB')
    expect(formatDb(-0.04)).toBe('0.0')
  })

  it('names the filter side and reports the bypass zone', () => {
    expect(filterLabel(0)).toBe('OFF')
    expect(filterLabel(0.02)).toBe('OFF')
    // The cutoff of the sweep in Hz, never a bare number that reads as Hz when it is a percentage.
    expect(filterLabel(-1)).toBe('LP 90 Hz')
    expect(filterLabel(1)).toBe('HP 9.0 kHz')
    expect(filterLabel(-0.5)).toMatch(/^LP \d+(\.\d)? kHz$/)
    expect(filterLabel(0.8)).toMatch(/^HP \d.\d kHz$/)
    expect(filterLabel(0.1)).toMatch(/^HP \d+ Hz$/)
  })

  it('words the filter for the log in the same units as the knob', () => {
    expect(filterDescription(0)).toBe('off')
    expect(filterDescription(-1)).toBe('low-pass 90 Hz')
    expect(filterDescription(1)).toBe('high-pass 9.0 kHz')
    for (const value of [-0.7, -0.2, 0.15, 0.6]) expect(filterDescription(value).replace(/^(low|high)-pass /, '')).toBe(filterLabel(value).slice(3))
  })

  it('maps levels onto a −48…0 dB meter', () => {
    expect(meterFraction(0)).toBe(0)
    expect(meterFraction(1)).toBe(1)
    expect(meterFraction(2)).toBe(1)
    expect(meterFraction(10 ** (-24 / 20))).toBeCloseTo(0.5)
    expect(meterFraction(1e-6)).toBe(0)
  })
})
