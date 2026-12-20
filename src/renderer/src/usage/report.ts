/**
 * How the window tells the main process that something happened, for opt-in usage reporting (src/shared/usage.ts;
 * PRIVACY.md says what that is in plain words).
 *
 * `reportUsage` takes one name from a closed list and nothing else: no number, no text. It never waits, never
 * throws and never shows an error: whether anything is counted is the main process's business (in a build that
 * reports nothing, and before the person has said yes, it is not), and no part of the app may behave differently
 * for it. This module imports no store, so anything may call it.
 */
import type { MilestoneId } from '@shared/types'
import type { UsageEvent } from '@shared/usage'

export function reportUsage(event: UsageEvent): void {
  try {
    // Under the unit tests there is no window and no bridge: nothing to tell.
    if (typeof window === 'undefined') return
    const usage = (window as { selector?: Partial<Window['selector']> }).selector?.usage
    void usage?.record(event).catch(() => undefined)
  } catch {
    // Reporting is never worth an error.
  }
}

/** The tutorial's five steps (src/renderer/src/onboarding/model.ts: STEP_MILESTONES), as usage events. */
const TUTORIAL_EVENTS: Partial<Record<MilestoneId, UsageEvent>> = {
  imported: 'tutorial-music-imported',
  prepared1: 'tutorial-record-prepared',
  prepared3: 'tutorial-three-prepared',
  started: 'tutorial-set-started',
  watched: 'tutorial-first-transition',
}

/** The event of a tutorial milestone, or undefined for one that is not a step (analysis, the bonus prompts, the demo's mix). */
export const tutorialEventOf = (id: MilestoneId): UsageEvent | undefined => TUTORIAL_EVENTS[id]

const toldThisRun = new Set<MilestoneId>()

/**
 * Called by the tutorial with the milestones its facts show right now (`milestonesReached`), every time it looks:
 * the very facts it ticks its steps by. Each step is told once a run; whether that was its first time on this
 * install is for the main process's ledger to know.
 */
export function reportTutorialMilestones(reached: readonly MilestoneId[]): void {
  for (const id of reached) {
    if (toldThisRun.has(id)) continue
    const event = TUTORIAL_EVENTS[id]
    if (!event) continue
    toldThisRun.add(id)
    reportUsage(event)
  }
}

/** For tests: as at the start of a run. */
export function resetTutorialReports(): void {
  toldThisRun.clear()
}
