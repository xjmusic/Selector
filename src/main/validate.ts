/**
 * Small assertion helpers for data that crosses a trust boundary (renderer IPC
 * arguments, files read back from disk). Each throws an Error whose message
 * names the offending value, because that message is what the renderer shows.
 */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

const fail = (message: string): never => {
  throw new ValidationError(message)
}

export function asObject(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(`${name} must be an object`)
  return value as Record<string, unknown>
}

export interface StringRules {
  /** Maximum length in UTF-16 units (default 1000). */
  max?: number
  /** Allow '' (default false). The value is never trimmed implicitly. */
  allowEmpty?: boolean
}

export function asString(value: unknown, name: string, rules: StringRules = {}): string {
  if (typeof value !== 'string') return fail(`${name} must be a string`)
  if (!rules.allowEmpty && value.trim() === '') return fail(`${name} must not be empty`)
  const max = rules.max ?? 1000
  if (value.length > max) return fail(`${name} must be at most ${max} characters`)
  return value
}

export function asOptionalString(value: unknown, name: string, rules: StringRules = {}): string | undefined {
  if (value === undefined || value === null) return undefined
  return asString(value, name, { allowEmpty: true, ...rules })
}

export interface NumberRules {
  min?: number
  max?: number
}

export function asFiniteNumber(value: unknown, name: string, rules: NumberRules = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`${name} must be a finite number`)
  if (rules.min !== undefined && value < rules.min) return fail(`${name} must be at least ${rules.min}`)
  if (rules.max !== undefined && value > rules.max) return fail(`${name} must be at most ${rules.max}`)
  return value
}

export function asInteger(value: unknown, name: string, rules: NumberRules = {}): number {
  const n = asFiniteNumber(value, name, rules)
  if (!Number.isInteger(n)) return fail(`${name} must be an integer`)
  return n
}

export function asBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') return fail(`${name} must be a boolean`)
  return value
}

export function asArray(value: unknown, name: string, maxLength = 100_000): unknown[] {
  if (!Array.isArray(value)) return fail(`${name} must be an array`)
  if (value.length > maxLength) return fail(`${name} must have at most ${maxLength} items`)
  return value
}

export function asStringArray(value: unknown, name: string, rules: StringRules = {}, maxLength = 10_000): string[] {
  return asArray(value, name, maxLength).map((item, index) => asString(item, `${name}[${index}]`, rules))
}

export function asNumberArray(value: unknown, name: string, maxLength = 10_000_000): number[] {
  const items = asArray(value, name, maxLength)
  for (let i = 0; i < items.length; i++) {
    if (typeof items[i] !== 'number' || !Number.isFinite(items[i])) return fail(`${name}[${i}] must be a finite number`)
  }
  return items as number[]
}

export function asOneOf<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    return fail(`${name} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

/** Ids are opaque, but they end up in file paths and URLs, so keep them tame. */
export function asId(value: unknown, name: string): string {
  const id = asString(value, name, { max: 200 })
  if (!/^[A-Za-z0-9._:-]+$/.test(id) || id === '.' || id === '..') return fail(`${name} is not a valid id`)
  return id
}

export function asHttpUrl(value: unknown, name: string): string {
  const text = asString(value, name, { max: 4000 })
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return fail(`${name} is not a valid URL`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fail(`${name} must be an http(s) URL`)
  return url.toString()
}
