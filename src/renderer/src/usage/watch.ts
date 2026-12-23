/**
 * What the window notices for opt-in usage reporting, read from the app's own stores: nothing in them knows that
 * reporting exists. Each thing noticed is told to the main process as one name from a closed list
 * (src/shared/usage.ts); whether it is counted, and as what, is decided there (src/main/usageReporting.ts).
 *
 * Noticed here:
 *   the screen that is up     navigation and the welcome pages
 *   a set                     started, each of its transitions heard through, over
 *   the first key or click    of this run
 *
 * Told where they happen, because no store shows them: a reroll and a pick by hand, and Stop
 * (session/store.ts); a record confirmed (prepare/session.ts); suggestions accepted (prepare/quickAccept.ts); the
 * Demo Crate added (audio/demoJob.ts); the chosen audio output lost (audio/outputDevices.ts); "Get the full
 * version" (components/FullVersionLink.tsx); and the tutorial's steps, by the tutorial as it looks at its own
 * facts (onboarding/store.ts). What the main process sees for itself (imports, failed analyses, the demo's full
 * library, the window coming up) never passes through the window at all.
 */
import type { TransitionId } from '@shared/types'
import { screenEvent, type UsageScreen } from '@shared/usage'
import { useOnboarding } from '../onboarding/store'
import { useSession } from '../session/store'
import { useNav } from '../state/nav'
import { isKeyOrMousePress, screenShown, sessionEvents } from './facts'
import { reportUsage } from './report'
import { bootUsageStore } from './store'

let lastScreen: UsageScreen | null = null

function noticeScreen(): void {
  const onboarding = useOnboarding.getState()
  // Until tutorial progress has been read it is not known whether the welcome is about to cover the screen.
  if (onboarding.onboarding === null) return
  const screen = screenShown(onboarding.welcomeOpen, useNav.getState().screen)
  if (screen === lastScreen) return
  lastScreen = screen
  reportUsage(screenEvent(screen))
}

/** Transitions of the set that is playing which have been told already. */
const counted = new Set<TransitionId>()

function watchFirstInput(): void {
  const types = ['keydown', 'pointerdown'] as const
  const onInput = (event: KeyboardEvent | PointerEvent): void => {
    if (!isKeyOrMousePress({ type: event.type, isTrusted: event.isTrusted, pointerType: 'pointerType' in event ? event.pointerType : undefined })) return
    for (const type of types) window.removeEventListener(type, onInput, true)
    reportUsage('first-input')
  }
  // Capturing and passive: seen whatever the app does with the press, and never in its way.
  for (const type of types) window.addEventListener(type, onInput, { capture: true, passive: true })
}

let booted = false

/** Starts watching. Idempotent; called once from the renderer's main module, before the first render. */
export function bootUsage(): void {
  if (booted) return
  booted = true
  bootUsageStore()
  useNav.subscribe(noticeScreen)
  useOnboarding.subscribe(noticeScreen)
  noticeScreen()
  useSession.subscribe((next, previous) => {
    // Once a beat while a set plays: nothing is told unless something happened.
    for (const event of sessionEvents(previous, next, counted)) reportUsage(event)
  })
  watchFirstInput()
}
