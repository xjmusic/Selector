/**
 * Which edition of the app this is, and what an edition means. The one source of
 * truth: the main process, the preload, the renderer, the build configuration and
 * the tests all read it from here. No runtime dependencies, so anything may import it.
 *
 * There are two editions of one code base. The full edition is the app. The demo
 * edition is the same app with one difference: its library holds at most
 * DEMO_TRACK_LIMIT tracks. There is no licence key, no account and no check
 * against a server in either: the store a build is sold in is the gate.
 *
 * NAMING. "Demo" already means something else in this code: the six synthesized
 * records of the "Demo Crate" playlist, marked by DEMO_ARTIST in ./types. That is
 * content, and both editions have it. Everything here is about the EDITION of the
 * app and says "edition"; the two meet only in `isLibraryTrack` (./types), where
 * the Demo Crate's records are left out of the demo edition's count.
 *
 * The edition is fixed when the app is built (electron.vite.config.ts bakes the
 * SELECTOR_EDITION and SELECTOR_STORE environment variables in with `define`).
 * Nothing at run time can change it.
 */

export const EDITIONS = ['full', 'demo'] as const
export type Edition = (typeof EDITIONS)[number]

/** Where a build is sold. A build with no store is a direct one (built from source, or handed over as a file). */
export const STORES = ['steam', 'microsoft-store', 'mac-app-store'] as const
export type Store = (typeof STORES)[number]

/** The demo edition's library holds this many tracks (see `isLibraryTrack` in ./types for what a track is). */
export const DEMO_TRACK_LIMIT = 10

/**
 * The name the per-user data folder and the default library folder carry, in both
 * editions. On purpose: a library made in the demo is there when the full edition
 * is installed. Never use it for something a person reads; that is `productNameOf`.
 */
export const DATA_NAME = 'XJ Selector'

const PRODUCT_NAMES: Record<Edition, string> = { full: 'XJ Selector', demo: 'XJ Selector Demo' }

/** The name people see: window title, About, menus, dialogs. The same as `productName` in the edition's electron-builder config. */
export const productNameOf = (edition: Edition): string => PRODUCT_NAMES[edition]

const APP_IDS: Record<Edition, string> = { full: 'com.xjmusic.selector', demo: 'com.xjmusic.selector.demo' }

/** The edition's `appId` in its electron-builder config; on Windows also its AppUserModelID (src/main/appIconFile.ts). */
export const appIdOf = (edition: Edition): string => APP_IDS[edition]

/** How many tracks the edition's library holds; null when there is no limit. */
export const trackLimitOf = (edition: Edition): number | null => (edition === 'demo' ? DEMO_TRACK_LIMIT : null)

/** Where the full version is when a store has no page for it yet, and for a direct build. */
export const FULL_VERSION_FALLBACK_URL = 'https://xjmusic.com/selector/'

/**
 * >>> TO FILL IN when each store has issued an id for the FULL edition. <<<
 * An empty id means "no store page yet": the link then goes to FULL_VERSION_FALLBACK_URL.
 *
 *   steam            the Steam app id, digits only                  (store.steampowered.com/app/<id>/)
 *   microsoft-store  the Store product id, 12 letters and digits    (apps.microsoft.com/detail/<id>)
 *   mac-app-store    the Apple id of the app, digits only           (apps.apple.com/app/id<id>)
 */
export const FULL_VERSION_STORE_IDS: Record<Store, string> = {
  steam: '',
  'microsoft-store': '',
  'mac-app-store': '',
}

const STORE_URLS: Record<Store, (id: string) => string> = {
  steam: (id) => `https://store.steampowered.com/app/${id}/`,
  'microsoft-store': (id) => `https://apps.microsoft.com/detail/${id}`,
  'mac-app-store': (id) => `https://apps.apple.com/app/id${id}`,
}

/** What a store id may consist of. Anything else is treated as no id, so a typo can never build a link to somewhere else. */
const STORE_ID = /^[A-Za-z0-9]{1,32}$/

/**
 * Where "Get the full version" leads: the full edition's page in the store this
 * build came from, or xjmusic.com/selector when the build has no store or the
 * store's id is not known yet. Always an https URL.
 */
export function fullVersionUrl(store: Store | null, ids: Readonly<Record<Store, string>> = FULL_VERSION_STORE_IDS): string {
  if (store === null) return FULL_VERSION_FALLBACK_URL
  const id = ids[store]
  return typeof id === 'string' && STORE_ID.test(id) ? STORE_URLS[store](id) : FULL_VERSION_FALLBACK_URL
}

/** SELECTOR_EDITION as given to the build: absent or empty is the full edition, anything unknown is an error. */
export function parseEdition(value: string | undefined | null): Edition {
  const text = (value ?? '').trim()
  if (text === '') return 'full'
  if ((EDITIONS as readonly string[]).includes(text)) return text as Edition
  throw new Error(`SELECTOR_EDITION is "${text}", and must be one of: ${EDITIONS.join(', ')} (or unset, which is full).`)
}

/** SELECTOR_STORE as given to the build: absent or empty is a direct build, anything unknown is an error. */
export function parseStore(value: string | undefined | null): Store | null {
  const text = (value ?? '').trim()
  if (text === '') return null
  if ((STORES as readonly string[]).includes(text)) return text as Store
  throw new Error(`SELECTOR_STORE is "${text}", and must be one of: ${STORES.join(', ')} (or unset, which is a direct build).`)
}

/**
 * What a person is told when the demo edition's library is full: the one sentence
 * every path uses (a thrown error, an import's skipped line, the Library's count).
 */
export const trackLimitMessage = (limit: number = DEMO_TRACK_LIMIT): string => `The demo holds ${limit} tracks, and this library is full. The full version has no limit.`

// Replaced with string literals by the build (electron.vite.config.ts `define`). Under the unit tests nothing
// replaces them, the identifiers do not exist, and `typeof` is the one way to ask without throwing.
declare const __SELECTOR_EDITION__: string | undefined
declare const __SELECTOR_STORE__: string | undefined

/** The edition this code was built as. The full edition under the unit tests, which inject an edition where they need one. */
export const BUILD_EDITION: Edition = parseEdition(typeof __SELECTOR_EDITION__ === 'string' ? __SELECTOR_EDITION__ : undefined)

/** The store this code was built for; null for a direct build. */
export const BUILD_STORE: Store | null = parseStore(typeof __SELECTOR_STORE__ === 'string' ? __SELECTOR_STORE__ : undefined)
