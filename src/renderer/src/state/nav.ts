import { create } from 'zustand'
import type { PlaylistId, RecordId } from '@shared/types'

export type Screen = 'library' | 'connections' | 'prepare' | 'perform' | 'settings'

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

export const useNav = create<NavState>((set) => ({
  screen: 'library',
  recordId: undefined,
  playlistId: undefined,
  go(screen, params) {
    set((state) => ({
      screen,
      recordId: params && 'recordId' in params ? params.recordId : state.recordId,
      playlistId: params && 'playlistId' in params ? params.playlistId : state.playlistId,
    }))
  },
}))
