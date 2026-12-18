import { isAbsolute, join, resolve } from 'node:path'
import {
  DEFAULT_ONBOARDING,
  DEFAULT_SETTINGS,
  DEMO_ARTIST,
  IMPORT_MODES,
  MILESTONE_IDS,
  ONBOARDING_VERSION,
  REQUIRED_MILESTONES,
  type LibrarySnapshot,
  type MilestoneId,
  type OnboardingState,
  type Settings,
} from '@shared/types'
import { ValidationError, asObject } from '../validate'
import { SerialQueue, readJsonWithBackup, writeFileAtomic } from './atomicFile'

const SETTINGS_FILE = 'settings.json'

interface SettingsFile {
  settings: Settings
  /** Absent until the user picks a folder: the default then follows the OS music folder. */
  libraryDir?: string
  /**
   * Tutorial progress. A sibling of `settings`, not part of it, so a milestone never re-applies the engine
   * settings. Absent in files written before v0.1.1 and in a fresh install.
   */
  onboarding?: OnboardingState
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
  maxStretchPercent: { min: 2, max: 50, integer: true },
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
  if ('importMode' in input) {
    const value = input.importMode
    // Clearing it makes the next import ask again.
    if (value === undefined || value === null || value === '') delete next.importMode
    else if (typeof value === 'string' && (IMPORT_MODES as readonly string[]).includes(value)) next.importMode = value as Settings['importMode']
    else if (strict) throw new ValidationError(`settings.importMode must be one of: ${IMPORT_MODES.join(', ')}`)
  }
  for (const key of ['audioOutput', 'cueOutput'] as const) {
    if (!(key in input)) continue
    const value = input[key]
    if (value === undefined || value === null || value === '') {
      delete next[key]
    } else {
      const choice = typeof value === 'object' ? (value as { deviceId?: unknown; label?: unknown }) : {}
      const { deviceId, label } = choice
      // An empty id is "the system default", which is what leaving the setting out means.
      if (typeof deviceId === 'string' && deviceId === '') delete next[key]
      else if (typeof deviceId === 'string' && deviceId.length <= 256 && typeof label === 'string' && label.length <= 200) next[key] = { deviceId, label }
      else if (strict) throw new ValidationError(`settings.${key} must be { deviceId, label } or null`)
    }
  }
  return next
}

const MILESTONES: ReadonlySet<string> = new Set(MILESTONE_IDS)
const isMilestone = (id: unknown): id is MilestoneId => typeof id === 'string' && MILESTONES.has(id)
const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))

const allRequired = (completed: OnboardingState['completed']): boolean => REQUIRED_MILESTONES.every((id) => completed[id] !== undefined)

/**
 * Merges a renderer's `OnboardingPatch` over `base`. Times come from `now`
 * only: the renderer says what happened, never when. A milestone already
 * stamped keeps its first time. The patch arrives over IPC, so anything
 * malformed throws and nothing of it is applied: it is all-or-nothing.
 */
export function applyOnboardingPatch(base: OnboardingState, patch: unknown, now: string): OnboardingState {
  const input = asObject(patch, 'onboarding')
  for (const key of Object.keys(input)) {
    if (!['welcomeSeen', 'tipsHidden', 'complete', 'celebrated', 'reset'].includes(key)) throw new ValidationError(`onboarding.${key} is not something that can be changed`)
  }
  for (const key of ['welcomeSeen', 'tipsHidden'] as const) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new ValidationError(`onboarding.${key} must be true or false`)
  }
  for (const key of ['celebrated', 'reset'] as const) {
    if (input[key] !== undefined && input[key] !== true) throw new ValidationError(`onboarding.${key} can only be true`)
  }
  const complete = input.complete
  if (complete !== undefined && (!Array.isArray(complete) || complete.length > MILESTONE_IDS.length * 2 || !complete.every(isMilestone))) {
    throw new ValidationError(`onboarding.complete must be a list of: ${MILESTONE_IDS.join(', ')}`)
  }

  let next: OnboardingState = { ...base, completed: { ...base.completed } }
  // A restart forgets progress but not the welcome: someone who asks for the tutorial again knows what the app is.
  if (input.reset === true) {
    next = { version: ONBOARDING_VERSION, welcomeSeen: base.welcomeSeen, tipsHidden: false, completed: {} }
  }
  if (typeof input.welcomeSeen === 'boolean') next.welcomeSeen = input.welcomeSeen
  if (typeof input.tipsHidden === 'boolean') {
    // Switching tips back on after everything is done asks for the quiet reference tips, not the tutorial again.
    if (base.tipsHidden && !input.tipsHidden && next.completedAt) next.tipsShownAgainAt = now
    next.tipsHidden = input.tipsHidden
  }
  for (const id of (complete as MilestoneId[] | undefined) ?? []) {
    if (next.completed[id] === undefined) next.completed[id] = now
  }
  if (!next.completedAt && allRequired(next.completed)) next.completedAt = now
  if (input.celebrated === true && !next.celebratedAt) next.celebratedAt = now
  return next
}

/**
 * The `onboarding` key as found in settings.json. Unknown milestone ids and
 * malformed times are dropped; a file of another version, or one whose shape is
 * wrong, starts over, keeping only whether the welcome was seen.
 */
export function parseOnboarding(raw: unknown): OnboardingState | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...DEFAULT_ONBOARDING, completed: {} }
  const value = raw as Record<string, unknown>
  const welcomeSeen = value.welcomeSeen === true
  if (value.version !== ONBOARDING_VERSION || typeof value.completed !== 'object' || value.completed === null || Array.isArray(value.completed)) {
    return { ...DEFAULT_ONBOARDING, completed: {}, welcomeSeen }
  }
  const completed: OnboardingState['completed'] = {}
  for (const [id, time] of Object.entries(value.completed as Record<string, unknown>)) {
    if (isMilestone(id) && isTime(time)) completed[id] = time
  }
  const state: OnboardingState = { version: ONBOARDING_VERSION, welcomeSeen, tipsHidden: value.tipsHidden === true, completed }
  for (const key of ['completedAt', 'celebratedAt', 'tipsShownAgainAt'] as const) {
    if (isTime(value[key])) state[key] = value[key]
  }
  // completedAt follows from the milestones; a hand-edited file cannot claim it without them.
  if (state.completedAt && !allRequired(completed)) delete state.completedAt
  return state
}

/**
 * Tutorial progress for someone upgrading from a version without a tutorial.
 * What their library shows (music imported, records prepared) the renderer
 * stamps by itself as soon as it looks; what only the past can tell is whether
 * they have performed. A remembered session playlist with their own music in it
 * says they have, so they are not walked to Start as if it were their first time.
 * They still get the welcome once: it explains this version.
 */
export function upgradedOnboarding(settings: Settings, library: LibrarySnapshot, now: string): OnboardingState {
  const playlist = settings.lastPlaylistId ? library.playlists.find((p) => p.id === settings.lastPlaylistId) : undefined
  const records = new Map(library.records.map((r) => [r.id, r]))
  const performedOwn =
    playlist?.recordIds.some((id) => {
      const record = records.get(id)
      return record !== undefined && record.audio !== undefined && !record.artists.includes(DEMO_ARTIST)
    }) ?? false
  return { ...DEFAULT_ONBOARDING, completed: performedOwn ? { started: now, watched: now } : {} }
}

function parseSettingsFile(raw: unknown): SettingsFile {
  const file = asObject(raw, SETTINGS_FILE)
  const settings = applySettingsPatch(DEFAULT_SETTINGS, file.settings ?? {}, false)
  const libraryDir = typeof file.libraryDir === 'string' && isAbsolute(file.libraryDir) ? file.libraryDir : undefined
  const onboarding = parseOnboarding(file.onboarding)
  return { settings, ...(libraryDir ? { libraryDir } : {}), ...(onboarding ? { onboarding } : {}) }
}

/**
 * settings.json in the app's userData folder: the user's Settings (merged over
 * DEFAULT_SETTINGS and clamped) plus where the library lives.
 */
export class SettingsStore {
  private readonly filePath: string
  private readonly queue = new SerialQueue()
  private file: SettingsFile = { settings: { ...DEFAULT_SETTINGS } }
  /** A settings file from before the tutorial existed was read: see `upgradeOnboarding`. */
  private legacyFile = false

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
    this.legacyFile = read.value !== null && read.value.onboarding === undefined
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

  getOnboarding(): OnboardingState {
    const onboarding = this.file.onboarding ?? DEFAULT_ONBOARDING
    return { ...onboarding, completed: { ...onboarding.completed } }
  }

  /** Validates and applies a patch from the renderer (see `applyOnboardingPatch`), persists it, resolves to the result. */
  async updateOnboarding(patch: unknown, now: Date = new Date()): Promise<OnboardingState> {
    return this.queue.run(async () => {
      const onboarding = applyOnboardingPatch(this.getOnboarding(), patch, now.toISOString())
      await this.write({ ...this.file, onboarding })
      return this.getOnboarding()
    })
  }

  /**
   * Once, for a settings file written by a version without the tutorial: gives
   * it tutorial progress from what is known about the user (see
   * `upgradedOnboarding`). A no-op for a fresh install and for every later start.
   */
  async upgradeOnboarding(library: LibrarySnapshot, now: Date = new Date()): Promise<void> {
    if (!this.legacyFile) return
    this.legacyFile = false
    const onboarding = upgradedOnboarding(this.file.settings, library, now.toISOString())
    return this.queue.run(() => this.write({ ...this.file, onboarding }))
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
