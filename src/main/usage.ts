/**
 * What a build knows about itself that usage reporting needs, in one place: the public key of the app's usage
 * stream, the edition, and the channel the build was distributed through.
 *
 * This module only holds those three values: it sends nothing and imports nothing that could. The reporting is
 * src/main/usageReporting.ts, which is opt-in (nothing is written or sent before the person says yes) and is given
 * these values by src/main/index.ts. It lives in the main process: the renderer's Content-Security-Policy
 * (src/renderer/index.html) allows no connection to anywhere outside the app, on purpose, and that stays so.
 * PRIVACY.md at the root of the repository says in plain words what is asked, sent and never sent.
 *
 * WHILE THE KEY BELOW IS EMPTY, NO BUILD REPORTS ANYTHING: a build without a key has no reporting client at all,
 * asks nothing, and says so in Settings › Privacy.
 */
import { BUILD_EDITION, BUILD_STORE, type Edition, type Store } from '@shared/edition'

/**
 * The public key of the Signal stream `xj-selector`: one stream for the app, with the demo edition as channels of
 * it (below). The key is issued when the stream is made in the Signal console and is pasted here; it is a public
 * key, safe in open source. EMPTY TODAY, and while it is empty reporting is off: there is nowhere to report to.
 */
// KEEP THE LINE BELOW IN THIS EXACT SHAPE: one line, starting at the first column, the key between single quotes.
// A release lane outside this repository reads it from the code at the release tag, with
//   sed -nE "s/^export const SIGNAL_STREAM_KEY = '([^']*)'.*/\1/p" src/main/usage.ts
// and reads the catalog's digest the same way, from the `export const DIGEST = "…";` line of
// src/main/signal/catalog.mjs. It does not distribute a release that carries a key until Signal has been given
// that digest. src/main/usage.test.ts holds both lines to the two patterns.
export const SIGNAL_STREAM_KEY = ''

// SELECTOR_SIGNAL_KEY at build time (electron.vite.config.ts `define`) takes the place of the constant above when it
// is set, for a build that should report to another stream (a test stream, say). The studio's store builds do not
// set it. Under the unit tests nothing replaces the identifier, and `typeof` is the one way to ask without throwing.
// This is the only place either key is read.
declare const __SELECTOR_SIGNAL_KEY__: string | undefined

/**
 * Where a build reached the person using it: its store, or `direct` for a build made for no store; the demo
 * edition is the same with `_demo` after it. Signal counts the demo as channels of the one app, not as an app of
 * its own. Exactly these eight, and on purpose neither `download` nor `source`: those are channels of another
 * stream of the same brand, and a listing is matched to its stream by the channel's name.
 *
 * There is no channel for running from source. An unpackaged run (`!app.isPackaged`) reports nothing at all,
 * whatever key it carries (`wantsClient` in src/main/usageReporting.ts).
 */
export type UsageChannel = 'direct' | 'steam' | 'msstore' | 'macappstore' | 'direct_demo' | 'steam_demo' | 'msstore_demo' | 'macappstore_demo'

const STORE_CHANNELS: Record<Store, 'steam' | 'msstore' | 'macappstore'> = {
  steam: 'steam',
  'microsoft-store': 'msstore',
  'mac-app-store': 'macappstore',
}

export function usageChannelOf(store: Store | null, edition: Edition): UsageChannel {
  const base = store === null ? 'direct' : STORE_CHANNELS[store]
  return edition === 'demo' ? `${base}_demo` : base
}

export interface UsageIdentity {
  /** The stream's public key; '' in a build that has none, which can therefore report nothing. */
  signalKey: string
  edition: Edition
  channel: UsageChannel
}

/** `override` is SELECTOR_SIGNAL_KEY as given to the build: it wins when it says anything, else the key in the code. */
export function usageIdentityOf(override: string | undefined, edition: Edition, store: Store | null, streamKey: string = SIGNAL_STREAM_KEY): UsageIdentity {
  return { signalKey: (override ?? '').trim() || streamKey.trim(), edition, channel: usageChannelOf(store, edition) }
}

/** This build's. */
export const USAGE: UsageIdentity = usageIdentityOf(typeof __SELECTOR_SIGNAL_KEY__ === 'string' ? __SELECTOR_SIGNAL_KEY__ : undefined, BUILD_EDITION, BUILD_STORE)
