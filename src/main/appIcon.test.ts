import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EDITIONS, appIdOf, productNameOf } from '@shared/edition'
import { APP_USER_MODEL_ID, appIconFile } from './appIconFile'

const ROOT = join(__dirname, '..', '..')
const MAIN = __dirname

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : []
  })
}

/** The object literal starting at the first `{` at or after `from`, braces balanced (window options hold no braces in strings). */
function objectLiteralAt(text: string, from: number): string {
  const start = text.indexOf('{', from)
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  throw new Error('unbalanced object literal')
}

describe('application icon', () => {
  it('picks the multi-size .ico on Windows, the inset tile for the macOS dock, the square PNG elsewhere', () => {
    const files = { ico: 'a.ico', squarePng: 'square.png', macTilePng: 'tile.png' }
    expect(appIconFile('win32', files)).toBe('a.ico')
    expect(appIconFile('darwin', files)).toBe('tile.png')
    expect(appIconFile('linux', files)).toBe('square.png')
    expect(appIconFile('freebsd', files)).toBe('square.png')
  })

  it('uses the packaged appId as the Windows AppUserModelID, so windows match their installed shortcut', () => {
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).toMatch(new RegExp(`^appId: ${APP_USER_MODEL_ID.replace(/\./g, '\\.')}$`, 'm'))
  })

  it("gives each edition the appId and the product name of its own packaging config", () => {
    // src/shared/edition.ts and the electron-builder configs say the same thing twice; this holds them together.
    const configs = { full: 'electron-builder.yml', demo: join('build', 'edition-demo.yml') }
    for (const edition of EDITIONS) {
      const config = readFileSync(join(ROOT, configs[edition]), 'utf8')
      expect(config, configs[edition]).toMatch(new RegExp(`^appId: ${appIdOf(edition).replace(/\./g, '\\.')}$`, 'm'))
      expect(config, configs[edition]).toMatch(new RegExp(`^productName: ${productNameOf(edition)}$`, 'm'))
    }
    // The unit tests run as the full edition.
    expect(APP_USER_MODEL_ID).toBe(appIdOf('full'))
  })

  // Every window the main process creates, directly or by allowing a page's window.open, names the XJ icon.
  // Without it Windows (from source) and Linux show Electron's icon for that window.
  it('gives every BrowserWindow the main process creates the XJ icon', () => {
    const sites: string[] = []
    for (const file of sourceFiles(MAIN)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/new BrowserWindow\(|overrideBrowserWindowOptions:/g)) {
        const options = objectLiteralAt(text, match.index + match[0].length - 1)
        const line = text.slice(0, match.index).split('\n').length
        sites.push(`${relative(ROOT, file).replace(/\\/g, '/')}:${line}`)
        expect(options, `${relative(ROOT, file)}:${line} creates a window without the XJ icon`).toMatch(/\bicon: appWindowIcon\(\)/)
      }
    }
    // The main window, the Beatport window and Beatport's payment popups. A new site is fine; it is checked above.
    expect(sites.length).toBeGreaterThanOrEqual(3)
    expect(readFileSync(join(MAIN, 'index.ts'), 'utf8')).toMatch(/^installAppIcon\(\)$/m)
  })

  it('ships icons that are exactly the XJ artwork, resized (scripts/make-icon.mjs --check)', () => {
    // Throws, with the script's output, if a committed icon differs from what build/brand/xj-symbol.png produces.
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'make-icon.mjs'), '--check'], { stdio: 'pipe' })
    const ico = readFileSync(join(ROOT, 'build', 'icon.ico'))
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + i * 16] || 256)
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256])
  })
})
