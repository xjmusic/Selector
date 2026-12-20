// Builds and packages one edition of the app (src/shared/edition.ts):
//
//   node scripts/dist-edition.mjs demo            installers of the demo edition  (pnpm dist:demo)
//   node scripts/dist-edition.mjs demo --dir      the unpacked demo app only      (pnpm dist:demo:dir)
//   node scripts/dist-edition.mjs demo --win --x64   further arguments go to electron-builder
//
// Two steps that must agree, which is why they are one command: the code is built with
// SELECTOR_EDITION set (that is what makes it the demo), then packaged with the edition's
// electron-builder configuration (its id and names). The variable is set here, not in the
// package script, because `VAR=value command` is not a thing on Windows and the project takes
// no dependency for it. SELECTOR_STORE and SELECTOR_SIGNAL_KEY pass through from the caller's
// environment.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The electron-builder configuration of each edition, relative to the project folder. */
const CONFIGS = { full: 'electron-builder.yml', demo: 'build/edition-demo.yml' }

const [edition, ...builderArgs] = process.argv.slice(2)
if (!edition || !Object.hasOwn(CONFIGS, edition)) {
  console.error(`usage: node scripts/dist-edition.mjs <${Object.keys(CONFIGS).join('|')}> [electron-builder arguments]`)
  process.exit(2)
}
if (builderArgs.includes('--config') || builderArgs.includes('-c')) {
  console.error('dist-edition: the configuration is chosen by the edition; call electron-builder itself to use another.')
  process.exit(2)
}

const env = { ...process.env, SELECTOR_EDITION: edition }
/** The command-line entry of an installed package, run with this Node: no shell, so no quoting to get wrong. */
function bin(packageName, entry) {
  const path = join(root, 'node_modules', packageName, entry)
  if (!existsSync(path)) {
    console.error(`dist-edition: ${path} is missing. Run pnpm install first.`)
    process.exit(1)
  }
  return path
}
function run(what, script, args) {
  console.log(`dist-edition: ${what} (SELECTOR_EDITION=${edition})`)
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, env, stdio: 'inherit' })
  if (result.error) {
    console.error(`dist-edition: could not start: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run('building the code', bin('electron-vite', 'bin/electron-vite.js'), ['build'])
run('packaging', bin('electron-builder', 'cli.js'), ['--publish', 'never', '--config', CONFIGS[edition], ...builderArgs])
