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
import type { StructureSuggestion } from '@core/suggest'
import type { GridSuggestion, MarkerId, Preparation, RecordId, SelectorRecord } from '@shared/types'
import { refreshForGrid } from '../audio/analysisService'
import { statusOf, useLibrary } from '../state/library'
import { errorMessage } from '../state/toasts'
import { reportUsage } from '../usage/report'
import { roundBpm } from './gridMath'
import { canRedo, canUndo, commit, createHistory, redo, replacePresent, undo, type CommitOptions, type History } from './history'
import { DEFAULT_METER, findMarker, samePrep, setGrid } from './prepEdit'
import type { PrepareStepId } from './prepareSteps'
import { acceptSuggestions, applySuggestion, clearSuggestions } from './suggestEdit'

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
  /**
   * The human has listened to the grid of the open record (or said it sounds right) since it last changed
   * (see prepareSteps.ts). Not stored with the record: it is about this visit.
   */
  gridChecked: boolean
  /** The human said "Breaks sound right" for the open record in this sitting (see prepareSteps.ts). */
  breaksChecked: boolean
  /**
   * The human has set the meter or the downbeat of the open record themselves, so a suggestion must keep
   * to it instead of estimating the bar phase from the audio.
   */
  meterIsHumans: boolean
  /** Suggestions have been placed on the open record once in this sitting; they are not placed again unasked. */
  suggestionsPlaced: boolean
  /** What the last suggestion said about itself (how sure it was, what it could not find), for the Markers panel. */
  suggestionNotes: string[]
  /**
   * The step of the open record the Prepare strip is on, published by the workbench for the tutorial:
   * a step id, 'done' for a prepared record, null when no record is open.
   */
  step: PrepareStepId | 'done' | null
  /** After Confirm, open the next record that still needs preparing. A preference of this install. */
  autoNext: boolean
}

const EMPTY_PREP: Preparation = { markers: [], confirmed: false }
const AUTOSAVE_DELAY_MS = 600
/** localStorage, not Settings: it is a habit of this one screen and nothing outside the renderer reads it. */
const AUTO_NEXT_KEY = 'xj.prepare.autoNext'

function readAutoNext(): boolean {
  try {
    return globalThis.localStorage?.getItem(AUTO_NEXT_KEY) !== 'off'
  } catch {
    return true
  }
}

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
  gridChecked: false,
  breaksChecked: false,
  meterIsHumans: false,
  suggestionsPlaced: false,
  suggestionNotes: [],
  step: null,
  autoNext: readAutoNext(),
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
    // Confirmed by hand when it was last saved: its grid and Breaks were heard then. Only a later edit of the grid
    // (which resets this) asks for another listen. A record accepted from its suggestions was never heard.
    gridChecked: record.prep.confirmed && !record.prep.quick,
    breaksChecked: record.prep.confirmed && !record.prep.quick,
    // A stored meter that differs from the default, or labels set against it, can only be the human's doing.
    meterIsHumans:
      record.prep.meter !== undefined &&
      (record.prep.markers.length > 0 || record.prep.meter.beatsPerBar !== DEFAULT_METER.beatsPerBar || record.prep.meter.downbeatOffset !== DEFAULT_METER.downbeatOffset),
    suggestionsPlaced: false,
    suggestionNotes: [],
    step: null,
  })
}

export function closeRecord(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer)
  saveTimer = undefined
  usePrepare.setState({ recordId: null, history: createHistory(EMPTY_PREP), saved: null, selectedMarkerId: null, saveState: 'idle', saveError: null, gridChecked: false, breaksChecked: false, meterIsHumans: false, suggestionsPlaced: false, suggestionNotes: [], step: null })
}

/** Applies an edit as one undo step (or folds it into the previous step, see CommitOptions.key). */
export function editPrep(reduce: (prep: Preparation) => Preparation, options?: CommitOptions): void {
  const session = state()
  if (!session.recordId || session.confirming) return
  const present = session.history.present
  const next = reduce(present)
  if (next === present) return
  const meterChanged =
    next.meter !== present.meter &&
    (next.meter?.beatsPerBar !== present.meter?.beatsPerBar || next.meter?.downbeatOffset !== present.meter?.downbeatOffset || next.meter?.beatUnit !== present.meter?.beatUnit)
  const gridChanged = next.grid !== present.grid && (next.grid?.bpm !== present.grid?.bpm || next.grid?.firstBeatSec !== present.grid?.firstBeatSec)
  usePrepare.setState({
    history: commit(session.history, next, options),
    // A grid that just changed has not been heard yet: the step asks for a listen (or "Grid sounds right") again.
    // Label edits say nothing about the grid and do not tick it.
    ...(gridChanged || meterChanged ? { gridChecked: false } : {}),
    ...(meterChanged ? { meterIsHumans: true } : {}),
    // Once the human has worked on the markers, a draft is never placed unasked again (not even after they delete them all).
    ...(next.markers !== present.markers ? { suggestionsPlaced: true } : {}),
  })
  scheduleSave()
}

/** "Grid sounds right": the human has listened and is moving on. */
export function markGridChecked(): void {
  if (state().recordId && !state().gridChecked) usePrepare.setState({ gridChecked: true })
}

/** "Breaks sound right": the human has listened to the suggested Breaks around the Prime Drop. */
export function markBreaksChecked(): void {
  if (state().recordId && !state().breaksChecked) usePrepare.setState({ breaksChecked: true })
}

/** Published by the workbench so that the tutorial can follow along without recomputing the structure. */
export function publishStep(recordId: RecordId, step: PrepareStepId | 'done'): void {
  if (state().recordId === recordId && state().step !== step) usePrepare.setState({ step })
}

export function setAutoNext(autoNext: boolean): void {
  usePrepare.setState({ autoNext })
  try {
    globalThis.localStorage?.setItem(AUTO_NEXT_KEY, autoNext ? 'on' : 'off')
  } catch {
    // Without storage the choice lasts for this run only.
  }
}

/**
 * Places suggested Drops and Breaks on a record that has no labels yet (README 8c: a draft for the human
 * to check). Like the detected grid it is a starting point, not an edit: no undo step, never confirmed,
 * and done at most once per visit so that clearing the suggestions is respected.
 */
export function placeSuggestions(recordId: RecordId, suggestion: StructureSuggestion): boolean {
  const session = state()
  const prep = session.history.present
  if (session.recordId !== recordId || session.confirming || session.suggestionsPlaced) return false
  if (prep.markers.length > 0 || prep.confirmed || prep.primeDropMarkerId !== undefined) return false
  usePrepare.setState({ suggestionsPlaced: true, suggestionNotes: suggestion.notes })
  const next = applySuggestion(prep, suggestion)
  if (next === prep) return false
  usePrepare.setState({ history: replacePresent(state().history, next) })
  scheduleSave()
  return true
}

/**
 * "Suggest again": replaces the suggestions the human has not handled with fresh ones, as one undo step.
 * The human's own labels, and a meter or downbeat they set, are kept.
 */
export function suggestAgain(suggestion: StructureSuggestion): void {
  const session = state()
  if (!session.recordId || session.confirming) return
  // Not through editPrep: taking a suggestion says nothing about whether the human has checked the grid.
  const next = applySuggestion(session.history.present, suggestion)
  usePrepare.setState({ suggestionsPlaced: true, suggestionNotes: suggestion.notes })
  if (next === session.history.present) return
  usePrepare.setState({ history: commit(session.history, next) })
  scheduleSave()
}

/** "Clear suggestions": removes what is still only suggested, as one undo step. */
export function clearSuggested(): void {
  const session = state()
  if (!session.recordId || session.confirming) return
  const next = clearSuggestions(session.history.present)
  if (next === session.history.present) return
  const selected = session.selectedMarkerId
  usePrepare.setState({ history: commit(session.history, next), suggestionsPlaced: true, selectedMarkerId: selected && findMarker(next, selected) ? selected : null })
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
    // The human has looked at the labels and signs the record off: suggestions they kept are their labels now (README 8c).
    const confirmed: Preparation = { ...acceptSuggestions(prep), confirmed: true }
    // Confirmed here, with the record open: whatever was accepted unheard before has now been looked at.
    delete confirmed.quick
    // Not an undo step: confirming is a sign-off, not an edit. Undoing the last edit afterwards withdraws it again.
    usePrepare.setState({ history: replacePresent(state().history, confirmed) })
    if (!(await flushSave())) throw new Error(`Could not save the confirmation: ${state().saveError ?? 'unknown error'}`)
    const prepared = await waitForStore(() => {
      const current = recordOf(recordId)
      return current !== undefined && statusOf(current) === 'prepared'
    }, 5000)
    if (!prepared) throw new Error('The preparation was saved, but the library does not list the record as prepared.')
    // Signed off, and the library agrees: one record confirmed, for usage reporting.
    reportUsage('record-confirmed')
  } finally {
    if (state().recordId === recordId) usePrepare.setState({ confirming: false, confirmStage: null })
  }
}
