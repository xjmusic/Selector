/**
 * Choosing the next record (README 9b, 9c, 9d).
 *
 * Every candidate is scored against the outgoing play and the whole table is
 * returned, so the UI can show exactly why the machine chose what it chose.
 */
import { BANDS } from '@shared/types'
import type {
  CandidateScore,
  Play,
  Playlist,
  PrimeStructure,
  RecordAnalysis,
  RecordId,
  SelectionDecision,
  SelectionMode,
  SelectorRecord,
} from '@shared/types'
import { clamp01, formatBars, formatPercent, formatScore, mean, plural } from './format'
import { camelotOf, describeCamelotMove, harmonicCompatibility } from './harmony'
import { barSimilarity, meanBandEnergy } from './similarity'
import { MIN_RUNWAY_BARS, isUsableMeter, playabilityOf } from './structure'
import { mixOutEndRecordBeat } from './timeline'

/** Share of each criterion in `CandidateScore.total`; sums to 1. Exported so the UI can show it. */
export const SELECTION_WEIGHTS = {
  harmonic: 0.35,
  lowPattern: 0.2,
  energy: 0.15,
  fit: 0.1,
  // Enough to pull a neglected record past a slightly better-matching favourite, not enough to excuse a clash.
  freshness: 0.2,
} as const

/** How much each band's mismatch costs in the energy score: bass discontinuities are the most audible. */
export const ENERGY_BAND_WEIGHTS = { low: 0.5, mid: 0.3, high: 0.2 } as const

/** Value used for a criterion that cannot be measured, so it neither helps nor hurts. */
const NEUTRAL = 0.5

export class NoPlayableRecordsError extends Error {
  constructor(playlistName: string, detail: string) {
    super(`No playable records in playlist "${playlistName}": ${detail}`)
    this.name = 'NoPlayableRecordsError'
  }
}

export class InvalidOverrideError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidOverrideError'
  }
}

export type AnalysisLookup =
  | ReadonlyMap<RecordId, RecordAnalysis>
  | ((recordId: RecordId) => RecordAnalysis | null | undefined)

export interface SelectionInput {
  playlist: Playlist
  /** Every record in the library (the playlist is resolved against it). */
  records: readonly SelectorRecord[]
  analyses: AnalysisLookup
  /** Records already played, oldest first. */
  history: readonly RecordId[]
  /** The play the chosen record will be mixed out of; undefined for the very first selection. */
  outgoing?: Play
  mode: SelectionMode
  /** README 9c: share of the collection, most recently played first, that may not be chosen. */
  recentExclusionRatio: number
  rng: () => number
  /** Earlier picks for this slot, oldest first, that a reroll should move away from. */
  avoid?: readonly RecordId[]
  /** The record a human insists on (mode 'manual'). */
  forced?: RecordId
  /** README 9a: the session tempo every record is stretched to. Without it tempo is not considered. */
  targetBpm?: number
  /**
   * Largest time-stretch, as a share (0.1 = ±10%), a record may be played at.
   * Further than that a stretch sounds like an effect, and a record that far
   * from the set's tempo (drum & bass in a house set) is not what a DJ would
   * play next. Such records are left out like recently played ones, with the
   * reason; a human may still pick one by hand.
   */
  maxStretch?: number
  /**
   * Records that may not be chosen for a reason the library does not show
   * (say, the file would not decode when its deck was prepared), with that
   * reason. They are reported in `excludedOther`, and not even a manual
   * override reaches them.
   */
  excluded?: ReadonlyMap<RecordId, string>
}

export interface EligibleRecord {
  record: SelectorRecord
  analysis: RecordAnalysis
  prime: PrimeStructure
  beatsPerBar: number
}

/** Time-stretch that brings `bpm` to `targetBpm`, as a share: +0.05 = played 5% faster. */
export const stretchOf = (bpm: number, targetBpm: number): number => targetBpm / bpm - 1

/**
 * Why a record is too far from the session tempo, or undefined when it is not
 * (or tempo is not being considered). Says when the record would fit at half
 * or double time, which is a grid choice the human makes in Prepare.
 */
export function tempoExclusion(bpm: number | undefined, targetBpm: number | undefined, maxStretch: number | undefined): string | undefined {
  if (bpm === undefined || !(bpm > 0) || targetBpm === undefined || !(targetBpm > 0) || maxStretch === undefined || !(maxStretch > 0)) return undefined
  const stretch = stretchOf(bpm, targetBpm)
  if (Math.abs(stretch) <= maxStretch + 1e-9) return undefined
  const limit = `${Math.round(maxStretch * 100)}%`
  const fits = (candidate: number): boolean => Math.abs(stretchOf(candidate, targetBpm)) <= maxStretch + 1e-9
  const hint = fits(bpm / 2)
    ? ` At half time (${formatBpm(bpm / 2)}) it would fit: halve its grid (÷2) in Prepare.`
    : fits(bpm * 2)
      ? ` At double time (${formatBpm(bpm * 2)}) it would fit: double its grid (×2) in Prepare.`
      : ''
  return `${formatBpm(bpm)} BPM would be stretched ${formatSignedPercent(stretch)} to ${formatBpm(targetBpm)}, beyond the ±${limit} limit.${hint}`
}

const formatBpm = (bpm: number): string => (Math.abs(bpm - Math.round(bpm)) < 0.005 ? String(Math.round(bpm)) : bpm.toFixed(2))
const formatSignedPercent = (share: number): string => `${share >= 0 ? '+' : '−'}${Math.abs(share * 100).toFixed(1)}%`

function lookup(analyses: AnalysisLookup, recordId: RecordId): RecordAnalysis | undefined {
  const found = typeof analyses === 'function' ? analyses(recordId) : analyses.get(recordId)
  return found ?? undefined
}

function titleOf(record: SelectorRecord | undefined, recordId: RecordId): string {
  return record?.title ? `"${record.title}"` : `record ${recordId}`
}

function toEligible(record: SelectorRecord, analyses: AnalysisLookup): EligibleRecord | string {
  const playability = playabilityOf(record, lookup(analyses, record.id))
  if (!playability.playable) return playability.reason
  return {
    record,
    analysis: playability.analysis,
    prime: playability.structure.prime,
    beatsPerBar: isUsableMeter(record.prep.meter) ? record.prep.meter.beatsPerBar : 4,
  }
}

/** Uniform integer in [0, n) that tolerates an rng returning exactly 1. */
function randomIndex(rng: () => number, n: number): number {
  return Math.min(n - 1, Math.max(0, Math.floor(rng() * n)))
}

function weightedPick<T>(items: readonly T[], weight: (item: T) => number, rng: () => number): T {
  const weights = items.map((item) => Math.max(0, weight(item)) + 0.05)
  let roll = rng() * weights.reduce((a, b) => a + b, 0)
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i]
    if (roll < 0) return items[i]
  }
  return items[items.length - 1]
}

/** A candidate's rotation term with the sentence that explains it in the decision table. */
export interface Freshness {
  /** 0..1, see `CandidateScore.freshness`. */
  value: number
  note: string
}

const NEVER_PLAYED: Freshness = { value: 1, note: 'Freshness 1.00: not played yet this session.' }

/**
 * Rotation term of one record (CandidateScore.freshness).
 *
 * `playsAgo` counts the records started since this one last was (0 = playing
 * now, undefined = never played). The scale runs from the edge of the 50% rule
 * (README 9c) to one full turn of the collection: a record that has only just
 * left the exclusion scores 0, and one that has waited as many plays as the
 * collection has records is as fresh as one never played. Counting plays, not
 * distinct records, is what lets a record that a favourite subset keeps
 * passing over climb all the way back to 1.
 */
export function freshnessOf(playsAgo: number | undefined, collectionSize: number, excludedCount: number): Freshness {
  if (playsAgo === undefined) return NEVER_PLAYED
  const span = collectionSize - excludedCount
  const value = span > 0 ? clamp01((playsAgo - excludedCount) / span) : 0
  const note =
    playsAgo <= 0
      ? `Freshness ${formatScore(value)}: it is the record playing now.`
      : `Freshness ${formatScore(value)}: last played ${plural(playsAgo, 'record')} ago.`
  return { value, note }
}

export interface OutgoingContext {
  play: Play
  analysis: RecordAnalysis | undefined
}

/**
 * Scores mixing `candidate` in after the outgoing play. The prospective
 * transition window starts at the outgoing Postprime Break == the candidate's
 * Preprime Break (README 9f) and lasts until the candidate's Prime Drop or the
 * end of the outgoing audio, whichever comes first. `freshness` is the
 * candidate's rotation term (see `freshnessOf`); a record never played scores 1.
 */
export function scoreCandidate(outgoing: OutgoingContext, candidate: EligibleRecord, freshness: Freshness = NEVER_PLAYED): CandidateScore {
  const notes: string[] = []
  const outPrime = outgoing.play.prime
  // The mix out ends at the outgoing record's next Drop when one follows its Postprime Break (see mixOutEndRecordBeat).
  const outRunway = mixOutEndRecordBeat(outgoing.play) - outPrime.postprimeBreakBeat
  const windowBeats = Math.max(0, Math.min(outRunway, candidate.prime.mixInBeats))
  const bars = windowBeats / candidate.beatsPerBar

  let harmonic = NEUTRAL
  let lowPattern = 0
  let energy = NEUTRAL
  if (outgoing.analysis) {
    const outKey = outgoing.analysis.key
    const inKey = candidate.analysis.key
    harmonic = harmonicCompatibility(outKey, inKey)
    const from = camelotOf(outKey.tonic, outKey.mode)
    const to = camelotOf(inKey.tonic, inKey.mode)
    notes.push(`Key ${from} → ${to}: ${describeCamelotMove(from, to)} (key confidence ${formatPercent(Math.min(outKey.confidence, inKey.confidence))}).`)

    const similarity = barSimilarity({
      outgoing: outgoing.analysis,
      outgoingBeat: outPrime.postprimeBreakBeat,
      incoming: candidate.analysis,
      incomingBeat: candidate.prime.preprimeBreakBeat,
      windowBeats,
      beatsPerBar: candidate.beatsPerBar,
    })
    if (similarity.length > 0) {
      // The swap needs one good spot more than a uniformly decent window, so the best bar counts as much as the average.
      const best = Math.max(...similarity)
      lowPattern = clamp01(0.5 * mean(similarity) + 0.5 * best)
      notes.push(`Low patterns match best in bar ${similarity.indexOf(best) + 1} of the overlap (${formatScore(best)}); average ${formatScore(mean(similarity))}.`)
    } else {
      notes.push('No overlap window, so low patterns cannot be compared.')
    }

    if (windowBeats > 0) {
      let mismatch = 0
      for (const band of BANDS) {
        const out = meanBandEnergy(outgoing.analysis, band, outPrime.postprimeBreakBeat, outPrime.postprimeBreakBeat + windowBeats)
        const inc = meanBandEnergy(candidate.analysis, band, candidate.prime.preprimeBreakBeat, candidate.prime.preprimeBreakBeat + windowBeats)
        mismatch += ENERGY_BAND_WEIGHTS[band] * Math.abs(out - inc)
      }
      energy = clamp01(1 - mismatch)
      notes.push(`Energy continuity across the overlap ${formatScore(energy)}.`)
    }
  } else {
    notes.push('The outgoing record has no analysis available; harmony and energy are scored as neutral.')
  }

  // Coverage: does the outgoing audio last until the incoming Prime Drop? Room: is the window long enough to choreograph?
  const coverage = candidate.prime.mixInBeats > 0 ? clamp01(outRunway / candidate.prime.mixInBeats) : 0
  const room = clamp01(bars / MIN_RUNWAY_BARS)
  const fit = clamp01(0.5 * coverage + 0.5 * room)
  notes.push(
    coverage < 1
      ? `Overlap of ${formatBars(bars)}: the outgoing ${outRunway < outPrime.mixOutBeats ? "Postprime Break ends (at its next Drop)" : 'audio runs out'} ${formatBars((candidate.prime.mixInBeats - outRunway) / candidate.beatsPerBar)} before this record's Prime Drop.`
      : `Overlap of ${formatBars(bars)}, right up to this record's Prime Drop.`,
  )

  const total = clamp01(
    SELECTION_WEIGHTS.harmonic * harmonic +
      SELECTION_WEIGHTS.lowPattern * lowPattern +
      SELECTION_WEIGHTS.energy * energy +
      SELECTION_WEIGHTS.fit * fit +
      SELECTION_WEIGHTS.freshness * freshness.value,
  )
  notes.push(freshness.note)
  return { recordId: candidate.record.id, total, harmonic, lowPattern, energy, fit, freshness: freshness.value, notes }
}

function unscored(recordId: RecordId, freshness: Freshness): CandidateScore {
  return {
    recordId,
    total: 0,
    harmonic: 0,
    lowPattern: 0,
    energy: 0,
    fit: 0,
    freshness: freshness.value,
    notes: ['Not scored: nothing is playing yet, so there is nothing to compare against.'],
  }
}

function describeScore(score: CandidateScore): string {
  return `harmony ${formatScore(score.harmonic)}, low pattern ${formatScore(score.lowPattern)}, energy ${formatScore(score.energy)}, runway fit ${formatScore(score.fit)}, freshness ${formatScore(score.freshness)}`
}

/**
 * Selects the record to play after `outgoing` (or the first record of the session).
 * Throws NoPlayableRecordsError when the playlist has nothing playable, and
 * InvalidOverrideError when a manual override names an unplayable record.
 */
export function selectNext(input: SelectionInput): SelectionDecision {
  const { playlist, records, analyses, history, outgoing, rng } = input
  const byId = new Map(records.map((r) => [r.id, r] as const))
  const title = (id: RecordId): string => titleOf(byId.get(id), id)
  const rationale: string[] = []

  // --- the eligible collection -------------------------------------------------
  const excludedOther: { recordId: RecordId; reason: string }[] = []
  const eligible = new Map<RecordId, EligibleRecord>()
  // Playable, but too far from the session tempo: out of the machine's reach, still within a human's.
  const offTempo = new Map<RecordId, EligibleRecord>()
  const tempoOf = (e: EligibleRecord): string | undefined => tempoExclusion(e.record.prep.grid?.bpm, input.targetBpm, input.maxStretch)
  for (const recordId of new Set(playlist.recordIds)) {
    const record = byId.get(recordId)
    if (!record) {
      excludedOther.push({ recordId, reason: 'not in the library' })
      continue
    }
    const barred = input.excluded?.get(recordId)
    const result = barred ?? toEligible(record, analyses)
    if (typeof result === 'string') {
      excludedOther.push({ recordId, reason: result })
      continue
    }
    const tempo = tempoOf(result)
    if (tempo) {
      excludedOther.push({ recordId, reason: tempo })
      offTempo.set(recordId, result)
    } else eligible.set(recordId, result)
  }
  if (eligible.size === 0) {
    throw new NoPlayableRecordsError(
      playlist.name,
      playlist.recordIds.length === 0
        ? 'the playlist is empty.'
        : excludedOther.some((entry) => input.excluded?.has(entry.recordId))
          ? // Some were prepared but barred by the caller; say why, since the library shows them as ready.
            `none of its ${plural(excludedOther.length, 'record')} can be played (${excludedOther.filter((entry) => input.excluded?.has(entry.recordId)).map((entry) => `${title(entry.recordId)}: ${entry.reason}`).join('; ')}).`
          : offTempo.size > 0
            ? `every playable record is too far from ${input.targetBpm} BPM to stretch (more than ±${Math.round((input.maxStretch ?? 0) * 100)}%). Choose a target tempo nearer the records'.`
            : `none of its ${plural(excludedOther.length, 'record')} is prepared and analysed.`,
    )
  }
  if (offTempo.size > 0) {
    rationale.push(
      `Left out for tempo (more than ±${Math.round((input.maxStretch ?? 0) * 100)}% from ${input.targetBpm} BPM): ${[...offTempo.keys()].map(title).join(', ')}.`,
    )
  }
  rationale.push(
    `Collection: ${eligible.size} playable of ${plural(eligible.size + excludedOther.length, 'record')} in playlist "${playlist.name}"${excludedOther.length > 0 ? ` (${excludedOther.length} not ready)` : ''}.`,
  )

  // --- README 9c: exclude the most recently played share ------------------------
  const ratio = Number.isFinite(input.recentExclusionRatio) ? clamp01(input.recentExclusionRatio) : 0
  const recentFirst: RecordId[] = []
  const seen = new Set<RecordId>()
  const noteRecent = (recordId: RecordId): void => {
    if (seen.has(recordId) || !eligible.has(recordId)) return
    seen.add(recordId)
    recentFirst.push(recordId)
  }
  // The record on the deck right now is the most recently played of all, even before it reaches the history.
  if (outgoing) noteRecent(outgoing.recordId)
  for (let i = history.length - 1; i >= 0; i--) noteRecent(history[i])
  const quota = Math.floor(eligible.size * ratio)
  // The playing record is excluded even when the quota rounds down to zero.
  const playingIsEligible = outgoing !== undefined && eligible.has(outgoing.recordId)
  const excludeCount = Math.min(recentFirst.length, Math.max(quota, playingIsEligible ? 1 : 0))
  const excludedRecent = recentFirst.slice(0, excludeCount)
  if (excludedRecent.length > 0) {
    // Worded for each case so the numbers never look like a miscount ("the 3 ... (50% of 11 is 5)").
    const share = `${formatPercent(ratio)} of ${eligible.size}`
    const what =
      quota === 0
        ? `the record now playing (${share} rounds down to none)`
        : excludedRecent.length < quota
          ? `${excludedRecent.length === 1 ? 'the record' : `the ${excludedRecent.length} records`} played so far (up to ${quota}: ${share})`
          : `the ${plural(excludedRecent.length, 'most recently played record')} (${share})`
    rationale.push(`Excluded ${what}: ${excludedRecent.map(title).join(', ')}.`)
  } else {
    rationale.push('Nothing has been played recently enough to exclude.')
  }
  const excluded = new Set(excludedRecent)
  let pool = [...eligible.values()].filter((e) => !excluded.has(e.record.id))
  while (pool.length === 0 && excludedRecent.length > 0) {
    // Relax oldest-first: the record played longest ago is the least bad repeat.
    const readmitted = excludedRecent.pop() as RecordId
    excluded.delete(readmitted)
    pool = [eligible.get(readmitted) as EligibleRecord]
    rationale.push(
      outgoing && readmitted === outgoing.recordId
        ? `The collection has no other playable record, so ${title(readmitted)} has to be played again.`
        : `The exclusion left no candidate, so it was relaxed to re-admit the least recently played record, ${title(readmitted)}.`,
    )
  }

  // --- README 9d: score every candidate -----------------------------------------
  const outgoingContext: OutgoingContext | undefined = outgoing && {
    play: outgoing,
    analysis: lookup(analyses, outgoing.recordId),
  }
  // Measured against the exclusion as first computed: relaxing it must not make a forced repeat look fresh.
  const playsAgo = new Map<RecordId, number>()
  if (outgoing) playsAgo.set(outgoing.recordId, 0)
  for (let i = history.length - 1; i >= 0; i--) {
    if (!playsAgo.has(history[i])) playsAgo.set(history[i], history.length - i)
  }
  const freshness = (id: RecordId): Freshness => freshnessOf(playsAgo.get(id), eligible.size, excludeCount)
  const score = (e: EligibleRecord): CandidateScore => {
    const scored = outgoingContext ? scoreCandidate(outgoingContext, e, freshness(e.record.id)) : unscored(e.record.id, freshness(e.record.id))
    const bpm = e.record.prep.grid?.bpm
    if (bpm && input.targetBpm && input.targetBpm > 0) scored.notes.push(`Tempo ${formatBpm(bpm)} → ${formatBpm(input.targetBpm)} BPM: stretched ${formatSignedPercent(stretchOf(bpm, input.targetBpm))}.`)
    return scored
  }
  const candidates = pool.map(score)
  // A record already heard this session is a last resort while any candidate has not been: a pro set does not bring
  // the opener back after three records because it happens to score well. Within each group the best score leads;
  // the sort is stable, so equal totals keep playlist order and the result never depends on engine quirks.
  const playedThisSession = (c: CandidateScore): number => (playsAgo.has(c.recordId) ? 1 : 0)
  candidates.sort((a, b) => playedThisSession(a) - playedThisSession(b) || b.total - a.total)
  const unplayedCount = candidates.filter((c) => !playsAgo.has(c.recordId)).length
  if (outgoing && unplayedCount > 0 && unplayedCount < candidates.length) {
    rationale.push(
      `${plural(candidates.length - unplayedCount, 'record')} already played this session ${candidates.length - unplayedCount === 1 ? 'comes' : 'come'} after the ${plural(unplayedCount, 'record')} not played yet.`,
    )
  }

  const forcedManual = input.mode === 'manual' && input.forced !== undefined
  const mode: SelectionMode = forcedManual ? 'manual' : outgoing ? (input.mode === 'manual' ? 'auto' : input.mode) : 'first-random'
  let chosen: CandidateScore

  if (forcedManual) {
    const forcedId = input.forced as RecordId
    const machine = candidates[0]
    let found = candidates.find((c) => c.recordId === forcedId)
    if (!found) {
      // A human may reach past the exclusion, and even outside the playlist, but never to an unplayable record.
      let entry = eligible.get(forcedId)
      const stretched = offTempo.get(forcedId)
      if (!entry && stretched) {
        entry = stretched
        rationale.push(`${title(forcedId)} is further from the session tempo than the machine would go (${tempoOf(stretched) ?? ''}); played anyway because a human asked for it.`)
      }
      if (!entry) {
        const record = byId.get(forcedId)
        if (!record) throw new InvalidOverrideError(`Cannot play record ${forcedId}: it is not in the library.`)
        const result = input.excluded?.get(forcedId) ?? toEligible(record, analyses)
        if (typeof result === 'string') throw new InvalidOverrideError(`Cannot play ${title(forcedId)}: ${result}.`)
        entry = result
        rationale.push(`${title(forcedId)} is not in playlist "${playlist.name}"; played anyway because a human asked for it.`)
      } else if (excluded.has(forcedId)) {
        rationale.push(`${title(forcedId)} was among the recently played records the machine excludes; played anyway because a human asked for it.`)
      }
      found = score(entry)
      found.notes.push('Outside the machine’s candidates; included by manual override.')
      candidates.push(found)
      candidates.sort((a, b) => playedThisSession(a) - playedThisSession(b) || b.total - a.total)
    }
    chosen = found
    rationale.push(
      machine && machine.recordId !== forcedId && outgoingContext
        ? `Manual override: ${title(forcedId)} (score ${formatScore(chosen.total)}). The machine would have chosen ${title(machine.recordId)} (score ${formatScore(machine.total)}).`
        : `Manual override: ${title(forcedId)}${outgoingContext ? `, which is also the machine's choice (score ${formatScore(chosen.total)})` : ''}.`,
    )
  } else if (mode === 'first-random') {
    // README 9b: the opening record is drawn at random; there is nothing to match it against. The draw is from the
    // strongest openers there are: records a human has checked by ear and that play near their own tempo. The first
    // thing the floor hears should not be an unheard record stretched as far as the limit allows.
    const opener = openerPool(candidates, (id) => eligible.get(id), input.targetBpm, input.avoid)
    chosen = opener.pool[randomIndex(rng, opener.pool.length)]
    rationale.push(`First record: ${title(chosen.recordId)}, drawn at random from ${plural(opener.pool.length, 'candidate')}${opener.why}.`)
  } else if (mode === 'reroll') {
    const avoid = new Set(input.avoid ?? [])
    const fresh = candidates.filter((c) => !avoid.has(c.recordId))
    if (fresh.length > 0) {
      chosen = fresh[0]
      rationale.push(
        `Reroll: skipped ${plural(candidates.length - fresh.length, 'earlier pick')} and took the best remaining candidate, ${title(chosen.recordId)} (score ${formatScore(chosen.total)}: ${describeScore(chosen)}).`,
      )
    } else {
      // Everything has been offered once; draw again, favouring good matches, but not the pick being rejected right now.
      const last = input.avoid && input.avoid.length > 0 ? input.avoid[input.avoid.length - 1] : undefined
      const rest = candidates.length > 1 ? candidates.filter((c) => c.recordId !== last) : candidates
      chosen = weightedPick(rest, (c) => c.total, rng)
      rationale.push(
        `Reroll: every candidate has already been offered, so ${title(chosen.recordId)} (score ${formatScore(chosen.total)}) was drawn at random, weighted by score.`,
      )
    }
  } else {
    chosen = candidates[0]
    const runnerUp = candidates[1]
    rationale.push(
      `${mode === 'playlist-switch' ? `Switching to playlist "${playlist.name}": chose` : 'Chose'} ${title(chosen.recordId)} (score ${formatScore(chosen.total)}: ${describeScore(chosen)}).`,
    )
    rationale.push(
      runnerUp
        ? `Margin over the runner-up ${title(runnerUp.recordId)}: ${formatScore(chosen.total - runnerUp.total)} (of ${plural(candidates.length, 'candidate')}).`
        : 'It was the only candidate.',
    )
  }
  if (outgoing && chosen.recordId === outgoing.recordId) {
    rationale.push('This repeats the record that is playing now.')
  }

  return {
    mode,
    chosen: chosen.recordId,
    playlistId: playlist.id,
    excludedRecent,
    excludedOther,
    candidates,
    rationale,
  }
}

/** An opener within this stretch of its own tempo sounds like itself. */
export const OPENER_MAX_STRETCH = 0.06

/**
 * The records the opening draw is made from: checked by ear and within OPENER_MAX_STRETCH when there are any, else
 * the closest thing to that, else every candidate. `avoid` (an opener being rerolled) is left out while anything
 * else remains.
 */
export function openerPool(
  candidates: readonly CandidateScore[],
  entryOf: (id: RecordId) => EligibleRecord | undefined,
  targetBpm: number | undefined,
  avoid: readonly RecordId[] = [],
): { pool: CandidateScore[]; why: string } {
  const skipped = new Set(avoid)
  const base = candidates.filter((c) => !skipped.has(c.recordId)).length > 0 ? candidates.filter((c) => !skipped.has(c.recordId)) : [...candidates]
  const heard = (c: CandidateScore): boolean => !entryOf(c.recordId)?.record.prep.quick
  const gentle = (c: CandidateScore): boolean => {
    const bpm = entryOf(c.recordId)?.record.prep.grid?.bpm
    return !targetBpm || !bpm || Math.abs(stretchOf(bpm, targetBpm)) <= OPENER_MAX_STRETCH + 1e-9
  }
  const limit = `±${Math.round(OPENER_MAX_STRETCH * 100)}%`
  const tiers: { keep: (c: CandidateScore) => boolean; why: string }[] = [
    { keep: (c) => heard(c) && gentle(c), why: ` checked by ear and within ${limit} of their own tempo` },
    { keep: heard, why: ' checked by ear' },
    { keep: gentle, why: ` within ${limit} of their own tempo` },
  ]
  for (const tier of tiers) {
    const pool = base.filter(tier.keep)
    if (pool.length > 0) return { pool, why: pool.length < candidates.length ? tier.why : '' }
  }
  return { pool: base, why: '' }
}

export interface TempoSuggestion {
  /** A whole BPM. */
  bpm: number
  /** How many of the tempos it brings within the stretch limit. */
  fits: number
  total: number
  /** Largest stretch, as a share, among the records that fit. */
  largestStretch: number
}

/**
 * The session tempo to offer for a crate (README 9a asks for one to be set
 * ahead of time; this is a starting point for that choice, never applied by
 * itself): the whole BPM that brings the most records within `maxStretch`,
 * and among those the one that stretches the furthest of them least. With a
 * crate of 118, 122 and 130 that is 124. `current` wins a tie, so a tempo the
 * human set is not argued with for nothing.
 */
export function suggestTargetBpm(bpms: readonly number[], maxStretch: number, current?: number, limits: { min: number; max: number } = { min: 60, max: 200 }): TempoSuggestion | null {
  const tempos = bpms.filter((bpm) => Number.isFinite(bpm) && bpm > 0)
  if (tempos.length === 0 || !(maxStretch > 0)) return null
  const lo = Math.max(limits.min, Math.floor(Math.min(...tempos) * (1 - maxStretch)))
  const hi = Math.min(limits.max, Math.ceil(Math.max(...tempos) * (1 + maxStretch)))
  const judge = (target: number): TempoSuggestion => {
    let fits = 0
    let largestStretch = 0
    for (const bpm of tempos) {
      const stretch = Math.abs(stretchOf(bpm, target))
      if (stretch > maxStretch + 1e-9) continue
      fits++
      largestStretch = Math.max(largestStretch, stretch)
    }
    return { bpm: target, fits, total: tempos.length, largestStretch }
  }
  const better = (a: TempoSuggestion, b: TempoSuggestion): boolean => a.fits > b.fits || (a.fits === b.fits && a.largestStretch < b.largestStretch - 1e-9)
  let best: TempoSuggestion | null = null
  for (let target = lo; target <= hi; target++) {
    const candidate = judge(target)
    if (!best || better(candidate, best)) best = candidate
  }
  if (best && current !== undefined && Number.isFinite(current) && current > 0) {
    const mine = judge(current)
    // The human's tempo stands unless the suggestion fits more records, or the same records clearly better (a percent less stretch).
    if (mine.fits > best.fits || (mine.fits === best.fits && mine.largestStretch <= best.largestStretch + 0.01)) return mine
  }
  return best
}
