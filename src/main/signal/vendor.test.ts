/**
 * Signal's client is vendored unchanged (vendor/signal/README.md): what the app sends is exactly what that code
 * sends, and anyone can read it. This holds the copy to its checksums, so a change made here instead of in
 * Signal's own repository fails the tests, and so does a file added beside the pinned ones.
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const VENDOR = join(__dirname, '..', '..', '..', 'vendor', 'signal')

/** `<sha256> *<path>` per line, as `sha256sum` writes it. */
const pinned = readFileSync(join(VENDOR, 'SHA256SUMS'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '')
  .map((line) => {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
    if (!match) throw new Error(`vendor/signal/SHA256SUMS has a line that is not a checksum: ${JSON.stringify(line)}`)
    return { sum: match[1], path: match[2] }
  })

/** Every file below a folder, as paths with forward slashes relative to it. */
function filesBelow(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    return entry.isDirectory() ? filesBelow(full, root) : [relative(root, full).split('\\').join('/')]
  })
}

describe("Signal's vendored client", () => {
  it('pins something: the list is not empty, and names the module the app imports', () => {
    expect(pinned.length).toBeGreaterThan(0)
    expect(pinned.map((entry) => entry.path)).toContain('signal.mjs')
    expect(pinned.map((entry) => entry.path)).toContain('client.mjs')
  })

  it.each(pinned)('$path is byte for byte what SHA256SUMS says', ({ sum, path }) => {
    expect(createHash('sha256').update(readFileSync(join(VENDOR, path))).digest('hex')).toBe(sum)
  })

  it('holds no code that is not pinned', () => {
    // Everything that runs is an .mjs file, and every one of them is in the list. The only other files are the
    // list itself, the README, and the types written here for TypeScript (signal.d.mts), which is not code that runs.
    const present = filesBelow(VENDOR).sort()
    const code = present.filter((path) => path.endsWith('.mjs'))
    expect(code).toEqual(pinned.map((entry) => entry.path).sort())
    expect(present.filter((path) => !path.endsWith('.mjs'))).toEqual(['README.md', 'SHA256SUMS', 'signal.d.mts'])
  })

  it('has no dependency but Node: every import is a Node built-in or another pinned file', () => {
    const paths = new Set(pinned.map((entry) => entry.path))
    for (const { path } of pinned) {
      const source = readFileSync(join(VENDOR, path), 'utf8')
      // Both forms a module can pull another in by: `import … from '…'` and `export … from '…'`.
      for (const [, specifier] of source.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+'([^']+)'/gm)) {
        if (specifier.startsWith('node:')) continue
        expect(specifier.startsWith('.'), `${path} imports ${specifier}`).toBe(true)
        const target = join(path, '..', specifier).split('\\').join('/')
        expect(paths.has(target), `${path} imports ${specifier}, which is not a pinned file`).toBe(true)
      }
      expect(source, `${path} calls import()`).not.toMatch(/\bimport\s*\(/)
      expect(source, `${path} calls require()`).not.toMatch(/\brequire\s*\(/)
    }
  })
})
