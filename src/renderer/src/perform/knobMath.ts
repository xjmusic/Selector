/** Arithmetic of the rotary controls: drag, wheel and keyboard to value, value to angle and label. */
import { filterFrequencies } from '../engine/graph'

export interface KnobRange {
  min: number
  max: number
  /** Where a double-click returns the knob, and where it clicks into a detent. */
  neutral: number
}

export const EQ_RANGE: KnobRange = { min: 0, max: 1.5, neutral: 1 }
export const FILTER_RANGE: KnobRange = { min: -1, max: 1, neutral: 0 }
export const ECHO_RANGE: KnobRange = { min: 0, max: 1, neutral: 0 }
export const FADER_RANGE: KnobRange = { min: 0, max: 1, neutral: 1 }

/** Pixels of vertical drag for the full travel of a knob. */
export const DRAG_TRAVEL_PX = 150
const FINE_FACTOR = 0.25
/** Share of the range around neutral that snaps to it while dragging coarsely. */
const DETENT = 0.025

export const clampToRange = (value: number, range: KnobRange): number => Math.min(range.max, Math.max(range.min, value))

/** Value after dragging `dyPx` upwards (positive = up = more) from `startValue`. */
export function valueFromDrag(startValue: number, dyPx: number, range: KnobRange, fine: boolean): number {
  const span = range.max - range.min
  const raw = clampToRange(startValue + (dyPx / DRAG_TRAVEL_PX) * span * (fine ? FINE_FACTOR : 1), range)
  if (!fine && Math.abs(raw - range.neutral) < span * DETENT) return range.neutral
  return raw
}

/** The wheel is the fine control: one percent of the range per notch, no detent. */
export function valueFromWheel(value: number, deltaY: number, range: KnobRange): number {
  if (deltaY === 0) return value
  const notches = Math.max(-4, Math.min(4, -deltaY / 100))
  return clampToRange(value + notches * (range.max - range.min) * 0.01, range)
}

/** Arrow keys: 2% of the range, 0.5% with Shift. */
export function valueFromKey(value: number, direction: 1 | -1, range: KnobRange, fine: boolean): number {
  return clampToRange(value + direction * (range.max - range.min) * (fine ? 0.005 : 0.02), range)
}

/** Pointer angle in degrees, −135 (min) … +135 (max), 0 straight up. */
export function knobAngle(value: number, range: KnobRange): number {
  const t = (clampToRange(value, range) - range.min) / (range.max - range.min)
  return -135 + t * 270
}

/** A point on the knob's circle for an angle from `knobAngle` (SVG coordinates, y down). */
export function polar(cx: number, cy: number, radius: number, angleDeg: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) }
}

/** SVG arc path from one knob angle to another, clockwise when `to` > `from`. */
export function arcPath(cx: number, cy: number, radius: number, fromDeg: number, toDeg: number): string {
  const a = Math.min(fromDeg, toDeg)
  const b = Math.max(fromDeg, toDeg)
  if (b - a < 0.01) return ''
  const start = polar(cx, cy, radius, a)
  const end = polar(cx, cy, radius, b)
  const large = b - a > 180 ? 1 : 0
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}

export function formatDb(db: number): string {
  if (!Number.isFinite(db)) return '−∞'
  const rounded = Math.round(db * 10) / 10
  if (rounded === 0) return '0.0'
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}`
}

/** EQ knob reading in dB: unity is 0 dB, fully down is silence. */
export function eqLabel(value: number): string {
  return value <= 0.001 ? '−∞ dB' : `${formatDb(20 * Math.log10(value))} dB`
}

/** Below this the engine bypasses the filter completely. */
export const FILTER_BYPASS = 0.03

/** Sample rate the filter label is worked out at; only the Nyquist cap of the low-pass depends on it, far above what is shown. */
const LABEL_SAMPLE_RATE = 48_000

/** "450 Hz", "1.2 kHz", "12 kHz": a cutoff as a DJ reads it. */
export function formatCutoff(hz: number): string {
  if (hz < 1000) return `${Math.round(hz / 10) * 10 || Math.round(hz)} Hz`
  return `${(hz / 1000).toFixed(hz < 10_000 ? 1 : 0)} kHz`
}

/**
 * The filter knob's reading: the real cutoff of the sweep (`filterFrequencies`), so "HP 80" can no longer be
 * read as 80 Hz when it meant 80% of the travel.
 */
export function filterLabel(value: number): string {
  if (Math.abs(value) < FILTER_BYPASS) return 'OFF'
  const { lowpassHz, highpassHz } = filterFrequencies(value, LABEL_SAMPLE_RATE)
  return value < 0 ? `LP ${formatCutoff(lowpassHz)}` : `HP ${formatCutoff(highpassHz)}`
}

/** The same reading in words, for the session log: "high-pass 80 Hz", "low-pass 9.7 kHz", "off". */
export function filterDescription(value: number): string {
  if (Math.abs(value) < FILTER_BYPASS) return 'off'
  const { lowpassHz, highpassHz } = filterFrequencies(value, LABEL_SAMPLE_RATE)
  return value < 0 ? `low-pass ${formatCutoff(lowpassHz)}` : `high-pass ${formatCutoff(highpassHz)}`
}

export const percentLabel = (value: number): string => `${Math.round(value * 100)}%`

/** Meter deflection 0..1 for a linear RMS level, on a −48…0 dB scale so quiet bands still move the needle. */
export function meterFraction(level: number): number {
  if (!(level > 0)) return 0
  const db = 20 * Math.log10(level)
  return Math.min(1, Math.max(0, (db + 48) / 48))
}
