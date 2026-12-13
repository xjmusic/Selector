/**
 * The editing session of the Prepare screen: the preparation being worked on
 * (with undo history), what the library last received, and the two ways it
 * gets there — autosaved drafts and the explicit "Confirm prepared".
 *
 * Drafts are saved a moment after every edit, so nothing is lost by switching
 * records or screens; but a draft is never `confirmed`. Only `confirmPrepared`
 * signs a record off, and any later edit to its grid, meter or labels
 * withdraws that sign-off (the reducers in prepEdit.ts do so).
 */
import { create } from 'zustand'
import { beatCountFor, isUsableGrid } from '@core/grid'
import { analyzeStructure } from '@core/structure'
import type { GridSuggestion, MarkerId, Preparation, RecordId, SelectorRecord } from '@shared/types'
import { refreshForGrid } from '../audio/analysisService'
import { statusOf, useLibrary } from '../state/library'
import { errorMessage } from '../state/toasts'
import { roundBpm } from './gridMath'
import { canRedo, canUndo, commit, createHistory, redo, replacePresent, undo, type CommitOptions, type History } from './history'
import { DEFAULT_METER, findMarker, samePrep, setGrid } from './prepEdit'

export type SaveState = 'idle' | 'saving' | 'error'

export interface PrepareSession {
  recordId: RecordId | null
  history: History<Preparation>
  /** The preparation the library holds, as far as this session knows. */
  saved: Preparation | null
  selectedMarkerId: MarkerId | null
  /** Labels snap to bar lines instead of single beats. */
  snapToBar: boolean
  saveState: SaveState
  saveError: string | null
  confirming: boolean
  /** What the confirmation is doing right now, for the progress line. */
  confirmStage: string | null
}

const EMPTY_PREP: Preparation = { markers: [], confirmed: false }
const AUTOSAVE_DELAY_MS = 600

export const usePrepare = create<PrepareSession>(() => ({
  recordId: null,
  history: createHistory(EMPTY_PREP),
  saved: null,
  selectedMarkerId: null,
  snapToBar: true,
  saveState: 'idle',
  saveError: null,
  confirming: false,
  confirmStage: null,
}))

const state = (): PrepareSession => usePrepare.getState()
const recordOf = (recordId: RecordId): SelectorRecord | undefined => useLibrary.getState().library.records.find((r) => r.id === recordId)

export const currentPrep = (): Preparation => state().history.present
/**
 * 4/4 until the human says otherwise: without a meter nothing can be drawn or
 * validated, and it is what nearly every record in a DJ's crate is. The
 * default alone is not an edit — it is written with the first real one — so
 * merely opening a record never writes to the library.
 */
const withMeter = (prep: Preparation): Preparation => (prep.meter ? prep : { ...prep, meter: DEFAULT_METER })

export const isDirty = (session: PrepareSession): boolean =>
  session.saved !== null && !samePrep(session.history.present, withMeter(session.saved))

let saveTimer: ReturnType<typeof setTimeout> | undefined
let saveChain: Promise<boolean> = Promise.resolve(true)

function scheduleSave(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void flushSave()
  }, AUTOSAVE_DELAY_MS)
}

/**
 * Writes the current preparation to the library now, if it differs from what
 * is there. Saves are serialised; resolves to false when the write failed (the
 * reason is in `saveError`), in which case the edits are still only in memory.
 */
export function flushSave(): Promise<boolean> {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  saveChain = saveChain.then(async () => {
    const session = state()
    const { recordId } = session
    if (!recordId || !isDirty(session)) return true
    const prep = session.history.present
    usePrepare.setState({ saveState: 'saving', saveError: null })
    try {
      await window.selector.library.savePrep(recordId, prep)
    } catch (error) {
      if (state().recordId === recordId) usePrepare.setState({ saveState: 'error', saveError: errorMessage(error) })
      return false
    }
    if (state().recordId === recordId) {
      usePrepare.setState({ saved: prep, saveState: 'idle' })
      // Edits made while the write was in flight still need their own save.
      if (isDirty(state())) scheduleSave()
    }
    return true
  })
  return saveChain
}

/**
 * Starts a session on a record. The caller is responsible for flushing the
 * previous one first (see `flushSave`); whatever was unsaved there is dropped.
 */
export function openRecord(record: SelectorRecord): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  usePrepare.setState({
    recordId: record.id,
    history: createHistory(withMeter(record.prep)),
    saved: record.prep,
    selectedMarkerId: null,
    saveState: 'idle',
    saveError: null,
    confirming: false,
    confirmStage: null,
  })
}

export function closeRecord(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  usePrepare.setState({ recordId: null, history: createHistory(EMPTY_PREP), saved: null, selectedMarkerId: null, saveState: 'idle', saveError: null })
}

/** Applies an edit as one undo step (or folds it into the previous step, see CommitOptions.key). */
export function editPrep(reduce: (prep: Preparation) => Preparation, options?: CommitOptions): void {
  const session = state()
  if (!session.recordId || session.confirming) return
  const next = reduce(session.history.present)
  if (next === session.history.present) return
  usePrepare.setState({ history: commit(session.history, next, options) })
  scheduleSave()
}

function afterTimeTravel(history: History<Preparation>): void {
  const selected = state().selectedMarkerId
  usePrepare.setState({ history, selectedMarkerId: selected && findMarker(history.present, selected) ? selected : null })
  scheduleSave()
}

export function undoEdit(): void {
  const session = state()
  if (session.confirming || !canUndo(session.history)) return
  afterTimeTravel(undo(session.history))
}

export function redoEdit(): void {
  const session = state()
  if (session.confirming || !canRedo(session.history)) return
  afterTimeTravel(redo(session.history))
}

export function selectMarker(markerId: MarkerId | null): void {
  if (state().selectedMarkerId !== markerId) usePrepare.setState({ selectedMarkerId: markerId })
}

export function setSnapToBar(snapToBar: boolean): void {
  usePrepare.setState({ snapToBar })
}

/**
 * Gives a record that has no grid yet the detected one as a starting point
 * (README 8a). It is a draft like any other — never confirmed — and it is not
 * an undo step: there is nothing sensible to undo to.
 */
export function adoptDetectedGrid(recordId: RecordId, suggestion: GridSuggestion): boolean {
  const session = state()
  if (session.recordId !== recordId || session.history.present.grid || session.confirming) return false
  const grid = { bpm: roundBpm(suggestion.bpm), firstBeatSec: suggestion.firstBeatSec }
  if (!isUsableGrid(grid)) return false
  usePrepare.setState({ history: replacePresent(session.history, setGrid(session.history.present, grid)) })
  scheduleSave()
  return true
}

async function waitForStore(probe: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!probe()) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
}

/**
 * The human's sign-off (README 7d): makes sure the cached analysis was
 * computed against the final grid, checks the structure against the real beat
 * count, saves the preparation as confirmed and waits until the library agrees
 * the record is prepared. Rejects with a message fit for the human otherwise.
 */
export async function confirmPrepared(): Promise<void> {
  const session = state()
  const { recordId } = session
  if (!recordId || session.confirming) return
  const prep = session.history.present
  const grid = prep.grid
  const record = recordOf(recordId)
  if (!record?.audio) throw new Error('This record has no audio file.')
  if (!isUsableGrid(grid)) throw new Error('Set the beat grid first.')
  const estimate = analyzeStructure(prep, record.audio.durationSec !== undefined ? beatCountFor(grid, record.audio.durationSec) : 0)
  if (!estimate.valid) throw new Error(estimate.issues.find((issue) => issue.severity === 'error')?.message ?? 'The structure is not valid yet.')

  usePrepare.setState({ confirming: true, confirmStage: 'Saving the preparation…' })
  try {
    if (!(await flushSave())) throw new Error(`Could not save the preparation: ${state().saveError ?? 'unknown error'}`)
    usePrepare.setState({ confirmStage: 'Analysing against the final grid…' })
    const analysis = await refreshForGrid(recordId, grid)
    if (state().recordId !== recordId) return
    // The analysis knows the true beat count; a label past the end of the audio only shows up now.
    const structure = analyzeStructure(prep, analysis.beatCount, analysis)
    if (!structure.valid) throw new Error(structure.issues.find((issue) => issue.severity === 'error')?.message ?? 'The structure is not valid.')
    usePrepare.setState({ confirmStage: 'Confirming…' })
    const confirmed: Preparation = { ...prep, confirmed: true }
    // Not an undo step: confirming is a sign-off, not an edit. Undoing the last edit afterwards withdraws it again.
    usePrepare.setState({ history: replacePresent(state().history, confirmed) })
    if (!(await flushSave())) throw new Error(`Could not save the confirmation: ${state().saveError ?? 'unknown error'}`)
    const prepared = await waitForStore(() => {
      const current = recordOf(recordId)
      return current !== undefined && statusOf(current) === 'prepared'
    }, 5000)
    if (!prepared) throw new Error('The preparation was saved, but the library does not list the record as prepared.')
  } finally {
    if (state().recordId === recordId) usePrepare.setState({ confirming: false, confirmStage: null })
  }
}
