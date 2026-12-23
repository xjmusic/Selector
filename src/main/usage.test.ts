import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EDITIONS, STORES } from '@shared/edition'
import { DIGEST } from './signal/catalog.mjs'
import { SIGNAL_STREAM_KEY, USAGE, usageChannelOf, usageIdentityOf } from './usage'

describe('usageChannelOf', () => {
  it('names each store, and a build made for no store as direct', () => {
    expect(usageChannelOf('steam', 'full')).toBe('steam')
    expect(usageChannelOf('microsoft-store', 'full')).toBe('msstore')
    expect(usageChannelOf('mac-app-store', 'full')).toBe('macappstore')
    expect(usageChannelOf(null, 'full')).toBe('direct')
  })

  it('gives the demo edition the same channel with _demo after it', () => {
    expect(usageChannelOf('steam', 'demo')).toBe('steam_demo')
    expect(usageChannelOf('microsoft-store', 'demo')).toBe('msstore_demo')
    expect(usageChannelOf('mac-app-store', 'demo')).toBe('macappstore_demo')
    expect(usageChannelOf(null, 'demo')).toBe('direct_demo')
  })

  it('answers for every store and edition there is, each with a channel of its own', () => {
    const channels = [...STORES, null].flatMap((store) => EDITIONS.map((edition) => usageChannelOf(store, edition)))
    expect(channels.sort()).toEqual(['direct', 'direct_demo', 'macappstore', 'macappstore_demo', 'msstore', 'msstore_demo', 'steam', 'steam_demo'])
  })

  it('never uses the names of the other stream of the brand', () => {
    // `download` and `source` are channels of another Signal stream; a listing is matched to its stream by channel name.
    const channels = [...STORES, null].flatMap((store) => EDITIONS.map((edition) => usageChannelOf(store, edition)))
    for (const channel of channels) expect(channel).not.toMatch(/download|source/)
  })
})

describe('usageIdentityOf', () => {
  it('carries the key, the edition and the channel', () => {
    expect(usageIdentityOf(undefined, 'demo', 'steam', 'pk_stream')).toEqual({ signalKey: 'pk_stream', edition: 'demo', channel: 'steam_demo' })
  })

  it('takes the key in the code unless the build was given another', () => {
    expect(usageIdentityOf(undefined, 'full', null, 'pk_stream').signalKey).toBe('pk_stream')
    expect(usageIdentityOf('', 'full', null, 'pk_stream').signalKey).toBe('pk_stream')
    expect(usageIdentityOf('  ', 'full', null, 'pk_stream').signalKey).toBe('pk_stream')
    expect(usageIdentityOf('pk_other', 'full', null, 'pk_stream').signalKey).toBe('pk_other')
  })

  it('has an empty key when there is none anywhere, which is what keeps reporting off', () => {
    expect(usageIdentityOf(undefined, 'full', null, '')).toEqual({ signalKey: '', edition: 'full', channel: 'direct' })
  })
})

describe('this build (the unit tests: nothing baked in)', () => {
  it('is a direct build of the full edition', () => {
    expect(USAGE.edition).toBe('full')
    expect(USAGE.channel).toBe('direct')
  })

  it("reports to the stream whose key is in the code, and to none while that key is empty", () => {
    expect(USAGE.signalKey).toBe(SIGNAL_STREAM_KEY)
    // Empty until the stream `xj-selector` is made in the Signal console. When the key is pasted in, this line goes.
    expect(SIGNAL_STREAM_KEY).toBe('')
  })
})

describe('the seam sends nothing', () => {
  it('imports nothing that could reach the network or the disk', () => {
    const source = readFileSync(join(__dirname, 'usage.ts'), 'utf8')
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1])
    expect(imports).toEqual(['@shared/edition'])
    expect(source).not.toMatch(/\bfetch\(|net\.request|https?\.request|XMLHttpRequest|WebSocket/)
  })

  it('is the only file that reads either key, and the key reaches the reporting through one door', () => {
    const SRC = join(__dirname, '..')
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) return sources(full)
        return /\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
      })
    const name = (path: string): string => relative(SRC, path).split('\\').join('/')
    const all = sources(SRC)
    expect(all.length).toBeGreaterThan(50)

    // The two key constants are named in this module and nowhere else in the app.
    const readsKey = all.filter((path) => /__SELECTOR_SIGNAL_KEY__|SIGNAL_STREAM_KEY/.test(readFileSync(path, 'utf8'))).map(name)
    expect(readsKey).toEqual(['main/usage.ts'])

    // The build's identity (`USAGE`, the key in it) is read by the main process's entry point only, which hands it
    // to the reporting. Nothing in the window, the preload or the shared code can see it.
    // (`./usage` beside this file is the seam; in src/shared the same words name src/shared/usage.ts, which holds no key.)
    const importsSeam = all
      .filter((path) => (name(path).startsWith('main/') && !name(path).slice(5).includes('/') ? /from '\.\/usage'/ : /from '[^']*main\/usage'/).test(readFileSync(path, 'utf8')))
      .map(name)
    expect(importsSeam).toEqual(['main/index.ts'])
  })
})

describe('the two lines a release lane outside this repository reads', () => {
  // The lane reads the stream key and the catalog's digest from the code at the release tag, each with one `sed`
  // expression, and does not distribute a release that carries a key until Signal has been given that digest. The
  // patterns below are those expressions, as written there. A line that no longer matches would read as "no key".
  const linesMatching = (path: string, pattern: RegExp): RegExpExecArray[] =>
    readFileSync(join(__dirname, path), 'utf8')
      .split(/\r?\n/)
      .map((line) => pattern.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)

  it("finds the stream key exactly once: sed -nE \"s/^export const SIGNAL_STREAM_KEY = '([^']*)'.*/\\1/p\" src/main/usage.ts", () => {
    const found = linesMatching('usage.ts', /^export const SIGNAL_STREAM_KEY = '([^']*)'.*/)
    expect(found).toHaveLength(1)
    // What the lane reads is what the app runs with.
    expect(found[0][1]).toBe(SIGNAL_STREAM_KEY)
    // And it is the constant's one declaration: no second one, indented or spelled another way, that the lane would miss.
    expect(readFileSync(join(__dirname, 'usage.ts'), 'utf8').match(/^\s*(?:export\s+)?(?:const|let|var)\s+SIGNAL_STREAM_KEY\b.*$/gm)).toEqual([found[0][0]])
  })

  it('finds the catalog digest exactly once: sed -nE \'s/^export const DIGEST = "([0-9a-f]{16})";.*/\\1/p\' src/main/signal/catalog.mjs', () => {
    const found = linesMatching(join('signal', 'catalog.mjs'), /^export const DIGEST = "([0-9a-f]{16})";.*/)
    expect(found).toHaveLength(1)
    expect(found[0][1]).toBe(DIGEST)
    expect(DIGEST).toMatch(/^[0-9a-f]{16}$/)
  })
})
