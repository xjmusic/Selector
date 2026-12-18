import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_ONBOARDING, DEFAULT_SETTINGS, DEMO_ARTIST, REQUIRED_MILESTONES, type LibrarySnapshot, type SelectorRecord } from '@shared/types'
import { SettingsStore, applyOnboardingPatch, parseOnboarding, upgradedOnboarding } from './SettingsStore'

let dir: string
const defaultLibrary = resolve(tmpdir(), 'selector-default-library')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'selector-settings-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const open = async (): Promise<SettingsStore> => {
  const store = new SettingsStore(dir, defaultLibrary)
  await store.load()
  return store
}

describe('SettingsStore', () => {
  it('starts from the defaults when there is no file', async () => {
    const store = await open()
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.getLibraryDir()).toBe(defaultLibrary)
    expect(store.hasCustomLibraryDir()).toBe(false)
  })

  it('persists a patch merged over the current settings', async () => {
    const store = await open()
    const result = await store.set({ targetBpm: 132, lastPlaylistId: 'p1' })
    expect(result).toEqual({ ...DEFAULT_SETTINGS, targetBpm: 132, lastPlaylistId: 'p1' })
    await store.set({ masterGain: 0.5 })
    const reopened = await open()
    expect(reopened.get()).toEqual({ ...DEFAULT_SETTINGS, targetBpm: 132, masterGain: 0.5, lastPlaylistId: 'p1' })
  })

  it('clamps every numeric setting to its range', async () => {
    const store = await open()
    expect(await store.set({ targetBpm: 10, lockLeadBeats: 1, masterGain: -3, recentExclusionRatio: -0.2 })).toMatchObject({
      targetBpm: 60,
      lockLeadBeats: 4,
      masterGain: 0,
      recentExclusionRatio: 0,
    })
    expect(await store.set({ targetBpm: 999, lockLeadBeats: 9999, masterGain: 7, recentExclusionRatio: 1 })).toMatchObject({
      targetBpm: 200,
      lockLeadBeats: 256,
      masterGain: 1,
      recentExclusionRatio: 0.9,
    })
    expect(await store.set({ targetBpm: 127.5, lockLeadBeats: 31.6 })).toMatchObject({ targetBpm: 127.5, lockLeadBeats: 32 })
  })

  it('rejects values of the wrong type and keeps the previous settings', async () => {
    const store = await open()
    await store.set({ targetBpm: 140 })
    await expect(store.set({ targetBpm: Number.NaN })).rejects.toThrow(/targetBpm must be a finite number/)
    await expect(store.set({ masterGain: '1' as unknown as number })).rejects.toThrow(/masterGain/)
    await expect(store.set({ lastPlaylistId: 5 as unknown as string })).rejects.toThrow(/lastPlaylistId/)
    await expect(store.set(null as unknown as object)).rejects.toThrow(/must be an object/)
    expect(store.get().targetBpm).toBe(140)
    expect((await open()).get().targetBpm).toBe(140)
  })

  it('ignores unknown keys and clears lastPlaylistId with null or empty', async () => {
    const store = await open()
    const result = await store.set({ lastPlaylistId: 'p1', evil: true } as never)
    expect(result).toEqual({ ...DEFAULT_SETTINGS, lastPlaylistId: 'p1' })
    expect('lastPlaylistId' in (await store.set({ lastPlaylistId: null as unknown as string }))).toBe(false)
  })

  it('remembers where added music should live, and can be made to ask again', async () => {
    const store = await open()
    // Nothing is assumed for the DJ: the first import asks.
    expect(store.get().importMode).toBeUndefined()
    expect((await store.set({ importMode: 'reference' })).importMode).toBe('reference')
    expect((await open()).get().importMode).toBe('reference')
    expect((await store.set({ importMode: 'copy' })).importMode).toBe('copy')
    await expect(store.set({ importMode: 'move' as never })).rejects.toThrow(/importMode must be one of: reference, copy/)
    expect('importMode' in (await store.set({ importMode: null as never }))).toBe(false)
    // A hand-edited value that is neither is dropped, not obeyed.
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ settings: { importMode: 'symlink' } }))
    expect((await open()).get().importMode).toBeUndefined()
  })

  it('sanitises a hand-edited file instead of failing', async () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ settings: { targetBpm: 5000, masterGain: 'loud', lockLeadBeats: 16 }, libraryDir: 'not/absolute' }),
    )
    const store = await open()
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, targetBpm: 200, lockLeadBeats: 16 })
    expect(store.getLibraryDir()).toBe(defaultLibrary)
  })

  it('falls back to the backup, then to defaults, when the file is corrupt', async () => {
    const store = await open()
    await store.set({ targetBpm: 100 })
    await store.set({ targetBpm: 110 })
    writeFileSync(join(dir, 'settings.json'), '{"settings":')
    expect((await open()).get().targetBpm).toBe(100)
    writeFileSync(join(dir, 'settings.json.bak'), 'garbage')
    expect((await open()).get()).toEqual(DEFAULT_SETTINGS)
  })

  it('remembers the library folder independently of the settings', async () => {
    const store = await open()
    const chosen = resolve(dir, 'Music', 'Selector')
    await store.setLibraryDir(chosen)
    await store.set({ targetBpm: 120 })
    const reopened = await open()
    expect(reopened.getLibraryDir()).toBe(chosen)
    expect(reopened.hasCustomLibraryDir()).toBe(true)
    expect(reopened.get().targetBpm).toBe(120)
    await expect(store.setLibraryDir('relative')).rejects.toThrow(/absolute/)
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).libraryDir).toBe(chosen)
  })

  it('serialises concurrent sets', async () => {
    const store = await open()
    await Promise.all(Array.from({ length: 30 }, (_, i) => store.set(i % 2 ? { targetBpm: 100 + i } : { lockLeadBeats: 8 + i })))
    expect(store.get()).toMatchObject({ targetBpm: 129, lockLeadBeats: 36 })
    expect((await open()).get()).toEqual(store.get())
  })

  it('keeps the chosen audio output across a restart, clears it with null or an empty id, and refuses a malformed one', async () => {
    const store = await open()
    const chosen = { deviceId: 'abc123', label: 'Speakers (USB Audio Interface)' }
    expect((await store.set({ audioOutput: chosen })).audioOutput).toEqual(chosen)
    expect((await open()).get().audioOutput).toEqual(chosen)
    // Another setting does not disturb it.
    expect((await store.set({ targetBpm: 128 })).audioOutput).toEqual(chosen)
    await expect(store.set({ audioOutput: { deviceId: 5 } as never })).rejects.toThrow(/audioOutput/)
    await expect(store.set({ audioOutput: { deviceId: 'x'.repeat(300), label: 'too long' } })).rejects.toThrow(/audioOutput/)
    expect(store.get().audioOutput).toEqual(chosen)
    expect((await store.set({ audioOutput: null as never })).audioOutput).toBeUndefined()
    await store.set({ audioOutput: chosen })
    // "System default" is the absence of a choice, not a device called ''.
    expect((await store.set({ audioOutput: { deviceId: '', label: '' } })).audioOutput).toBeUndefined()
    expect((await open()).get().audioOutput).toBeUndefined()
  })

  it('keeps a cue output apart from the main one', async () => {
    const store = await open()
    const cue = { deviceId: 'hp1', label: 'Headphones (USB DJ Interface)' }
    expect((await store.set({ cueOutput: cue })).cueOutput).toEqual(cue)
    expect((await open()).get()).toMatchObject({ cueOutput: cue })
    expect((await open()).get().audioOutput).toBeUndefined()
    await expect(store.set({ cueOutput: { deviceId: 5 } as never })).rejects.toThrow(/cueOutput/)
    expect((await store.set({ cueOutput: null as never })).cueOutput).toBeUndefined()
  })

describe('onboarding', () => {
  const T1 = new Date('2026-12-01T10:00:00.000Z')
  const T2 = new Date('2026-12-02T10:00:00.000Z')

  it('starts from DEFAULT_ONBOARDING when the file has no onboarding key, without touching settings', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ settings: { targetBpm: 130 } }))
    const store = await open()
    expect(store.getOnboarding()).toEqual(DEFAULT_ONBOARDING)
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, targetBpm: 130 })
  })

  it('stamps milestones with the main process time and never overwrites one', async () => {
    const store = await open()
    const first = await store.updateOnboarding({ complete: ['imported'] }, T1)
    expect(first.completed.imported).toBe(T1.toISOString())
    const second = await store.updateOnboarding({ complete: ['imported', 'analysed'] }, T2)
    expect(second.completed).toEqual({ imported: T1.toISOString(), analysed: T2.toISOString() })
    expect((await open()).getOnboarding().completed).toEqual(second.completed)
    // Settings are a separate key: the tutorial never changes them.
    expect((await open()).get()).toEqual(DEFAULT_SETTINGS)
  })

  it('refuses unknown milestones, unknown keys and wrong types, and changes nothing then', async () => {
    const store = await open()
    await expect(store.updateOnboarding({ complete: ['imported', 'flying'] })).rejects.toThrow(/complete/)
    await expect(store.updateOnboarding({ tipsHidden: 'yes' })).rejects.toThrow(/tipsHidden/)
    await expect(store.updateOnboarding({ completedAt: 'now' })).rejects.toThrow(/completedAt/)
    await expect(store.updateOnboarding({ reset: false })).rejects.toThrow(/reset/)
    expect(store.getOnboarding()).toEqual(DEFAULT_ONBOARDING)
  })

  it('sets completedAt exactly when the last required milestone lands', () => {
    let state = DEFAULT_ONBOARDING
    for (const [index, id] of REQUIRED_MILESTONES.entries()) {
      expect(state.completedAt).toBeUndefined()
      state = applyOnboardingPatch(state, { complete: [id, 'touched'] }, `2026-12-0${index + 1}T00:00:00.000Z`)
    }
    expect(state.completedAt).toBe(`2026-12-0${REQUIRED_MILESTONES.length}T00:00:00.000Z`)
    // Bonus milestones do not count towards it, and a later write keeps the first time.
    expect(applyOnboardingPatch(state, { complete: ['planEdited'] }, '2027-01-01T00:00:00.000Z').completedAt).toBe(state.completedAt)
  })

  it('restarting keeps the welcome, shows the tips again and forgets the progress', () => {
    const done = applyOnboardingPatch({ ...DEFAULT_ONBOARDING, welcomeSeen: true, tipsHidden: true }, { complete: [...REQUIRED_MILESTONES], celebrated: true }, T1.toISOString())
    expect(done.completedAt).toBeDefined()
    const restarted = applyOnboardingPatch(done, { reset: true }, T2.toISOString())
    expect(restarted).toEqual({ ...DEFAULT_ONBOARDING, welcomeSeen: true, tipsHidden: false, completed: {} })
  })

  it('remembers when tips were switched back on after completion (reference tips), and not before', () => {
    const hidden = applyOnboardingPatch(DEFAULT_ONBOARDING, { tipsHidden: true }, T1.toISOString())
    expect(applyOnboardingPatch(hidden, { tipsHidden: false }, T2.toISOString()).tipsShownAgainAt).toBeUndefined()
    const done = applyOnboardingPatch(hidden, { complete: [...REQUIRED_MILESTONES] }, T1.toISOString())
    expect(applyOnboardingPatch(done, { tipsHidden: false }, T2.toISOString()).tipsShownAgainAt).toBe(T2.toISOString())
  })

  it('reads a damaged onboarding key as a fresh start that keeps welcomeSeen, and leaves the rest of the file alone', async () => {
    const library = resolve(dir, 'my library')
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ settings: { targetBpm: 124 }, libraryDir: library, onboarding: { version: 99, welcomeSeen: true, completed: [] } }))
    const store = await open()
    expect(store.getOnboarding()).toEqual({ ...DEFAULT_ONBOARDING, welcomeSeen: true })
    expect(store.get().targetBpm).toBe(124)
    expect(store.getLibraryDir()).toBe(library)
    expect(parseOnboarding('garbage')).toEqual(DEFAULT_ONBOARDING)
  })

  it('drops unknown milestones and bad times from the file, and a completedAt the milestones do not support', () => {
    const parsed = parseOnboarding({
      version: 1,
      welcomeSeen: true,
      tipsHidden: false,
      completed: { imported: '2026-12-01T00:00:00.000Z', flying: '2026-12-01T00:00:00.000Z', analysed: 'yesterday' },
      completedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(parsed).toEqual({ ...DEFAULT_ONBOARDING, welcomeSeen: true, completed: { imported: '2026-12-01T00:00:00.000Z' } })
  })

  describe('upgrading a settings file from before the tutorial', () => {
    const record = (id: string, artists: string[], audio = true): SelectorRecord =>
      ({ id, title: id, artists, prep: { markers: [], confirmed: false }, ...(audio ? { audio: { fileName: 'a.wav', importedAt: '2026-01-01T00:00:00.000Z' } } : {}) }) as unknown as SelectorRecord
    const libraryWith = (records: SelectorRecord[]): LibrarySnapshot => ({
      libraryDir: '/lib',
      records,
      playlists: [{ id: 'p1', name: 'Friday', provider: 'local', recordIds: records.map((r) => r.id) } as LibrarySnapshot['playlists'][number]],
    })

    it('counts a session played on their own music as performed', () => {
      const upgraded = upgradedOnboarding({ ...DEFAULT_SETTINGS, lastPlaylistId: 'p1' }, libraryWith([record('a', ['Someone'])]), T1.toISOString())
      expect(upgraded.completed).toEqual({ started: T1.toISOString(), watched: T1.toISOString() })
      expect(upgraded.welcomeSeen).toBe(false)
    })

    it('does not count the demo crate, a playlist that is gone, or no session at all', () => {
      expect(upgradedOnboarding({ ...DEFAULT_SETTINGS, lastPlaylistId: 'p1' }, libraryWith([record('d', [DEMO_ARTIST])]), T1.toISOString()).completed).toEqual({})
      expect(upgradedOnboarding({ ...DEFAULT_SETTINGS, lastPlaylistId: 'gone' }, libraryWith([record('a', ['Someone'])]), T1.toISOString()).completed).toEqual({})
      expect(upgradedOnboarding(DEFAULT_SETTINGS, libraryWith([record('a', ['Someone'])]), T1.toISOString()).completed).toEqual({})
    })

    it('happens once, only for a file without the key, and never for a fresh install', async () => {
      const library = libraryWith([record('a', ['Someone'])])
      const fresh = await open()
      await fresh.upgradeOnboarding(library, T1)
      expect(fresh.getOnboarding()).toEqual(DEFAULT_ONBOARDING)

      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ settings: { lastPlaylistId: 'p1' } }))
      const legacy = await open()
      await legacy.upgradeOnboarding(library, T1)
      expect(legacy.getOnboarding().completed.started).toBe(T1.toISOString())
      const reopened = await open()
      await reopened.upgradeOnboarding(library, T2)
      expect(reopened.getOnboarding().completed.started).toBe(T1.toISOString())
    })
  })
})
})
