import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { SETTING_LIMITS, excludedCount, gainToDb, normalizeSetting, parseSettingInput, pickNumeric, type NumericSetting } from './settingsFields'

describe('normalizeSetting', () => {
  it('clamps to the limits', () => {
    expect(normalizeSetting('targetBpm', 20)).toBe(60)
    expect(normalizeSetting('targetBpm', 999)).toBe(200)
    expect(normalizeSetting('recentExclusionRatio', 1)).toBe(0.9)
    expect(normalizeSetting('masterGain', -1)).toBe(0)
  })
  it('snaps to the step without float dust', () => {
    expect(normalizeSetting('targetBpm', 126.34)).toBe(126.3)
    expect(normalizeSetting('lockLeadBeats', 31.6)).toBe(32)
    expect(normalizeSetting('recentExclusionRatio', 0.52)).toBe(0.5)
    expect(normalizeSetting('masterGain', 0.905)).toBeCloseTo(0.91, 10)
  })
  it('rejects non-numbers', () => {
    expect(normalizeSetting('targetBpm', Number.NaN)).toBeNull()
    expect(normalizeSetting('targetBpm', Number.POSITIVE_INFINITY)).toBeNull()
  })
  it('accepts every default unchanged', () => {
    for (const key of Object.keys(SETTING_LIMITS) as NumericSetting[]) {
      expect(normalizeSetting(key, DEFAULT_SETTINGS[key])).toBe(DEFAULT_SETTINGS[key])
    }
  })
})

describe('parseSettingInput', () => {
  it('parses human input', () => {
    expect(parseSettingInput('targetBpm', ' 128 bpm ')).toBe(128)
    expect(parseSettingInput('targetBpm', '126,5')).toBe(126.5)
    expect(parseSettingInput('lockLeadBeats', '16')).toBe(16)
  })
  it('returns null for text', () => {
    expect(parseSettingInput('targetBpm', '')).toBeNull()
    expect(parseSettingInput('targetBpm', 'fast')).toBeNull()
  })
})

describe('display helpers', () => {
  it('formats gain in dB', () => {
    expect(gainToDb(1)).toBe('0.0 dB')
    expect(gainToDb(0.5)).toBe('−6.0 dB')
    expect(gainToDb(0)).toBe('−∞ dB')
  })
  it('counts excluded records, always leaving one selectable', () => {
    expect(excludedCount(0.5, 10)).toBe(5)
    expect(excludedCount(0.5, 5)).toBe(2)
    expect(excludedCount(0.9, 2)).toBe(1)
    expect(excludedCount(0.9, 1)).toBe(0)
    expect(excludedCount(0.5, 0)).toBe(0)
  })
  it('picks the numeric settings only', () => {
    expect(pickNumeric({ ...DEFAULT_SETTINGS, lastPlaylistId: 'x' })).toEqual({
      targetBpm: 126,
      lockLeadBeats: 32,
      masterGain: 0.9,
      recentExclusionRatio: 0.5,
      maxStretchPercent: 10,
    })
  })
})
