// Verifies what was packaged into an app.asar, without dependencies:
//
//   node scripts/check-asar.mjs release/win-unpacked/resources/app.asar
//   node scripts/check-asar.mjs release/win-unpacked/resources/app.asar --edition demo
//
// The app is fully bundled by electron-vite, so the archive must hold package.json and
// out/** and nothing else. This fails the build if sources, tests, node_modules or source
// maps ever start shipping (for example after a change to `files` in electron-builder.yml),
// or if one of the three entry points is missing. It also looks beside the archive, in the
// package's resources folder, for the licence text of the fonts the archive redistributes.
//
// Editions (src/shared/edition.ts). A package is the full edition or the demo twice over: by the
// code inside it (built with SELECTOR_EDITION, recorded in out/main/edition.json) and by the
// electron-builder configuration that wrapped it (electron-builder.yml or build/edition-demo.yml).
// The two are separate steps, so they can disagree: the demo's name around the full edition's code
// would give the full app away, and the other way round would sell a limited one. This fails either.
// With --edition the package must also be the edition named, for a pipeline that knows what it meant
// to build.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

const EDITIONS = ['full', 'demo']
const args = process.argv.slice(2)
const editionFlag = args.indexOf('--edition')
const expectedEdition = editionFlag >= 0 ? args[editionFlag + 1] : undefined
const file = args.find((arg, index) => !arg.startsWith('--') && (editionFlag < 0 || index !== editionFlag + 1))
if (!file || (editionFlag >= 0 && !EDITIONS.includes(expectedEdition))) {
  console.error(`usage: node scripts/check-asar.mjs <path to app.asar> [--edition ${EDITIONS.join('|')}]`)
  process.exit(2)
}

/** The asar header is a Chromium Pickle: [4][header pickle size][payload size][json length][json…]. */
function readHeader(path) {
  const fd = openSync(path, 'r')
  try {
    const sizes = Buffer.alloc(16)
    if (readSync(fd, sizes, 0, 16, 0) !== 16 || sizes.readUInt32LE(0) !== 4) throw new Error('not an asar archive')
    const jsonLength = sizes.readUInt32LE(12)
    const json = Buffer.alloc(jsonLength)
    if (readSync(fd, json, 0, jsonLength, 16) !== jsonLength) throw new Error('truncated asar header')
    // File contents follow the header pickle; each entry's offset counts from there.
    return { root: JSON.parse(json.toString('utf8')), dataStart: 8 + sizes.readUInt32LE(4) }
  } finally {
    closeSync(fd)
  }
}

function listFiles(node, prefix = '') {
  const paths = []
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const path = prefix + name
    if (entry.files) paths.push(...listFiles(entry, `${path}/`))
    else paths.push({ path, size: Number(entry.size ?? 0), offset: Number(entry.offset ?? 0), unpacked: entry.unpacked === true })
  }
  return paths
}

const { root, dataStart } = readHeader(file)
const files = listFiles(root)

/** Parses one JSON file stored in the archive; undefined if it is not there or not JSON. */
function readPackedJson(path) {
  const entry = files.find((candidate) => candidate.path === path && !candidate.unpacked)
  if (!entry) return undefined
  const fd = openSync(file, 'r')
  try {
    const body = Buffer.alloc(entry.size)
    readSync(fd, body, 0, entry.size, dataStart + entry.offset)
    return JSON.parse(body.toString('utf8'))
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}
const problems = []

const REQUIRED = ['package.json', 'out/main/index.js', 'out/main/edition.json', 'out/preload/index.js', 'out/renderer/index.html']
for (const path of REQUIRED) {
  if (!files.some((entry) => entry.path === path)) problems.push(`missing ${path}`)
}
for (const { path, unpacked } of files) {
  if (path !== 'package.json' && !path.startsWith('out/')) problems.push(`unexpected file ${path}`)
  else if (/\.(ts|tsx|map)$/.test(path)) problems.push(`source or source map ${path}`)
  // Workers and worklets are loaded by URL from inside the archive; an unpacked file would move.
  if (unpacked) problems.push(`unpacked file ${path}`)
}
// The main window is sandboxed, and a sandboxed preload cannot require() a chunk beside it: the preload
// build must stay one file (electron.vite.config.ts pins that; this catches it coming apart).
for (const { path } of files) {
  if (path.startsWith('out/preload/') && path !== 'out/preload/index.js') problems.push(`the preload must be a single file, found ${path}`)
}
if (!files.some((entry) => /^out\/renderer\/assets\/.+\.worker-.+\.js$/.test(entry.path))) problems.push('missing the DSP worker chunk')
if (!files.some((entry) => /^out\/renderer\/assets\/.+\.worklet-.+\.js$/.test(entry.path))) problems.push('missing the deck worklet chunk')
// Branding that the renderer loads by URL: the XJ music symbol and the bundled Roboto faces.
if (!files.some((entry) => /^out\/renderer\/assets\/xj-symbol-.+\.png$/.test(entry.path))) problems.push('missing the XJ symbol image')
for (const face of ['Roboto-Light', 'Roboto-Regular', 'Roboto-Medium', 'Roboto-Bold', 'RobotoMono-Regular', 'RobotoMono-Medium', 'RobotoMono-Bold']) {
  if (!files.some((entry) => entry.path.startsWith(`out/renderer/assets/${face}-`) && entry.path.endsWith('.ttf'))) problems.push(`missing the font ${face}`)
}
// Apache-2.0 section 4(a): whoever receives the Roboto faces must receive the licence too. It is
// an extraResources file (electron-builder.yml), so it sits next to app.asar, not inside it.
const fontLicence = join(dirname(file), 'licenses', 'LICENSE-Roboto.txt')
let fontLicenceText
try {
  fontLicenceText = readFileSync(fontLicence, 'utf8')
} catch {
  problems.push(`missing the Roboto licence text at ${fontLicence}`)
}
if (fontLicenceText !== undefined && !/Apache License\s+Version 2\.0/.test(fontLicenceText)) {
  problems.push(`${fontLicence} is not the Apache License 2.0 text`)
}
// productName in the packaged package.json is what Electron names the app's data folder after, and it is
// "XJ Selector" in BOTH editions: the demo and the full edition share their data on purpose (src/main/index.ts).
// The name people see ("XJ Selector Demo" for the demo) is the bundle's and the installer's, set by productName in
// the edition's electron-builder configuration, which never reaches this file.
const manifest = readPackedJson('package.json')
if (manifest?.productName !== 'XJ Selector') problems.push(`package.json productName is ${JSON.stringify(manifest?.productName)}, expected "XJ Selector" (the data folder's name, the same in both editions)`)

// The edition, by the code and by the configuration (see the top of this file).
const built = readPackedJson('out/main/edition.json')
const builtEdition = built?.edition
if (!EDITIONS.includes(builtEdition)) {
  problems.push(`out/main/edition.json says the edition is ${JSON.stringify(builtEdition)}, expected one of: ${EDITIONS.join(', ')}`)
} else {
  // extraMetadata.desktopName is the one thing each edition's configuration writes into package.json.
  const DESKTOP_NAMES = { full: 'xj-selector.desktop', demo: 'xj-selector-demo.desktop' }
  const packagedEdition = Object.keys(DESKTOP_NAMES).find((edition) => DESKTOP_NAMES[edition] === manifest?.desktopName)
  if (!packagedEdition) {
    problems.push(`package.json desktopName is ${JSON.stringify(manifest?.desktopName)}, expected one of: ${Object.values(DESKTOP_NAMES).join(', ')}`)
  } else if (packagedEdition !== builtEdition) {
    problems.push(
      `the code inside is the ${builtEdition} edition, but it was packaged with the ${packagedEdition} edition's configuration. ` +
        `Build with SELECTOR_EDITION=${packagedEdition}, or package with ${builtEdition === 'demo' ? 'build/edition-demo.yml' : 'electron-builder.yml'}.`,
    )
  }
  if (expectedEdition && expectedEdition !== builtEdition) problems.push(`this is the ${builtEdition} edition, expected the ${expectedEdition} edition (--edition)`)
}

// The bundle is under 2 MB today; an order of magnitude more means something was pulled in by mistake.
const MAX_BYTES = 20 * 1024 * 1024
const archiveBytes = statSync(file).size
if (archiveBytes > MAX_BYTES) problems.push(`archive is ${archiveBytes} bytes (limit ${MAX_BYTES})`)

for (const { path, size } of files) console.log(`${String(size).padStart(9)}  ${path}`)
console.log(`${files.length} files, ${archiveBytes} bytes in ${file}`)
if (fontLicenceText !== undefined) console.log(`${String(Buffer.byteLength(fontLicenceText)).padStart(9)}  (beside the archive) licenses/LICENSE-Roboto.txt`)
if (problems.length > 0) {
  for (const problem of problems) console.error(`check-asar: ${problem}`)
  process.exit(1)
}
console.log(`check-asar: OK (${builtEdition} edition${built?.store ? `, for ${built.store}` : ''})`)
