// Verifies what was packaged into an app.asar, without dependencies:
//
//   node scripts/check-asar.mjs release/win-unpacked/resources/app.asar
//
// The app is fully bundled by electron-vite, so the archive must hold package.json and
// out/** and nothing else. This fails the build if sources, tests, node_modules or source
// maps ever start shipping (for example after a change to `files` in electron-builder.yml),
// or if one of the three entry points is missing.
import { closeSync, openSync, readSync, statSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('usage: node scripts/check-asar.mjs <path to app.asar>')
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
    return JSON.parse(json.toString('utf8'))
  } finally {
    closeSync(fd)
  }
}

function listFiles(node, prefix = '') {
  const paths = []
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const path = prefix + name
    if (entry.files) paths.push(...listFiles(entry, `${path}/`))
    else paths.push({ path, size: Number(entry.size ?? 0), unpacked: entry.unpacked === true })
  }
  return paths
}

const files = listFiles(readHeader(file))
const problems = []

const REQUIRED = ['package.json', 'out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']
for (const path of REQUIRED) {
  if (!files.some((entry) => entry.path === path)) problems.push(`missing ${path}`)
}
for (const { path, unpacked } of files) {
  if (path !== 'package.json' && !path.startsWith('out/')) problems.push(`unexpected file ${path}`)
  else if (/\.(ts|tsx|map)$/.test(path)) problems.push(`source or source map ${path}`)
  // Workers and worklets are loaded by URL from inside the archive; an unpacked file would move.
  if (unpacked) problems.push(`unpacked file ${path}`)
}
if (!files.some((entry) => /^out\/renderer\/assets\/.+\.worker-.+\.js$/.test(entry.path))) problems.push('missing the DSP worker chunk')
if (!files.some((entry) => /^out\/renderer\/assets\/.+\.worklet-.+\.js$/.test(entry.path))) problems.push('missing the deck worklet chunk')

// The bundle is under 2 MB today; an order of magnitude more means something was pulled in by mistake.
const MAX_BYTES = 20 * 1024 * 1024
const archiveBytes = statSync(file).size
if (archiveBytes > MAX_BYTES) problems.push(`archive is ${archiveBytes} bytes (limit ${MAX_BYTES})`)

for (const { path, size } of files) console.log(`${String(size).padStart(9)}  ${path}`)
console.log(`${files.length} files, ${archiveBytes} bytes in ${file}`)
if (problems.length > 0) {
  for (const problem of problems) console.error(`check-asar: ${problem}`)
  process.exit(1)
}
console.log('check-asar: OK')
