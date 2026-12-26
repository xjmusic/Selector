import type { LeavingWithProvider } from '@shared/disconnect'
import type { ConnectionProvider, ConnectionState, ConnectionsState, SyncProvider } from '@shared/types'

export interface ProviderGuide {
  /** One line under the card title: what connecting this account is for. */
  purpose: string
  /** Where the developer app is created. */
  consoleUrl?: string
  consoleLabel?: string
  /** `{redirect}` is replaced with the redirect URI reported by the main process. */
  steps: string[]
  /** What happens to the person's sign-in, in plain words, shown on the card before they connect. */
  trust?: string[]
}

/**
 * YouTube and Beatport are for everyone. Spotify only grants a public app to large organisations, and asking
 * each DJ to create a developer app of their own is not a consumer experience, so its card is hidden, except
 * for someone who already set one up: their sync keeps working and they can still disconnect.
 */
export function visibleProviders(connections: ConnectionsState): ConnectionProvider[] {
  const { spotify } = connections
  return [...(spotify.configured || spotify.connected ? (['spotify'] as const) : []), 'youtube', 'beatport']
}

/**
 * YouTube in a build made without XJ Music's client (a build from source, usually) and with none of the user's
 * own: there is nothing to sign in with, so the card says so instead of asking for a developer app.
 */
export const isUnavailable = (state: ConnectionState): boolean => state.provider === 'youtube' && !state.configured && !state.builtIn

/**
 * The setup steps for a developer app of the user's own, on each service. Only people who already set one up
 * see them (see `visibleProviders` and `isUnavailable`).
 */
export const PROVIDER_GUIDES: Record<ConnectionProvider, ProviderGuide> = {
  spotify: {
    purpose: 'Read your Spotify playlists so their tracks become records to find audio for.',
    consoleUrl: 'https://developer.spotify.com/dashboard',
    consoleLabel: 'Open the Spotify developer dashboard',
    steps: [
      // Spotify refuses Web API calls from an app whose owner has no Premium subscription, and the
      // refusal does not say so; it has to be the first thing the human reads.
      'The Spotify account that owns the developer app needs an active Spotify Premium subscription: without it Spotify refuses the app\'s Web API requests.',
      'Sign in to the Spotify developer dashboard with that account and choose "Create app".',
      'Give it any name and description (for example "XJ Selector").',
      'Under "Redirect URIs" add exactly: {redirect}',
      'Under "Which API/SDKs are you planning to use?" tick "Web API", accept the terms and save.',
      'Open the app\'s Settings, copy the "Client ID" and paste it into the Client ID field above. No client secret is needed.',
      'The app\'s owner is always allowed to sign in. Only if you will sign in to XJ Selector with a different Spotify account than the one that owns the app, add that account under "User Management" (up to five other accounts on the Personal tier, formerly called development mode).',
      'Press Connect and approve access in the window that opens.',
    ],
  },
  youtube: {
    purpose: 'Read your YouTube Music playlists and liked songs so their tracks become records to find audio for.',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
    consoleLabel: 'Open the Google Cloud console',
    steps: [
      'In the Google Cloud console create a project (or pick an existing one).',
      'In "APIs & Services → Library" find "YouTube Data API v3" and enable it.',
      'In "APIs & Services → OAuth consent screen" (Google Auth Platform) configure the app as External.',
      // Google expires the refresh token of an External project in Testing status after 7 days
      // for any scope beyond name/email/profile, and this app asks for youtube.readonly.
      'Open the consent screen\'s "Audience" page and choose "Publish app" so the publishing status reads "In production". No Google verification is needed for personal use. If you leave the project in "Testing" instead, you must add your own Google account under "Test users" and Google will end the sign-in every 7 days, so you would have to press Connect again each week.',
      'In "APIs & Services → Credentials" choose "Create credentials → OAuth client ID" with application type "Desktop app".',
      'Desktop clients accept loopback redirects automatically. If you created a "Web application" client instead, add this authorised redirect URI: {redirect}',
      'Copy the Client ID and the Client secret and paste both into the fields above.',
      'Press Connect and approve access in the window that opens. Google shows an "unverified app" notice for personal projects, published or not; continue via "Advanced".',
    ],
  },
  beatport: {
    purpose: 'Buy and download the records you want. You confirm every purchase yourself.',
    trust: [
      'You sign in on Beatport\'s own website, in a window of its own. Its title bar shows the address you are on.',
      'XJ Selector never sees or stores your password. It only checks that you are signed in and reads your account name.',
      'Your purchases happen on Beatport. XJ Selector does not click, type or buy anything for you.',
      'Disconnect erases the sign-in and everything that window stored.',
    ],
    steps: [
      // The window opens on the store's front page on purpose (main: BEATPORT_SIGN_IN_START): Beatport has no
      // stable address for its sign-in form, so the human has to be told where the button is.
      'Press Connect: the Beatport store opens in its own window. Click "Login" at the top right of that window and sign in to your Beatport account. No developer app is needed.',
      'In the library, choose "Find on Beatport" on a record without audio: XJ Selector opens Beatport on a search for it.',
      'Pick the right version and complete the purchase and download in that window.',
      'XJ Selector captures the downloaded file, copies it into your library and attaches it to the record.',
    ],
  },
}

/** Cards for a service that signs in with XJ Music's own client (ConnectionState.builtIn): nothing to set up. */
const BUILT_IN_GUIDES: Partial<Record<SyncProvider, ProviderGuide>> = {
  youtube: {
    purpose: 'Sync your YouTube Music playlists and liked songs: their tracks become records to find, buy or attach audio for.',
    trust: [
      'You sign in on Google\'s own page, in your web browser. XJ Selector never sees your password.',
      'Read-only: XJ Selector reads your music playlists and liked songs, and never changes anything on your YouTube account.',
      'What it reads stays on this computer. XJ Selector has no servers of its own.',
      'Disconnect removes XJ Selector\'s access, the synced playlists, and the records you have not added audio to.',
    ],
    steps: [
      'Press Connect: your web browser opens Google\'s sign-in page.',
      'Choose your Google account and allow XJ Selector to "View your YouTube account".',
      'Come back to XJ Selector and tick the playlists to sync below.',
    ],
  },
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** What the question before Disconnect says will go, and what will stay (absent when nothing does). */
export function disconnectSummary(name: string, { playlists, removed, kept }: LeavingWithProvider): { goes: string; stays?: string } {
  const going = [
    ...(playlists.length > 0 ? [count(playlists.length, `${name} playlist`)] : []),
    ...(removed.length > 0 ? [`${count(removed.length, 'record')} without audio`] : []),
  ]
  return {
    goes: going.length > 0 ? `This removes ${going.join(' and ')} from your library.` : `This removes the link to ${name} from your records.`,
    ...(kept.length > 0
      ? {
          stays:
            `${count(kept.length, 'record')} from ${name} will stay in your library, with your audio and preparation.` +
            (playlists.length > 0 ? ' To keep them together, add them to a playlist of your own first.' : ''),
        }
      : {}),
  }
}

/** The guide for a card: the setup steps for a client of the user's own, or the short version for XJ Music's. */
export function guideFor(state: ConnectionState): ProviderGuide {
  const { provider } = state
  if ((state.builtIn || isUnavailable(state)) && provider !== 'beatport') return BUILT_IN_GUIDES[provider] ?? PROVIDER_GUIDES[provider]
  return PROVIDER_GUIDES[provider]
}

export function renderStep(step: string, redirectUri: string | undefined): string {
  return step.replace('{redirect}', redirectUri ?? '(shown above once available)')
}

/**
 * Extra advice under a connection error, for failures whose usual cause is a setting on the
 * provider's side that the error text from the main process cannot know about.
 */
export function errorHint(provider: ConnectionProvider, error: string | undefined, builtIn = false): string | undefined {
  // The hints below are about settings in the user's own developer app; XJ Music's client has none for them to change.
  if (!error || builtIn) return undefined
  // A Google project left in "Testing" loses its grant every 7 days; the main process can only
  // report that the sign-in expired, which reads like a one-off unless the cause is named.
  if (provider === 'youtube' && /expired|revoked/i.test(error)) {
    return 'If this happens about once a week, your Google Cloud project is still in "Testing": open the OAuth consent screen\'s "Audience" page and choose "Publish app", then connect again.'
  }
  return undefined
}
