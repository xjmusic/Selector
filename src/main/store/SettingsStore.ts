import { isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { ValidationError, asObject } from '../validate'
import { SerialQueue, readJsonWithBackup, writeFileAtomic } from './atomicFile'

const SETTINGS_FILE = 'settings.json'

interface SettingsFile {
  settings: Settings
  /** Absent until the user picks a folder: the default then follows the OS music folder. */
  libraryDir?: string
}

interface NumericRule {
  min: number
  max: number
  integer?: boolean
}

export const SETTINGS_LIMITS = {
  targetBpm: { min: 60, max: 200 },
  lockLeadBeats: { min: 4, max: 256, integer: true },
  masterGain: { min: 0, max: 1 },
  recentExclusionRatio: { min: 0, max: 0.9 },
} as const satisfies Record<string, NumericRule>

type NumericKey = keyof typeof SETTINGS_LIMITS
const NUMERIC_KEYS = Object.keys(SETTINGS_LIMITS) as NumericKey[]

function clampNumber(key: NumericKey, value: number): number {
  const rule: NumericRule = SETTINGS_LIMITS[key]
  const clamped = Math.min(rule.max, Math.max(rule.min, value))
  return rule.integer ? Math.round(clamped) : clamped
}

/**
 * Merges `patch` over `base`. Out-of-range numbers are clamped (a knob dragged
 * past its end should stop there, not fail); with `strict`, values of the wrong
 * type throw, otherwise (reading a hand-edited file) they are ignored.
 */
export function applySettingsPatch(base: Settings, patch: unknown, strict: boolean): Settings {
  const input = asObject(patch, 'settings')
  const next: Settings = { ...base }
  for (const key of NUMERIC_KEYS) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (strict) throw new ValidationError(`settings.${key} must be a finite number`)
      continue
    }
    next[key] = clampNumber(key, value)
  }
  if ('lastPlaylistId' in input) {
    const value = input.lastPlaylistId
    if (value === undefined || value === null || value === '') delete next.lastPlaylistId
    else if (typeof value === 'string' && value.length <= 200) next.lastPlaylistId = value
    else if (strict) throw new ValidationError('settings.lastPlaylistId must be a playlist id')
  }
  if ('audioOutput' in input) {
    const value = input.audioOutput
    if (value === undefined || value === null || value === '') {
      delete next.audioOutput
    } else {
      const choice = typeof value === 'object' ? (value as { deviceId?: unknown; label?: unknown }) : {}
      const { deviceId, label } = choice
      // An empty id is "the system default", which is what leaving the setting out means.
      if (typeof deviceId === 'string' && deviceId === '') delete next.audioOutput
      else if (typeof deviceId === 'string' && deviceId.length <= 256 && typeof label === 'string' && label.length <= 200) next.audioOutput = { deviceId, label }
      else if (strict) throw new ValidationError('settings.audioOutput must be { deviceId, label } or null')
    }
  }
  return next
}

function parseSettingsFile(raw: unknown): SettingsFile {
  const file = asObject(raw, SETTINGS_FILE)
  const settings = applySettingsPatch(DEFAULT_SETTINGS, file.settings ?? {}, false)
  const libraryDir = typeof file.libraryDir === 'string' && isAbsolute(file.libraryDir) ? file.libraryDir : undefined
  return { settings, ...(libraryDir ? { libraryDir } : {}) }
}

/**
 * settings.json in the app's userData folder: the user's Settings (merged over
 * DEFAULT_SETTINGS and clamped) plus where the library lives.
 */
export class SettingsStore {
  private readonly filePath: string
  private readonly queue = new SerialQueue()
  private file: SettingsFile = { settings: { ...DEFAULT_SETTINGS } }

  /**
   * @param dir               folder holding settings.json (Electron's userData)
   * @param defaultLibraryDir library location used until the user chooses one
   */
  constructor(
    dir: string,
    private readonly defaultLibraryDir: string,
  ) {
    this.filePath = join(dir, SETTINGS_FILE)
  }

  /** Reads settings.json; a missing or unreadable file yields the defaults. */
  async load(): Promise<Settings> {
    const read = await readJsonWithBackup(this.filePath, parseSettingsFile)
    this.file = read.value ?? { settings: { ...DEFAULT_SETTINGS } }
    return this.get()
  }

  get(): Settings {
    return { ...this.file.settings }
  }

  /** Applies a partial update (clamped), persists it and resolves to the full settings. */
  async set(patch: Partial<Settings>): Promise<Settings> {
    return this.queue.run(async () => {
      const settings = applySettingsPatch(this.file.settings, patch, true)
      await this.write({ ...this.file, settings })
      return this.get()
    })
  }

  getLibraryDir(): string {
    return this.file.libraryDir ?? this.defaultLibraryDir
  }

  /** True once the user has chosen a library folder (so the default no longer applies). */
  hasCustomLibraryDir(): boolean {
    return this.file.libraryDir !== undefined
  }

  async setLibraryDir(dir: string): Promise<void> {
    if (typeof dir !== 'string' || !isAbsolute(dir)) throw new ValidationError('Library folder must be an absolute path')
    const libraryDir = resolve(dir)
    return this.queue.run(() => this.write({ ...this.file, libraryDir }))
  }

  /** Resolves once every change queued so far has been written. */
  flush(): Promise<void> {
    return this.queue.idle()
  }

  private async write(file: SettingsFile): Promise<void> {
    await writeFileAtomic(this.filePath, JSON.stringify(file, null, 2), { keepBackup: true })
    this.file = file
  }
}
