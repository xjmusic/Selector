/**
 * The four steps of preparing a record, derived from real state — nothing
 * about them is stored. Pure, so the Prepare step strip and the tutorial read
 * the same answer.
 *
 *   1 Check the grid → 2 Mark your favourite part → 3 Check the breaks → 4 Confirm
 *
 * The current step is the first one that is not done. A step never blocks the
 * human: every command works at every step; the strip only says what is left.
 */
import { formatBars } from '@core/format'
import { isUsableGrid } from '@core/grid'
import { MIN_RUNWAY_BARS } from '@core/structure'
import type { Preparation, RecordStructure } from '@shared/types'

export type PrepareStepId = 'grid' | 'prime' | 'breaks' | 'confirm'
export const PREPARE_STEP_IDS: readonly PrepareStepId[] = ['grid', 'prime', 'breaks', 'confirm']

export const PREPARE_STEP_TITLE: Record<PrepareStepId, string> = {
  grid: 'Check the grid',
  prime: 'Mark your favourite part',
  breaks: 'Check the breaks',
  confirm: 'Confirm',
}

export interface PrepareStepInput {
  prep: Preparation
  /** `analyzeStructure` of `prep` against the record's beat count. */
  structure: RecordStructure
  /** Status prepared, confirmed, and nothing unsaved. */
  isPrepared: boolean
  /**
   * The human has checked the grid in this sitting since it last changed: listened to it with the click, or
   * said "Grid sounds right". Not stored: a confirmation by hand stands in for it later.
   */
  gridChecked: boolean
  /**
   * The human said "Breaks sound right" in this sitting. Breaks they placed or moved themselves need no such
   * word; suggested ones do, or the step would tick itself before anybody listened.
   */
  breaksChecked?: boolean
  /** The analysis is still running: no detected grid, no suggestions yet. */
  analysing: boolean
  /** The audio is decoded and can be played. */
  audioReady: boolean
}

export interface PrepareStep {
  id: PrepareStepId
  done: boolean
}

const hasError = (structure: RecordStructure, test: (code: string) => boolean): boolean =>
  structure.issues.some((issue) => issue.severity === 'error' && test(issue.code))

/** True when a record was signed off by a human who had it open, not accepted from its suggestions unheard. */
const confirmedByHand = (prep: Preparation): boolean => prep.confirmed && !prep.quick

/**
 * The suggested Breaks either side of the Prime Drop that nobody has handled yet. The edges of the
 * record stand in for a Break when there is none, and there is nothing to check there.
 */
export function unheardBreaks(prep: Preparation, structure: RecordStructure): number {
  const prime = structure.prime
  if (!prime) return 0
  return [prime.preprimeBreakBeat, prime.postprimeBreakBeat].filter((beat) => prep.markers.some((m) => m.kind === 'break' && m.beat === beat && m.suggested)).length
}

export function prepareSteps(input: PrepareStepInput): PrepareStep[] {
  const { prep, structure, isPrepared, gridChecked } = input
  const gridValid = isUsableGrid(prep.grid) && !hasError(structure, (code) => code.startsWith('grid.') || code.startsWith('meter.'))
  const primeChosen = prep.primeDropMarkerId !== undefined && !hasError(structure, (code) => code === 'prime.missing' || code === 'prime.notDrop')
  const breaksHeard = input.breaksChecked === true || confirmedByHand(prep) || unheardBreaks(prep, structure) === 0
  return [
    // Only listening (or saying so) checks a grid; a confirmation by hand in an earlier sitting stands in on reopening.
    { id: 'grid', done: gridValid && (gridChecked || confirmedByHand(prep)) },
    { id: 'prime', done: primeChosen },
    { id: 'breaks', done: structure.prime !== undefined && structure.valid && breaksHeard },
    { id: 'confirm', done: isPrepared },
  ]
}

/** The first step that is not done; null when the record is prepared. */
export function currentPrepareStep(steps: readonly PrepareStep[]): PrepareStepId | null {
  return steps.find((step) => !step.done)?.id ?? null
}

export interface PrepareStepCopy {
  /** One line of help for the step. */
  help: string
  /** Label of the step's single primary action; absent when there is nothing to press (analysing, say). */
  action?: string
  /** The keyboard shortcut of that action, for display. */
  shortcut?: string
}

/** What the strip says for the current step. `suggestedCount` is the number of labels still flagged as suggestions. */
export function prepareStepCopy(step: PrepareStepId | null, input: PrepareStepInput, suggestedCount: number, beatsPerBar: number): PrepareStepCopy {
  const { structure, prep } = input
  switch (step) {
    case null:
      return { help: 'Prepared. Editing the grid or the markers withdraws the confirmation.' }
    case 'grid':
      if (!isUsableGrid(prep.grid)) {
        return input.analysing
          ? { help: 'Analysing… the grid appears in a moment.' }
          : { help: 'No tempo was detected. Type the BPM, or tap along with T, then nudge the grid onto the kick.' }
      }
      return {
        help: 'Press Space and listen: the click should sit exactly on the kick. If it drifts, fix BPM or nudge; if it is right, move on.',
        action: 'Grid sounds right',
      }
    case 'prime':
      return {
        help:
          suggestedCount > 0
            ? 'Drops and Breaks are suggested on the waveform. Go to the drop you would play this record for and press P: that is the Prime Drop.'
            : 'Play to the drop you would play this record for. Press D on its first beat, then P: that is the Prime Drop.',
        action: 'This is my favourite part',
        shortcut: 'P',
      }
    case 'breaks': {
      const missing = (code: string): boolean => structure.issues.some((issue) => issue.code === code)
      if (missing('prime.noBreakBefore')) {
        return { help: 'Add a Break before the Prime Drop: press B where the build-up starts. This is where the record is mixed in.', action: 'Break here', shortcut: 'B' }
      }
      if (missing('prime.noBreakAfter')) {
        return { help: 'Add a Break after the Prime Drop: press B where it lets go. This is where the next record joins.', action: 'Break here', shortcut: 'B' }
      }
      const firstError = structure.issues.find((issue) => issue.severity === 'error')
      if (firstError) return { help: firstError.message }
      return {
        help: 'The Breaks around your Prime Drop are suggested — check them by ear: the one before is where this record comes in, the one after is where the next one takes over. A Break is any part with less going on than the Drop, not only a breakdown (in hip-hop, often a verse). Drag one if it is off.',
        action: 'Breaks sound right',
      }
    }
    case 'confirm': {
      const prime = structure.prime
      if (prime && prime.mixInBeats < MIN_RUNWAY_BARS * beatsPerBar) {
        return {
          help: `Only ${formatBars(prime.mixInBeats / beatsPerBar)} from the Break to the Prime Drop: the mix-in will be quick. Move the Break earlier for a longer blend, or leave it.`,
          action: 'Confirm — ready to play',
          shortcut: 'Ctrl+Enter',
        }
      }
      return {
        help:
          suggestedCount > 0
            ? 'The Break before your Prime Drop is where this record comes in; the Break after it is where the next one takes over. Drag them if they are off, then Confirm.'
            : 'Looks right? Confirm (Ctrl+Enter). The record is then ready to play; any later edit asks you to confirm again.',
        action: 'Confirm — ready to play',
        shortcut: 'Ctrl+Enter',
      }
    }
  }
}
