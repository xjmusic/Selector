/** Small text helpers shared by the modules that write human-readable rationale. */

export function formatClock(sec: number): string {
  const whole = Math.max(0, Math.round(sec))
  const m = Math.floor(whole / 60)
  const s = whole % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

/** "16 bars", "1 bar", "6.5 bars". */
export function formatBars(bars: number): string {
  const rounded = Math.round(bars * 100) / 100
  return `${rounded} ${rounded === 1 ? 'bar' : 'bars'}`
}

export function formatBeats(beats: number): string {
  const rounded = Math.round(beats * 100) / 100
  return `${rounded} ${rounded === 1 ? 'beat' : 'beats'}`
}

export function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`
}

export function formatScore(value: number): string {
  return value.toFixed(2)
}

export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  switch (n % 10) {
    case 1:
      return `${n}st`
    case 2:
      return `${n}nd`
    case 3:
      return `${n}rd`
    default:
      return `${n}th`
  }
}

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1)
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0
  let sum = 0
  for (const v of values) sum += v
  return sum / values.length
}
