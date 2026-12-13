/**
 * View state of the Perform screen that must survive leaving it: the shell
 * unmounts screens on navigation while the session plays on, and coming back
 * should find the zoom and the open panels as they were.
 */
import { create } from 'zustand'
import { LOG_KINDS, type LogKind } from './logModel'
import { DEFAULT_BEATS_VISIBLE, clampBeatsVisible } from './timelineMath'

export type SideTab = 'next' | 'log'

interface PerformUi {
  beatsVisible: number
  sideTab: SideTab
  logKinds: ReadonlySet<LogKind>
  helpOpen: boolean
  setBeatsVisible(beats: number): void
  setSideTab(tab: SideTab): void
  toggleLogKind(kind: LogKind): void
  setHelpOpen(open: boolean): void
}

export const usePerformUi = create<PerformUi>((set) => ({
  beatsVisible: DEFAULT_BEATS_VISIBLE,
  sideTab: 'next',
  logKinds: new Set(LOG_KINDS),
  helpOpen: false,
  setBeatsVisible: (beats) => set({ beatsVisible: clampBeatsVisible(beats) }),
  setSideTab: (sideTab) => set({ sideTab }),
  toggleLogKind: (kind) =>
    set((state) => {
      const logKinds = new Set(state.logKinds)
      if (logKinds.has(kind)) logKinds.delete(kind)
      else logKinds.add(kind)
      return { logKinds }
    }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
}))
