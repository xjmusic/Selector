/**
 * Opt-in usage reporting, as the window and the main process talk about it. PRIVACY.md at the root of the
 * repository says, in plain words, everything that is asked, sent and never sent.
 *
 * The reporting itself lives in the main process (src/main/usageReporting.ts): the window's
 * Content-Security-Policy allows no connection to anywhere outside the app, and that stays so. What the window
 * can do is ask for the privacy state, give the person's answer, and say that one of a FIXED LIST of things
 * happened. That list is the whole of what the window can have counted, and it is closed on purpose:
 *
 *  - an event is a name from `USAGE_EVENTS` and nothing else. It carries no argument: no number, no text, no id.
 *    So no track, artist, playlist, file or folder name can travel with it, by its type; and no amount either,
 *    so the window cannot make a count or a time say anything but "this happened once, now".
 *  - the main process turns each name into the constants generated from `.signal/` and refuses any other value.
 *    The lengths and the "first of a set" that some of them need are worked out there, from its own clock.
 *
 * No runtime dependencies: the renderer, the preload and the main process all import this.
 */

/** The screens the window can be on: the two welcome pages, then the rail's five (src/renderer/src/state/nav.ts). */
export const USAGE_SCREENS = ['welcome', 'library', 'prepare', 'perform', 'connections', 'settings'] as const
export type UsageScreen = (typeof USAGE_SCREENS)[number]

/**
 * Everything the window can report, each one meaning "this happened once, just now". What each is counted as is
 * `applyEvent` in src/main/usageReporting.ts; where each is noticed is src/renderer/src/usage/watch.ts and the few
 * places that call `reportUsage` themselves.
 */
export const USAGE_EVENTS = [
  // The screen the window moved to.
  'screen-welcome',
  'screen-library',
  'screen-prepare',
  'screen-perform',
  'screen-connections',
  'screen-settings',
  /** The first key pressed or mouse button clicked in this run. */
  'first-input',
  /**
   * A set began to play; Stop was pressed while one played; the set is over, however that came about (told after
   * every set, a stopped one too); one of its automatic transitions ran to its end.
   */
  'set-started',
  'set-stopped',
  'set-ended',
  'transition-played',
  /** The next record was drawn again; it was chosen by hand. Each accepted by the plan, during a set. */
  'reroll',
  'manual-pick',
  /** The built-in Demo Crate was added. */
  'demo-crate-added',
  /** A record was signed off in Prepare; suggestions were accepted for records without opening them. */
  'record-confirmed',
  'suggestions-accepted',
  /** The tutorial's five steps, as the tutorial itself sees them reached (src/renderer/src/onboarding/model.ts). */
  'tutorial-music-imported',
  'tutorial-record-prepared',
  'tutorial-three-prepared',
  'tutorial-set-started',
  'tutorial-first-transition',
  /** "Get the full version" was clicked (the demo edition only: the button is nowhere else). */
  'full-version-opened',
  /** The audio output chosen in Settings was disconnected. */
  'audio-output-lost',
] as const
export type UsageEvent = (typeof USAGE_EVENTS)[number]

export const isUsageEvent = (value: unknown): value is UsageEvent => typeof value === 'string' && (USAGE_EVENTS as readonly string[]).includes(value)

/** The event that says the window is on `screen`. */
export const screenEvent = (screen: UsageScreen): UsageEvent => `screen-${screen}`

/** The lines of the question and of Settings › Privacy, by their keys in `.signal/copy/en.yaml`. */
export const USAGE_COPY_KEYS = [
  'prompt_title',
  'prompt_body',
  'prompt_yes',
  'prompt_no',
  'prompt_what',
  'prompt_policy',
  'privacy_title',
  'privacy_share',
  'privacy_preview',
  'privacy_preview_next',
  'privacy_preview_sent',
  'privacy_preview_none',
  'privacy_reset',
  'privacy_reset_done',
  'privacy_policy',
] as const
export type UsageCopyKey = (typeof USAGE_COPY_KEYS)[number]

/**
 * Where reporting stands, as Signal's client names it:
 *   DISABLED          switched off on this computer (SIGNAL_DISABLE=1, --no-telemetry, a signal-disable file)
 *   AWAITING_CONSENT  not answered yet: counted in memory only, nothing written, nothing sent
 *   ACTIVE            the answer was yes: one summary is sent when the app quits
 *   PAUSED            the answer was no, or sharing was switched off
 *   KILLED            the service asked this build to stay silent
 */
export const USAGE_STATES = ['DISABLED', 'AWAITING_CONSENT', 'ACTIVE', 'PAUSED', 'KILLED'] as const
export type UsageState = (typeof USAGE_STATES)[number]

/** What would be sent if the app quit now: rows a person can read, and under them the exact bytes. */
export interface UsagePreview {
  rows: [name: string, value: string][]
  hex: string
  bytes: number
}

/** Everything the question and Settings › Privacy show. Read with `usage.getPrivacy`, pushed as `usage-changed`. */
export interface UsagePrivacy {
  /**
   * False when this build has no reporting in it at all: it runs from a checkout, or it was built without a stream
   * key. Nothing is counted, asked, written or sent, and Settings says so.
   */
  available: boolean
  state: UsageState
  /** The person has not answered yet: the question is due. */
  needsConsent: boolean
  /** Summaries are being sent: the switch in Settings › Privacy is on. */
  sharing: boolean
  copy: Record<UsageCopyKey, string>
  /** The privacy policy: https, opened in the browser. Null if the catalog names none. */
  policyUrl: string | null
  /** Null when nothing is being counted. */
  preview: UsagePreview | null
  /** The last few summaries sent, newest first, as hex. */
  lastSent: string[]
}
