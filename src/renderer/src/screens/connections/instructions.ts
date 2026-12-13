import type { ConnectionProvider } from '@shared/types'

export interface ProviderGuide {
  /** One line under the card title: what connecting this account is for. */
  purpose: string
  /** Where the developer app is created. */
  consoleUrl?: string
  consoleLabel?: string
  /** `{redirect}` is replaced with the redirect URI reported by the main process. */
  steps: string[]
}

/**
 * Selector ships without OAuth clients of its own, so each user registers a
 * personal developer app; these are the exact steps on each service.
 */
export const PROVIDER_GUIDES: Record<ConnectionProvider, ProviderGuide> = {
  spotify: {
    purpose: 'Read your Spotify playlists so their tracks become wanted records.',
    consoleUrl: 'https://developer.spotify.com/dashboard',
    consoleLabel: 'Open the Spotify developer dashboard',
    steps: [
      'Sign in to the Spotify developer dashboard and choose "Create app".',
      'Give it any name and description (for example "Selector").',
      'Under "Redirect URIs" add exactly: {redirect}',
      'Under "Which API/SDKs are you planning to use?" tick "Web API", accept the terms and save.',
      'Open the app\'s Settings, copy the "Client ID" and paste it into the Client ID field above. No client secret is needed.',
      'New Spotify apps start in development mode: under "User Management" add the email address of the Spotify account you will sign in with.',
      'Press Connect and approve access in the window that opens.',
    ],
  },
  youtube: {
    purpose: 'Read your YouTube playlists so their videos become wanted records.',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
    consoleLabel: 'Open the Google Cloud console',
    steps: [
      'In the Google Cloud console create a project (or pick an existing one).',
      'In "APIs & Services → Library" find "YouTube Data API v3" and enable it.',
      'In "APIs & Services → OAuth consent screen" configure the app as External, then add your own Google account under "Test users".',
      'In "APIs & Services → Credentials" choose "Create credentials → OAuth client ID" with application type "Desktop app".',
      'Desktop clients accept loopback redirects automatically. If you created a "Web application" client instead, add this authorised redirect URI: {redirect}',
      'Copy the Client ID and the Client secret and paste both into the fields above.',
      'Press Connect and approve access in the window that opens. Google shows an "unverified app" notice for personal projects; continue via "Advanced".',
    ],
  },
  beatport: {
    purpose: 'Buy and download the records you want. You confirm every purchase yourself.',
    steps: [
      'Press Connect and sign in to your Beatport account in the window that opens. No developer app is needed.',
      'In the library, choose "Find on Beatport" on a wanted record: Selector opens Beatport on a search for it.',
      'Pick the right version and complete the purchase and download in that window.',
      'Selector captures the downloaded file, copies it into your library and attaches it to the record.',
    ],
  },
}

export function renderStep(step: string, redirectUri: string | undefined): string {
  return step.replace('{redirect}', redirectUri ?? '(shown above once available)')
}
