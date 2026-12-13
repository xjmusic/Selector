import { create } from 'zustand'
import type { PlaylistId, RecordId } from '@shared/types'

export type Screen = 'library' | 'connections' | 'prepare' | 'perform' | 'settings'

const SCREENS: readonly Screen[] = ['library', 'connections', 'prepare', 'perform', 'settings']

export interface NavParams {
  recordId?: RecordId
  playlistId?: PlaylistId
}

export interface NavState extends NavParams {
  screen: Screen
  /**
   * Switches screen. Params given replace the current ones; params omitted are
   * kept, so returning to Prepare reopens the record that was being worked on.
   */
  go(screen: Screen, params?: NavParams): void
}

/** Where the last view is remembered between launches (the profile's own storage, like the window position). */
const STORAGE_KEY = 'selector.nav.v1'

export interface StoredNav extends NavParams {
  screen: Screen
}

/**
 * Reads what a previous launch stored. Anything that is not exactly what this
 * version writes is ignored: a view is a convenience, never worth a failed start.
 */
export function parseStoredNav(raw: string | null | undefined): StoredNav | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const { screen, playlistId, recordId } = value as Record<string, unknown>
    if (typeof screen !== 'string' || !SCREENS.includes(screen as Screen)) return null
    const idOf = (id: unknown): string | undefined => (typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : undefined)
    const stored: StoredNav = { screen: screen as Screen }
    const playlist = idOf(playlistId)
    const record = idOf(recordId)
    if (playlist) stored.playlistId = playlist
    if (record) stored.recordId = record
    return stored
  } catch {
    return null
  }
}

/**
 * The stored view with the ids that no longer exist taken out: the playlist
 * may have been deleted since, or the library folder changed.
 */
export function pruneNav(nav: StoredNav, existing: { playlistIds: ReadonlySet<string>; recordIds: ReadonlySet<string> }): StoredNav {
  const pruned: StoredNav = { screen: nav.screen }
  if (nav.playlistId && existing.playlistIds.has(nav.playlistId)) pruned.playlistId = nav.playlistId
  if (nav.recordId && existing.recordIds.has(nav.recordId)) pruned.recordId = nav.recordId
  return pruned
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const restored = parseStoredNav(storage()?.getItem(STORAGE_KEY))

export const useNav = create<NavState>((set) => ({
  // A relaunch reopens where the last one was closed: the same screen, the same playlist, the same record.
  screen: restored?.screen ?? 'library',
  recordId: restored?.recordId,
  playlistId: restored?.playlistId,
  go(screen, params) {
    set((state) => ({
      screen,
      recordId: params && 'recordId' in params ? params.recordId : state.recordId,
      playlistId: params && 'playlistId' in params ? params.playlistId : state.playlistId,
    }))
  },
}))

useNav.subscribe((state) => {
  const stored: StoredNav = { screen: state.screen, ...(state.playlistId ? { playlistId: state.playlistId } : {}), ...(state.recordId ? { recordId: state.recordId } : {}) }
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // Storage full or unavailable: the next launch simply opens on the Library.
  }
})

/** Drops restored ids that are not in the library that was opened. Called once, when the library has loaded. */
export function pruneRestoredNav(existing: { playlistIds: ReadonlySet<string>; recordIds: ReadonlySet<string> }): void {
  const state = useNav.getState()
  const pruned = pruneNav({ screen: state.screen, playlistId: state.playlistId, recordId: state.recordId }, existing)
  if (pruned.playlistId !== state.playlistId || pruned.recordId !== state.recordId) useNav.setState({ playlistId: pruned.playlistId, recordId: pruned.recordId })
}
