import type { Settings } from '@shared/types'

export interface NumberLimits {
  min: number
  max: number
  /** Values are rounded to a multiple of this. */
  step: number
}

export type NumericSetting = 'targetBpm' | 'lockLeadBeats' | 'masterGain' | 'recentExclusionRatio' | 'maxStretchPercent'

export const SETTING_LIMITS: Record<NumericSetting, NumberLimits> = {
  // Time-stretching sounds poor far from a record's own tempo; this range covers dance music generously.
  targetBpm: { min: 60, max: 200, step: 0.1 },
  // One bar is the least lead that still lets the engine schedule the incoming deck sample-accurately.
  lockLeadBeats: { min: 4, max: 256, step: 1 },
  masterGain: { min: 0, max: 1, step: 0.01 },
  // Never 100%: excluding the whole collection would leave nothing to select (README 9c).
  recentExclusionRatio: { min: 0, max: 0.9, step: 0.05 },
  // Under 2% few crates would get through; past 50% nothing is left out, and a record stretched that far is a sound effect.
  maxStretchPercent: { min: 2, max: 50, step: 1 },
}

/** Clamps and snaps a number to the setting's limits. Null when the input is not a finite number. */
export function normalizeSetting(key: NumericSetting, value: number): number | null {
  if (!Number.isFinite(value)) return null
  const { min, max, step } = SETTING_LIMITS[key]
  const snapped = Math.round(value / step) * step
  // Rounding to the step's decimals removes float dust such as 126.30000000000001.
  const decimals = Math.max(0, -Math.floor(Math.log10(step)))
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(decimals))
}

/** Parses what a human typed ("126", "126,5", " 128 bpm "). Null when it is not a number. */
export function parseSettingInput(key: NumericSetting, text: string): number | null {
  const match = text.trim().replace(',', '.').match(/^-?\d+(\.\d+)?/)
  return match ? normalizeSetting(key, Number(match[0])) : null
}

export function gainToDb(gain: number): string {
  if (gain <= 0) return '−∞ dB'
  const db = 20 * Math.log10(gain)
  return `${db > -0.05 ? '0.0' : db.toFixed(1).replace('-', '−')} dB`
}

/** How many of `collectionSize` records the recent-exclusion rule removes from selection (README 9c). */
export function excludedCount(ratio: number, collectionSize: number): number {
  return Math.min(Math.max(0, collectionSize - 1), Math.floor(collectionSize * ratio))
}

export function pickNumeric(settings: Settings): Pick<Settings, NumericSetting> {
  const { targetBpm, lockLeadBeats, masterGain, recentExclusionRatio, maxStretchPercent } = settings
  return { targetBpm, lockLeadBeats, masterGain, recentExclusionRatio, maxStretchPercent }
}
