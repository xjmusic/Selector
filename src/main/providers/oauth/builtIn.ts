import type { ProviderConfig, SyncProvider } from '@shared/types'

/**
 * XJ Music's own OAuth clients, so a DJ presses Connect and nothing else. Only YouTube has one: Spotify grants
 * public apps to large organisations only (see PROVIDER_GUIDES and README).
 *
 * The client id is public (it is in every sign-in URL). Google's Desktop client secret is not confidential
 * either, since every copy of the app carries it, but it is kept out of the repository anyway: it comes from
 * MAIN_VITE_YOUTUBE_CLIENT_SECRET at build time (`.env.local` on a developer's machine, the environment of the
 * store builds, which are made outside this repository). A build without it has no
 * built-in client, and its YouTube card says it cannot connect.
 */
export const XJ_YOUTUBE_CLIENT_ID = '662844550924-buf9oee7sou3t7nf8emfqaf8td6h7ukn.apps.googleusercontent.com'

export function builtInClient(provider: SyncProvider, youtubeSecret: string | undefined): ProviderConfig | undefined {
  if (provider !== 'youtube') return undefined
  const clientSecret = youtubeSecret?.trim()
  return clientSecret ? { clientId: XJ_YOUTUBE_CLIENT_ID, clientSecret } : undefined
}
