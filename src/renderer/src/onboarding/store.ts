/**
 * The tutorial's state in the renderer: progress as the main process keeps
 * it, whether the welcome is open, and the guide view derived from everything
 * else. It watches the other stores (library, analysis, session, navigation,
 * Prepare) and writes milestones as the facts show them; nothing in those
 * stores knows the tutorial exists.
 *
 * Off under the automated smoke test (`enabled` false): no welcome, no bar, no
 * writes, so every other smoke check sees the app exactly as without it. The
 * 'onboarding' check switches it on for itself.
 */
import { create } from 'zustand'
import type { MilestoneId, OnboardingPatch, OnboardingState } from '@shared/types'
import { useAnalysisQueue } from '../audio/analysisService'
import { useDemoJob } from '../audio/demoJob'
import { usePrepare } from '../prepare/session'
import { onSessionSignal, type SessionSignal } from '../session/signals'
import { useSession } from '../session/store'
import { useImportJob } from '../state/importJob'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { toast } from '../state/toasts'
import { reportTutorialMilestones } from '../usage/report'
import { COPY } from './copy'
import { buildFacts, type TutorialFacts } from './facts'
import { guideView, milestonesReached, type GuideView } from './model'

export interface OnboardingStore {
  /** Null until read from the main process. */
  onboarding: OnboardingState | null
  /** False under the smoke test (see above). */
  enabled: boolean
  welcomeOpen: boolean
  /** Keys of guide views whose callout was collapsed with its ×, for this run of the app. */
  collapsed: Readonly<Record<string, true>>
  /** The completion moment has had its time in this run. */
  celebrationOver: boolean
  /** What the guide bar and the coach mark show; null for nothing. */
  view: GuideView | null
}

export const useOnboarding = create<OnboardingStore>(() => ({
  onboarding: null,
  enabled: false,
  welcomeOpen: false,
  collapsed: {},
  celebrationOver: false,
  view: null,
}))

const state = (): OnboardingStore => useOnboarding.getState()

/** Live controls and plan edits heard while a session was playing, until they are written down. */
const signals = new Set<SessionSignal>()
/** Milestones being written right now, so one is not sent twice while its write is in flight. */
const inFlight = new Set<MilestoneId>()
let writeTimer: ReturnType<typeof setTimeout> | null = null
let celebrationTimer: ReturnType<typeof setTimeout> | null = null
/** A view object identical in content to the last one is not published: subscribers would re-render for nothing. */
let lastViewJson = 'null'

/** The milestones being written count already: the bar moves on the moment the user does the thing. */
function factsNow(): TutorialFacts {
  const session = useSession.getState()
  const importJob = useImportJob.getState()
  return buildFacts({
    library: useLibrary.getState().library,
    screen: useNav.getState().screen,
    queue: useAnalysisQueue.getState(),
    session,
    prepare: usePrepare.getState(),
    importing: importJob.importId !== null && importJob.progress !== null,
    demoCreating: useDemoJob.getState().running,
  })
}

let recomputeQueued = false
/** Coalesces bursts of store changes (a beat, a library event and a nav change in one task) into one evaluation. */
function scheduleRecompute(): void {
  if (recomputeQueued) return
  recomputeQueued = true
  queueMicrotask(() => {
    recomputeQueued = false
    recompute()
  })
}

function recompute(): void {
  const { onboarding, enabled } = state()
  if (!onboarding || !useLibrary.getState().loaded) return publish(null)
  const facts = factsNow()
  const reached = milestonesReached(facts, signals)
  // Opt-in usage reporting counts the five steps by these same facts (each once a run; a no-op unless the person said yes).
  reportTutorialMilestones(reached)
  if (enabled) writeMilestones(reached.filter((id) => onboarding.completed[id] === undefined))
  const effective: OnboardingState = { ...onboarding, completed: { ...onboarding.completed } }
  for (const id of reached) effective.completed[id] ??= 'now'
  publish(enabled ? guideView(effective, facts, { celebrationOver: state().celebrationOver }) : null)
}

function publish(view: GuideView | null): void {
  const json = JSON.stringify(view)
  if (json !== lastViewJson) {
    lastViewJson = json
    useOnboarding.setState({ view })
  }
  // Both bonus prompts done: the completion moment has made its point; it leaves by itself a little later, but never
  // while a set is playing: the bar going would move every control under the DJ's hand by its height.
  const finished = view?.tone === 'done' && view.bonus?.touched === true && view.bonus.planEdited === true && useSession.getState().status !== 'playing'
  if (finished && celebrationTimer === null) celebrationTimer = setTimeout(() => void finishCelebration(), 8000)
  if (!finished && celebrationTimer !== null) {
    clearTimeout(celebrationTimer)
    celebrationTimer = null
  }
}

function writeMilestones(ids: MilestoneId[]): void {
  const fresh = ids.filter((id) => !inFlight.has(id))
  if (fresh.length === 0) return
  for (const id of fresh) inFlight.add(id)
  // A short wait gathers what lands together (imported and analysed, say) into one write.
  if (writeTimer !== null) return
  writeTimer = setTimeout(() => {
    writeTimer = null
    const batch = [...inFlight]
    void update({ complete: batch }).finally(() => {
      for (const id of batch) inFlight.delete(id)
      for (const id of batch) if (id === 'touched') signals.delete('live-touch')
      for (const id of batch) if (id === 'planEdited') signals.delete('plan-edit')
    })
  }, 250)
}

/** Sends a patch; the answer (and the event that follows it) replaces the local copy. Failures are logged, not shown: a tip is not worth an error. */
async function update(patch: OnboardingPatch): Promise<void> {
  try {
    const onboarding = await window.selector.onboarding.update(patch)
    setOnboarding(onboarding)
  } catch (error) {
    console.warn('[onboarding] could not save tutorial progress', error)
  }
}

function setOnboarding(onboarding: OnboardingState): void {
  // A reset can come from the menu, the guide bar or another window: whichever it was, the celebration that already
  // played belongs to the previous run, so the new run's completion gets its own.
  if (!onboarding.completedAt && state().celebrationOver) useOnboarding.setState({ onboarding, celebrationOver: false, collapsed: {} })
  else useOnboarding.setState({ onboarding })
  scheduleRecompute()
}

// --- what the screens call ----------------------------------------------------------

/** Help → Show Welcome, or the guide bar's menu. Does not change `welcomeSeen`. */
export function openWelcome(): void {
  if (state().enabled) useOnboarding.setState({ welcomeOpen: true })
}

/** "Get started", "Skip", or a file dropped while the welcome is open: on to the Library. */
export function finishWelcome(): void {
  useOnboarding.setState({ welcomeOpen: false })
  useNav.getState().go('library')
  if (state().onboarding?.welcomeSeen !== true) void update({ welcomeSeen: true })
}

export function collapseCallout(key: string): void {
  useOnboarding.setState((s) => ({ collapsed: { ...s.collapsed, [key]: true } }))
}

/** "Hide all tutorial tips", after its confirmation. */
export async function hideTips(): Promise<void> {
  await update({ tipsHidden: true })
  toast.info(COPY.hide.toast)
}

export async function restartTutorial(): Promise<void> {
  useOnboarding.setState({ celebrationOver: false, collapsed: {} })
  await update({ reset: true })
  toast.info(COPY.restarted)
}

/** "Done" on the completion moment, or its timer. */
export async function finishCelebration(): Promise<void> {
  if (celebrationTimer !== null) {
    clearTimeout(celebrationTimer)
    celebrationTimer = null
  }
  useOnboarding.setState({ celebrationOver: true })
  scheduleRecompute()
  if (!state().onboarding?.celebratedAt) await update({ celebrated: true })
}

/** For the 'onboarding' smoke check only: the tutorial as a first-time user meets it. */
export function enableOnboardingForSmoke(enabled: boolean): void {
  useOnboarding.setState({ enabled, ...(enabled ? {} : { welcomeOpen: false }) })
  scheduleRecompute()
}

// --- start-up ---------------------------------------------------------------------------

let booted = false

/** Loads progress and starts watching. Idempotent; called once from the renderer's main module. */
export function bootOnboarding(): void {
  if (booted) return
  booted = true
  // Subscribed before anything else so a menu command sent as the window finishes loading is not missed.
  window.selector.onEvent((event) => {
    if (event.type === 'onboarding-changed') setOnboarding(event.onboarding)
    else if (event.type === 'menu-command' && event.command === 'show-welcome') openWelcome()
    else if (event.type === 'menu-command' && event.command === 'tutorial-restarted') {
      useOnboarding.setState({ celebrationOver: false, collapsed: {} })
      toast.info(COPY.restarted)
    }
  })
  onSessionSignal((signal) => {
    // A knob turned on a stopped deck teaches nothing about playing live.
    if (useSession.getState().status !== 'playing') return
    signals.add(signal)
    scheduleRecompute()
  })
  for (const subscribe of [useLibrary.subscribe, useSession.subscribe, useAnalysisQueue.subscribe, useNav.subscribe, usePrepare.subscribe, useImportJob.subscribe, useDemoJob.subscribe]) {
    subscribe(scheduleRecompute)
  }
  void useLibrary
    .getState()
    .init()
    .then(async () => {
      const enabled = useLibrary.getState().appInfo?.smoke !== true
      const onboarding = await window.selector.onboarding.get()
      useOnboarding.setState({ enabled, onboarding, welcomeOpen: enabled && !onboarding.welcomeSeen })
      // The completion moment belongs to the run in which it happened; it is not replayed at the next start.
      if (enabled && onboarding.completedAt && !onboarding.celebratedAt) {
        useOnboarding.setState({ celebrationOver: true })
        void update({ celebrated: true })
      }
      scheduleRecompute()
    })
    .catch((error: unknown) => console.warn('[onboarding] could not load tutorial progress', error))
}
