/**
 * Opt-in usage reporting as the window knows it: the privacy state the main process keeps (src/shared/usage.ts),
 * and whether the one question is on screen. The reporting itself is in the main process; this store only reads
 * its state and passes on what the person decides.
 *
 * THE QUESTION is asked once the main window is what the person is looking at: the library has opened, the welcome
 * pages are done, no other dialog is up, and nothing is playing or about to. It is never put up during a set (the
 * tutorial's rule: nothing moves under a DJ's hands), and if a set starts while it is up it steps aside. Closed
 * without an answer it is not an answer: nothing is kept, it stays away for this run, and the next launch asks
 * again. In a build that reports nothing (`privacy.available` false) it never shows at all.
 */
import { create } from 'zustand'
import type { UsagePrivacy } from '@shared/usage'
import { modalIsOpen } from '../components/keyTarget'
import { useOnboarding } from '../onboarding/store'
import { useSession } from '../session/store'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { getWindowShown, subscribeWindowShown } from '../state/windowShown'
import { questionDue } from './facts'

export interface UsageStore {
  /** Null until read from the main process. */
  privacy: UsagePrivacy | null
  /** The question was closed without an answer in this run: it is asked again at the next launch, not before. */
  dismissed: boolean
  questionOpen: boolean
}

export const useUsage = create<UsageStore>(() => ({ privacy: null, dismissed: false, questionOpen: false }))

const state = (): UsageStore => useUsage.getState()

/** How long everything must have been in place before the question comes up, so it never lands on the first paint. */
export const QUESTION_DELAY_MS = 1200

function dueNow(): boolean {
  const library = useLibrary.getState()
  const onboarding = useOnboarding.getState()
  return questionDue({
    privacy: state().privacy,
    dismissed: state().dismissed,
    libraryReady: library.loaded && !library.loadError,
    onboardingKnown: onboarding.onboarding !== null,
    welcomeOpen: onboarding.welcomeOpen,
    sessionStatus: useSession.getState().status,
  })
}

let timer: ReturnType<typeof setTimeout> | null = null

function evaluate(): void {
  const due = dueNow()
  if (!due) {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    // Answered, or a set is starting: it steps aside.
    if (state().questionOpen) useUsage.setState({ questionOpen: false })
    return
  }
  if (state().questionOpen || timer !== null) return
  timer = setTimeout(() => {
    timer = null
    if (!dueNow() || state().questionOpen) return
    // Not over another dialog, and not in a window nobody can see. Looked at again a little later.
    if (modalIsOpen() || !getWindowShown()) return evaluate()
    useUsage.setState({ questionOpen: true })
  }, QUESTION_DELAY_MS)
}

/** Set by the self-test while it shows the window a state of its own: what the main process says is then left aside. */
let pinned = false

function setPrivacy(privacy: UsagePrivacy): void {
  if (pinned) return
  useUsage.setState({ privacy })
  evaluate()
}

/** Reads the state again: what would be sent next changes with every count, and the main process does not push those. */
export async function refreshPrivacy(): Promise<void> {
  try {
    setPrivacy(await window.selector.usage.getPrivacy())
  } catch (error) {
    console.warn('[usage] could not read the privacy state', error)
  }
}

/** The person's answer to the question, or the switch in Settings › Privacy. Throws what the main process refused. */
export async function setSharing(share: boolean): Promise<void> {
  setPrivacy(await window.selector.usage.setConsent(share))
}

/** "Reset local stats". */
export async function resetLocalStats(): Promise<void> {
  setPrivacy(await window.selector.usage.resetLocal())
}

/** Closed without an answer (Escape), or left for Settings › Privacy: no answer is kept; the next launch asks again. */
export function dismissQuestion(): void {
  useUsage.setState({ dismissed: true, questionOpen: false })
  evaluate()
}

/** "What exactly is sent?": the question steps aside and Settings › Privacy shows it, with the switch beside it. */
export function showWhatIsSent(): void {
  dismissQuestion()
  useNav.getState().go('settings')
  // After Settings has rendered: its Privacy section is brought into view.
  setTimeout(() => document.querySelector('[data-testid="settings-privacy"]')?.scrollIntoView({ block: 'start' }), 0)
}

let booted = false

/** Reads the state and starts watching for the moment to ask. Idempotent; called once from the renderer's main module. */
export function bootUsageStore(): void {
  if (booted) return
  booted = true
  window.selector.onEvent((event) => {
    if (event.type === 'usage-changed') setPrivacy(event.privacy)
  })
  for (const subscribe of [useLibrary.subscribe, useOnboarding.subscribe, useSession.subscribe]) subscribe(evaluate)
  subscribeWindowShown(evaluate)
  void refreshPrivacy()
}

/**
 * For the self-test only (the 'usage' check): the window is shown `privacy` in place of what the main process says,
 * as a build that reports would be, until `null` lets the main process's state back in. The self-test runs in a
 * build with no reporting client, so this is the one way it can see the question and the full Privacy section;
 * nothing it does there can be counted or sent.
 */
export function pinUsageForSmoke(privacy: UsagePrivacy | null): void {
  pinned = privacy !== null
  if (privacy) useUsage.setState({ privacy, dismissed: false })
  evaluate()
}
