/**
 * Insights extrapolated from the labels, the meter and the cached analysis
 * (README 8e). Sentences only: they are shown to the human as-is.
 */
import type { Meter, Preparation, PrimeStructure, RecordAnalysis, Section, ValidationIssue } from '@shared/types'
import { formatBars, formatClock, formatPercent, ordinal, plural } from './format'
import { barNumberOf, beatToSec, isUsableGrid } from './grid'
import { camelotOf, keyName } from './harmony'

export interface InsightInput {
  prep: Preparation
  /** A usable meter (the caller substitutes a fallback when the human's is invalid). */
  meter: Meter
  sections: readonly Section[]
  prime: PrimeStructure | undefined
  beatCount: number
  analysis: RecordAnalysis | undefined
  issues: readonly ValidationIssue[]
}

const ROLE_NAMES: Record<Section['role'], string> = {
  intro: 'intro',
  drop: 'Drop',
  break: 'Break',
  'preprime-break': 'Preprime Break',
  'prime-drop': 'Prime Drop',
  'postprime-break': 'Postprime Break',
}

function where(meter: Meter, beat: number): string {
  return `bar ${barNumberOf(meter, beat)}`
}

function overallEnergy(section: Section): number {
  return section.energy ? (section.energy.low + section.energy.mid + section.energy.high) / 3 : 0
}

function weightedMean(sections: readonly Section[], value: (s: Section) => number): number {
  let sum = 0
  let beats = 0
  for (const s of sections) {
    sum += value(s) * s.beats
    beats += s.beats
  }
  return beats > 0 ? sum / beats : 0
}

function tempoInsights(input: InsightInput, out: string[]): void {
  const { prep, meter, beatCount } = input
  const grid = prep.grid
  if (!isUsableGrid(grid)) return
  const signature = `${meter.beatsPerBar}/${prep.meter?.beatUnit ?? 4}`
  if (beatCount > 0) {
    const sec = beatToSec(grid, beatCount) - beatToSec(grid, 0)
    out.push(
      `${grid.bpm.toFixed(2)} BPM in ${signature}: ${plural(beatCount, 'beat')} on the grid, ${formatBars(beatCount / meter.beatsPerBar)}, ${formatClock(sec)} of gridded audio.`,
    )
  } else {
    out.push(`${grid.bpm.toFixed(2)} BPM in ${signature}.`)
  }
}

function labelInsights(input: InsightInput, out: string[]): void {
  const marked = input.sections.filter((s) => s.kind !== 'intro')
  if (marked.length === 0) return
  const drops = marked.filter((s) => s.kind === 'drop').length
  const breaks = marked.length - drops
  out.push(`${plural(marked.length, 'label')}: ${plural(drops, 'Drop')} and ${plural(breaks, 'Break')}.`)
  const intro = input.sections.find((s) => s.role === 'intro')
  if (intro) out.push(`The intro runs ${formatBars(intro.bars)} before the first label.`)
}

function primeInsights(input: InsightInput, out: string[]): void {
  const { prime, meter, prep, beatCount, sections } = input
  if (!prime) return
  const grid = isUsableGrid(prep.grid) ? prep.grid : undefined
  const secOf = (beats: number): string => (grid ? ` (${((beats * 60) / grid.bpm).toFixed(1)} s at the record's own tempo)` : '')
  const at = grid ? `, ${formatClock(beatToSec(grid, prime.primeDropBeat))} into the file` : ''
  out.push(
    `Prime Drop at ${where(meter, prime.primeDropBeat)} (beat ${prime.primeDropBeat}${at}) runs ${formatBars(prime.primeBeats / meter.beatsPerBar)} and always plays solo.`,
  )
  out.push(
    `Mix-in runway: ${formatBars(prime.mixInBeats / meter.beatsPerBar)}${secOf(prime.mixInBeats)} from the Preprime Break at ${where(meter, prime.preprimeBreakBeat)} to the Prime Drop.`,
  )
  if (beatCount > 0) {
    out.push(
      `Mix-out runway: ${formatBars(prime.mixOutBeats / meter.beatsPerBar)}${secOf(prime.mixOutBeats)} of audio after the Postprime Break at ${where(meter, prime.postprimeBreakBeat)}.`,
    )
    out.push(`The Prime Drop lands ${formatPercent(prime.primeDropBeat / beatCount)} of the way through the record.`)
    const played = prime.postprimeBreakBeat - prime.preprimeBreakBeat
    out.push(
      `In a mix this record owns the timeline for ${formatBars(played / meter.beatsPerBar)} (Preprime Break to Postprime Break), ${formatPercent(played / beatCount)} of its length.`,
    )
  }
  const drops = sections.filter((s) => s.kind === 'drop')
  if (drops.length > 1) {
    const position = drops.findIndex((s) => s.role === 'prime-drop') + 1
    if (position > 0) out.push(`The Prime Drop is the ${ordinal(position)} of ${drops.length} drops.`)
  }
  if (prime.mixInBeats === prime.mixOutBeats) {
    out.push('Mix-in and mix-out runways are the same length, so this record chains evenly on both sides.')
  }
}

function phraseInsights(input: InsightInput, out: string[]): void {
  const { sections, meter } = input
  // The intro and the tail are bounded by the file, not by a label, so they say nothing about phrasing.
  const inner = sections.filter((s, i) => s.role !== 'intro' && i < sections.length - 1 && s.beats > 0)
  if (inner.length === 0) return
  const counts = new Map<number, number>()
  for (const s of inner) counts.set(s.bars, (counts.get(s.bars) ?? 0) + 1)
  const [commonBars, commonCount] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]
  if (inner.length > 1) {
    out.push(
      commonCount === inner.length
        ? `Every section between labels runs ${formatBars(commonBars)}.`
        : `The most common section length is ${formatBars(commonBars)} (${commonCount} of ${inner.length} sections).`,
    )
  }
  const odd = inner.filter((s) => !s.phraseAligned)
  if (odd.length === 0) {
    out.push('Every section between labels is a whole number of 4-bar phrases.')
  } else {
    const list = odd
      .slice(0, 4)
      .map((s) => `${ROLE_NAMES[s.role]} at ${where(meter, s.startBeat)} (${formatBars(s.bars)})`)
      .join(', ')
    out.push(
      `${plural(odd.length, 'section')} ${odd.length === 1 ? 'is' : 'are'} not a whole number of 4-bar phrases: ${list}${odd.length > 4 ? ', …' : ''}.`,
    )
  }
  const offBar = sections.filter((s) => s.role !== 'intro' && !s.barAligned)
  if (offBar.length > 0) {
    out.push(`${plural(offBar.length, 'label')} ${offBar.length === 1 ? 'sits' : 'sit'} off the bar line; check the downbeat or the label.`)
  }
  const lengths = inner.map((s) => s.beats)
  const symmetric = lengths.length >= 3 && lengths.every((beats, i) => beats === lengths[lengths.length - 1 - i])
  if (symmetric) out.push('The structure is symmetric: section lengths read the same forwards and backwards.')
  const marked = sections.filter((s) => s.role !== 'intro')
  const repeats = marked.filter((s, i) => i > 0 && marked[i - 1].kind === s.kind)
  if (repeats.length > 0) {
    const first = repeats[0]
    out.push(
      `${plural(repeats.length, 'label')} ${repeats.length === 1 ? 'follows' : 'follow'} a label of the same kind (e.g. the ${ROLE_NAMES[first.role]} at ${where(meter, first.startBeat)}): Drops and Breaks do not strictly alternate.`,
    )
  }
}

function energyInsights(input: InsightInput, out: string[]): void {
  const { sections, meter, analysis } = input
  if (!analysis) return
  const measured = sections.filter((s) => s.energy && s.beats > 0)
  if (measured.length === 0) return
  const peak = measured.reduce((best, s) => (overallEnergy(s) > overallEnergy(best) ? s : best))
  out.push(
    `Energy peaks in the ${ROLE_NAMES[peak.role]} at ${where(meter, peak.startBeat)} (mean level ${formatPercent(overallEnergy(peak))} of the record's loudest beat).`,
  )
  const drops = measured.filter((s) => s.kind === 'drop')
  const breaks = measured.filter((s) => s.kind === 'break')
  if (drops.length > 0 && breaks.length > 0) {
    const dropLow = weightedMean(drops, (s) => s.energy?.low ?? 0)
    const breakLow = weightedMean(breaks, (s) => s.energy?.low ?? 0)
    if (dropLow > breakLow * 1.25 + 0.02) {
      out.push(
        `Drops carry more low end than breaks (${formatPercent(dropLow)} vs ${formatPercent(breakLow)}), as expected: the breaks leave room for another record's bass.`,
      )
    } else {
      out.push(
        `Unusually, breaks carry about as much low end as drops (${formatPercent(breakLow)} vs ${formatPercent(dropLow)}): the low swap matters more than usual when mixing this record.`,
      )
    }
  }
  const prime = measured.find((s) => s.role === 'prime-drop')
  if (prime && drops.length > 1) {
    const loudest = drops.reduce((best, s) => (overallEnergy(s) > overallEnergy(best) ? s : best))
    out.push(
      loudest === prime
        ? 'The Prime Drop is the most energetic drop of the record.'
        : `The Prime Drop is not the most energetic drop: the Drop at ${where(meter, loudest.startBeat)} is louder.`,
    )
  }
  const pre = measured.find((s) => s.role === 'preprime-break')
  const post = measured.find((s) => s.role === 'postprime-break')
  if (pre?.energy) {
    out.push(
      `Preprime Break low end sits at ${formatPercent(pre.energy.low)}: ${pre.energy.low < 0.35 ? 'a clean runway to mix in over' : 'busy bass on the way in, so its lows are held back until the swap'}.`,
    )
  }
  if (post?.energy) {
    out.push(
      `Postprime Break low end sits at ${formatPercent(post.energy.low)}: ${post.energy.low < 0.35 ? 'the next record can take over the bass early' : 'this record keeps pushing bass on the way out'}.`,
    )
  }
}

function analysisInsights(input: InsightInput, out: string[]): void {
  const { analysis } = input
  if (!analysis) return
  const { key, bands, loudness } = analysis
  const camelot = camelotOf(key.tonic, key.mode)
  out.push(
    `Key: ${keyName(key)} (Camelot ${camelot}), confidence ${formatPercent(key.confidence)}${key.confidence < 0.4 ? ' — too uncertain to weigh heavily when choosing the next record' : ''}.`,
  )
  out.push(
    `Isolator crossovers at ${Math.round(bands.lowMidHz)} Hz and ${Math.round(bands.midHighHz)} Hz; energy split low ${formatPercent(bands.energyShare.low)}, mid ${formatPercent(bands.energyShare.mid)}, high ${formatPercent(bands.energyShare.high)}.`,
  )
  out.push(
    `Loudness ${loudness.rmsDb.toFixed(1)} dBFS RMS, peak ${loudness.peakDb.toFixed(1)} dBFS; played with ${loudness.gainDb >= 0 ? '+' : ''}${loudness.gainDb.toFixed(1)} dB of gain to match the other records.`,
  )
}

function issueInsights(input: InsightInput, out: string[]): void {
  const errors = input.issues.filter((i) => i.severity === 'error').length
  const warnings = input.issues.length - errors
  if (errors > 0) {
    out.push(`${plural(errors, 'problem')} must be fixed before this record can be played.`)
  } else if (warnings > 0) {
    out.push(`Playable, with ${plural(warnings, 'oddity', 'oddities')} worth a second look.`)
  }
}

export function buildInsights(input: InsightInput): string[] {
  const out: string[] = []
  tempoInsights(input, out)
  labelInsights(input, out)
  primeInsights(input, out)
  phraseInsights(input, out)
  energyInsights(input, out)
  analysisInsights(input, out)
  issueInsights(input, out)
  return out
}
