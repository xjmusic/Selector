import { describe, expect, it } from 'vitest'
import {
  BUILD_EDITION,
  BUILD_STORE,
  DATA_NAME,
  DEMO_TRACK_LIMIT,
  EDITIONS,
  FULL_VERSION_FALLBACK_URL,
  FULL_VERSION_STORE_IDS,
  STORES,
  appIdOf,
  fullVersionUrl,
  parseEdition,
  parseStore,
  productNameOf,
  trackLimitMessage,
  trackLimitOf,
  type Store,
} from './edition'
import { DEMO_ARTIST, isDemoCrateRecord, isLibraryTrack, type RecordAudio } from './types'

const audio: RecordAudio = { fileName: 'a.wav', format: 'wav', sizeBytes: 1, importedAt: '2026-01-01T00:00:00.000Z', origin: 'manual' }

describe('the editions', () => {
  it('are the full edition and the demo', () => {
    expect(EDITIONS).toEqual(['full', 'demo'])
  })

  it('limit only the demo, to a 10-track library', () => {
    expect(DEMO_TRACK_LIMIT).toBe(10)
    expect(trackLimitOf('demo')).toBe(10)
    expect(trackLimitOf('full')).toBeNull()
  })

  it('have a product name and an app id each, and one name for their shared data', () => {
    expect(productNameOf('full')).toBe('XJ Selector')
    expect(productNameOf('demo')).toBe('XJ Selector Demo')
    expect(appIdOf('full')).toBe('com.xjmusic.selector')
    expect(appIdOf('demo')).toBe('com.xjmusic.selector.demo')
    // The data folder and the default library do not move when the demo is replaced by the full edition.
    expect(DATA_NAME).toBe(productNameOf('full'))
  })

  it('say the limit in one plain sentence', () => {
    expect(trackLimitMessage()).toBe('The demo holds 10 tracks, and this library is full. The full version has no limit.')
    expect(trackLimitMessage()).not.toMatch(/—|usually/)
  })
})

describe('parseEdition and parseStore (the build environment)', () => {
  it('default to the full edition and a direct build', () => {
    expect(parseEdition(undefined)).toBe('full')
    expect(parseEdition('')).toBe('full')
    expect(parseEdition('  ')).toBe('full')
    expect(parseStore(undefined)).toBeNull()
    expect(parseStore('')).toBeNull()
  })

  it('take the known values', () => {
    expect(parseEdition('full')).toBe('full')
    expect(parseEdition('demo')).toBe('demo')
    for (const store of STORES) expect(parseStore(store)).toBe(store)
  })

  it('refuse anything else by name, so a typo cannot build the wrong edition', () => {
    expect(() => parseEdition('Demo')).toThrow(/SELECTOR_EDITION is "Demo", and must be one of: full, demo/)
    expect(() => parseEdition('trial')).toThrow(/SELECTOR_EDITION/)
    expect(() => parseStore('msstore')).toThrow(/SELECTOR_STORE is "msstore", and must be one of: steam, microsoft-store, mac-app-store/)
  })
})

describe('fullVersionUrl', () => {
  const ids: Record<Store, string> = { steam: '1234560', 'microsoft-store': '9NBLGGH4NNS1', 'mac-app-store': '987654321' }

  it('is the fallback while no store has issued an id', () => {
    // The ids are filled in when the stores issue them; until then every link goes to the product's own page.
    for (const store of STORES) {
      expect(FULL_VERSION_STORE_IDS[store]).toBe('')
      expect(fullVersionUrl(store)).toBe(FULL_VERSION_FALLBACK_URL)
    }
    expect(FULL_VERSION_FALLBACK_URL).toBe('https://xjmusic.com/selector/')
  })

  it('is the fallback for a direct build', () => {
    expect(fullVersionUrl(null)).toBe(FULL_VERSION_FALLBACK_URL)
    expect(fullVersionUrl(null, ids)).toBe(FULL_VERSION_FALLBACK_URL)
  })

  it("is the full edition's page in the build's own store once the id is known", () => {
    expect(fullVersionUrl('steam', ids)).toBe('https://store.steampowered.com/app/1234560/')
    expect(fullVersionUrl('microsoft-store', ids)).toBe('https://apps.microsoft.com/detail/9NBLGGH4NNS1')
    expect(fullVersionUrl('mac-app-store', ids)).toBe('https://apps.apple.com/app/id987654321')
  })

  it('falls back store by store, whichever id is missing', () => {
    expect(fullVersionUrl('steam', { ...ids, steam: '' })).toBe(FULL_VERSION_FALLBACK_URL)
    expect(fullVersionUrl('mac-app-store', { ...ids, steam: '' })).toBe('https://apps.apple.com/app/id987654321')
  })

  it('never builds a link from an id that is not an id', () => {
    for (const bad of ['../evil', 'a b', 'x/y', 'https://example.com', '1?x=2', 'é']) {
      expect(fullVersionUrl('steam', { ...ids, steam: bad })).toBe(FULL_VERSION_FALLBACK_URL)
    }
  })

  it('is always an https URL', () => {
    for (const store of [...STORES, null]) {
      expect(new URL(fullVersionUrl(store)).protocol).toBe('https:')
      expect(new URL(fullVersionUrl(store, ids)).protocol).toBe('https:')
    }
  })
})

describe('this build (the unit tests: nothing baked in)', () => {
  it('is a direct build of the full edition', () => {
    expect(BUILD_EDITION).toBe('full')
    expect(BUILD_STORE).toBeNull()
  })
})

describe('a track, as the demo edition counts them', () => {
  it("is a record with audio that is not one of the Demo Crate's", () => {
    expect(isLibraryTrack({ artists: ['Someone'], audio })).toBe(true)
    expect(isLibraryTrack({ artists: [], audio })).toBe(true)
  })

  it('is not a record without audio (a synced playlist entry still wanted)', () => {
    expect(isLibraryTrack({ artists: ['Someone'] })).toBe(false)
  })

  it('is not a Demo Crate record: the two meanings of "demo" meet here and nowhere else', () => {
    // The marker is older than the editions and libraries in the field carry it, so its value must not change.
    expect(DEMO_ARTIST).toBe('XJ Selector Demo')
    expect(isDemoCrateRecord({ artists: [DEMO_ARTIST] })).toBe(true)
    expect(isDemoCrateRecord({ artists: ['Someone'] })).toBe(false)
    expect(isLibraryTrack({ artists: [DEMO_ARTIST], audio })).toBe(false)
  })
})
