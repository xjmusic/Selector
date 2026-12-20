/**
 * What the window notices for usage reporting, as pure functions of the app's own state: which screen is up, and
 * what a change of the session means. No store is read here (src/renderer/src/usage/watch.ts does that), so every
 * rule is unit-tested.
 */
import type { TransitionId } from '@shared/types'
import type { UsageEvent, UsagePrivacy, UsageScreen } from '@shared/usage'
import type { SessionView } from '../session/controller'
import type { Screen } from '../state/nav'

/** The screen a person is looking at: the welcome pages cover whichever screen is under them. */
export const screenShown = (welcomeOpen: boolean, screen: Screen): UsageScreen => (welcomeOpen ? 'welcome' : screen)

export type SessionGlimpse = Pick<SessionView, 'status' | 'beat' | 'currentPlayId'> & { session: Pick<SessionView['session'], 'transitions'> }

/**
 * The transition into the record that is playing now, once it has run to its end: the same rule the tutorial's
 * "Watch the first mix" step is ticked by (`heardJoin` in src/renderer/src/onboarding/facts.ts). Null while no
 * such transition has been heard through.
 */
export function transitionHeard(view: SessionGlimpse): TransitionId | null {
  if (view.status !== 'playing') return null
  const into = view.session.transitions.find((transition) => transition.toPlayId === view.currentPlayId)
  return into !== undefined && view.beat >= into.endMasterBeat ? into.id : null
}

/**
 * What changed between two views of the session, as usage events, in the order they happened.
 *
 * `counted` holds the transitions of the set that is playing which have been reported already; it is cleared when
 * a set starts and added to here, so each transition of a set is reported once.
 *
 *   set-started        the session began to play
 *   transition-played  the transition into the record now playing reached its end
 *   set-ended          the session is no longer playing, however that came about (Stop, a failure, a new Start).
 *                      Pressing Stop is reported where it is pressed (`sessionActions.stop`), before this.
 */
export function sessionEvents(previous: Pick<SessionGlimpse, 'status'>, next: SessionGlimpse, counted: Set<TransitionId>): UsageEvent[] {
  const events: UsageEvent[] = []
  const was = previous.status === 'playing'
  const is = next.status === 'playing'
  if (!was && is) {
    counted.clear()
    events.push('set-started')
  }
  if (is) {
    const heard = transitionHeard(next)
    if (heard !== null && !counted.has(heard)) {
      counted.add(heard)
      events.push('transition-played')
    }
  }
  if (was && !is) events.push('set-ended')
  return events
}

/**
 * Whether an input is a key or a mouse button pressed by a person: what "used with a keyboard and mouse" means.
 * A touch or a pen is neither, and a press made by a script (the self-test's) is nobody's.
 */
export function isKeyOrMousePress(event: { type: string; isTrusted: boolean; pointerType?: string }): boolean {
  if (!event.isTrusted) return false
  if (event.type === 'keydown') return true
  return event.type === 'pointerdown' && event.pointerType === 'mouse'
}

/**
 * Whether the one question of usage reporting is owed right now: this build reports, the person has not answered
 * and has not closed the question in this run, the main window is what they are looking at (the library has
 * opened and the welcome pages are done), and no set is playing or being started.
 */
export function questionDue(facts: {
  privacy: Pick<UsagePrivacy, 'available' | 'needsConsent'> | null
  dismissed: boolean
  libraryReady: boolean
  /** Tutorial progress has been read: before that it is not known whether the welcome is about to open. */
  onboardingKnown: boolean
  welcomeOpen: boolean
  sessionStatus: string
}): boolean {
  if (!facts.privacy?.available || !facts.privacy.needsConsent || facts.dismissed) return false
  if (!facts.libraryReady || !facts.onboardingKnown || facts.welcomeOpen) return false
  // A set that is playing, or is being started: never then.
  return facts.sessionStatus !== 'playing' && facts.sessionStatus !== 'preparing'
}
