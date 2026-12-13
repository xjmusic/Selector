import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { SettingsStore } from './SettingsStore'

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
})
