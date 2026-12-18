// The nightly memory gate over several verify:memory runs on one runner (issue #16, test plan, C31): "GitHub runners
// are noisy, so the gate uses the peak of three runs' medians plus a fixed 10% tolerance, recorded in the report".
//
//   node scripts/memory-gate.mjs <run-1.gate.json> <run-2.gate.json> … [--title <text>] [--summary <file.md>]
//
// Each file is what `verify-memory.mjs --gate --median-over-runs --gate-json <file>` wrote. Exit code 1 when the
// highest of the runs' renderer medians is over 400 MB + 10%, when any run failed its own gate (peak, time above
// 500 MB, lock-ins, waits, helper checks), or when a file is missing or unreadable: a run that wrote nothing failed.
// The Markdown (one row per run, the verdict, the decode-factor drift flags) goes to stdout and to --summary.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { combineRuns, renderCombined } from './memory-report.mjs'

const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const title = option('--title') ?? 'Nightly memory gate'
const summary = option('--summary')
const files = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--title' && args[index - 1] !== '--summary')
if (files.length === 0) {
  console.error('usage: node scripts/memory-gate.mjs <run.gate.json>… [--title <text>] [--summary <file.md>]')
  process.exit(2)
}

const gates = files.map((file) => {
  try {
    if (!existsSync(file)) throw new Error('not written (the run broke off before its report)')
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { renderer: null, failures: [`${file}: ${error instanceof Error ? error.message : String(error)}`], decodeFactors: null }
  }
})
for (const gate of gates) if (gate.broken) gate.failures = [`the run broke off: ${gate.broken}`, ...gate.failures]
const combined = combineRuns(gates)
const text = renderCombined(combined, gates, title)
console.log(text)
if (summary) {
  mkdirSync(dirname(summary), { recursive: true })
  writeFileSync(summary, text)
}
process.exit(combined.failures.length > 0 ? 1 : 0)
