import { describe, expect, it } from 'vitest'
import type { RecordId } from '@shared/types'
import { InvalidOverrideError, NoPlayableRecordsError, SELECTION_WEIGHTS, freshnessOf, selectNext, suggestTargetBpm, tempoExclusion } from './selection'
import type { SelectionInput } from './selection'
import {
  KICK_PATTERNS,
  buildRecord,
  libraryOf,
  makePlaylist,
  playOf,
  randInt,
  randomLibrary,
  seededRng,
  standardSpec,
} from './testing/fixtures'
import type { TestLibrary } from './testing/fixtures'

function inputFor(lib: TestLibrary, overrides: Partial<SelectionInput> = {}): SelectionInput {
  return {
    playlist: lib.playlist,
    records: lib.records,
    analyses: lib.analyses,
    history: [],
    mode: 'auto',
    recentExclusionRatio: 0.5,
    rng: seededRng(1),
    ...overrides,
  }
}

function outgoingPlay(lib: TestLibrary, recordId: RecordId) {
  const record = lib.records.find((r) => r.id === recordId)
  const analysis = lib.analyses.get(recordId)
  if (!record || !analysis) throw new Error('missing fixture')
  return playOf({ record, analysis }, 0)
}

describe('selection weights', () => {
  it('sum to 1', () => {
    const sum = Object.values(SELECTION_WEIGHTS).reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1, 12)
  })
})

describe('README 9b — first record at random', () => {
  it('draws uniformly from the playable collection', () => {
    const lib = randomLibrary(11, 8)
    const rng = seededRng(99)
    const counts = new Map<RecordId, number>()
    const draws = 8000
    for (let i = 0; i < draws; i++) {
      const decision = selectNext(inputFor(lib, { mode: 'first-random', rng }))
      expect(decision.mode).toBe('first-random')
      counts.set(decision.chosen, (counts.get(decision.chosen) ?? 0) + 1)
    }
    expect(counts.size).toBe(8)
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan((draws / 8) * 0.85)
      expect(count).toBeLessThan((draws / 8) * 1.15)
    }
  })

  it('treats any selection without an outgoing play as the first, and tolerates rng() === 1', () => {
    const lib = randomLibrary(12, 5)
    const decision = selectNext(inputFor(lib, { mode: 'auto', rng: () => 1 }))
    expect(decision.mode).toBe('first-random')
    expect(lib.playlist.recordIds).toContain(decision.chosen)
    expect(decision.candidates).toHaveLength(5)
  })
})

describe('eligibility', () => {
  it('only considers playable records and says why the rest are out', () => {
    const lib = randomLibrary(3, 6)
    lib.records[0] = { ...lib.records[0], audio: undefined }
    lib.records[1] = { ...lib.records[1], prep: { ...lib.records[1].prep, confirmed: false } }
    lib.analyses.delete('r2')
    lib.playlist.recordIds.push('ghost', 'r3')
    const decision = selectNext(inputFor(lib, { outgoing: outgoingPlay(lib, 'r3') }))
    expect(decision.excludedOther.map((e) => e.recordId).sort()).toEqual(['ghost', 'r0', 'r1', 'r2'])
    for (const e of decision.excludedOther) expect(e.reason.length).toBeGreaterThan(0)
    expect(['r4', 'r5']).toContain(decision.chosen)
    expect(decision.candidates.map((c) => c.recordId).sort()).toEqual(['r4', 'r5'])
  })

  it('throws a descriptive error when nothing is playable', () => {
    const lib = randomLibrary(3, 3)
    lib.analyses.clear()
    expect(() => selectNext(inputFor(lib))).toThrow(NoPlayableRecordsError)
    expect(() => selectNext(inputFor(lib, { playlist: makePlaylist('empty', []) }))).toThrow(/empty/)
  })

  it('accepts a lookup function as well as a map', () => {
    const lib = randomLibrary(3, 4)
    const decision = selectNext(inputFor(lib, { analyses: (id) => lib.analyses.get(id) ?? null }))
    expect(decision.candidates).toHaveLength(4)
  })
})

describe('README 9c — exclude the most recently played half', () => {
  it('excludes exactly floor(n * ratio) distinct most-recent records, over many random libraries', () => {
    const rng = seededRng(2024)
    for (let trial = 0; trial < 150; trial++) {
      const size = randInt(rng, 2, 14)
      const lib = randomLibrary(1000 + trial, size)
      const ids = lib.playlist.recordIds
      const ratio = [0, 0.25, 0.5, 0.75][randInt(rng, 0, 3)]
      const history: RecordId[] = []
      const historyLength = randInt(rng, 0, size * 2)
      for (let i = 0; i < historyLength; i++) history.push(ids[randInt(rng, 0, size - 1)])
      const outgoingId = ids[randInt(rng, 0, size - 1)]
      const decision = selectNext(inputFor(lib, { history, outgoing: outgoingPlay(lib, outgoingId), recentExclusionRatio: ratio, rng }))

      // reference: distinct ids, most recent first, with the playing record first of all
      const recent: RecordId[] = []
      for (const id of [outgoingId, ...[...history].reverse()]) if (!recent.includes(id)) recent.push(id)
      const quota = Math.max(1, Math.floor(size * ratio))
      const expected = recent.slice(0, Math.min(quota, recent.length))
      // n >= 2 and ratio < 1 means at least one candidate always remains: no relaxation
      expect(decision.excludedRecent).toEqual(expected)
      expect(decision.excludedRecent).toContain(outgoingId)
      expect(decision.excludedRecent).not.toContain(decision.chosen)
      const candidateIds = decision.candidates.map((c) => c.recordId)
      expect(candidateIds).toHaveLength(size - expected.length)
      for (const id of expected) expect(candidateIds).not.toContain(id)
      // auto mode takes the best total among the records not played this session yet (all of them, when every
      // candidate has been played); the table is sorted that way: not yet played first, best first within each
      expect(decision.chosen).toBe(decision.candidates[0].recordId)
      const played = new Set([outgoingId, ...history])
      for (let i = 1; i < decision.candidates.length; i++) {
        const [a, b] = [decision.candidates[i - 1], decision.candidates[i]]
        const tierA = played.has(a.recordId) ? 1 : 0
        const tierB = played.has(b.recordId) ? 1 : 0
        expect(tierA).toBeLessThanOrEqual(tierB)
        if (tierA === tierB) expect(a.total).toBeGreaterThanOrEqual(b.total)
      }
      for (const c of decision.candidates) {
        for (const v of [c.total, c.harmonic, c.lowPattern, c.energy, c.fit]) {
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(1)
        }
        expect(c.total).toBeCloseTo(
          SELECTION_WEIGHTS.harmonic * c.harmonic + SELECTION_WEIGHTS.lowPattern * c.lowPattern + SELECTION_WEIGHTS.energy * c.energy + SELECTION_WEIGHTS.fit * c.fit + SELECTION_WEIGHTS.freshness * c.freshness,
          9,
        )
      }
      expect(decision.rationale.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('relaxes the exclusion oldest-first when it would leave nothing, and says so', () => {
    const lib = randomLibrary(5, 4)
    const decision = selectNext(
      inputFor(lib, { history: ['r0', 'r1', 'r2'], outgoing: outgoingPlay(lib, 'r3'), recentExclusionRatio: 1 }),
    )
    expect(decision.chosen).toBe('r0')
    expect(decision.excludedRecent).toEqual(['r3', 'r2', 'r1'])
    expect(decision.rationale.join(' ')).toMatch(/relaxed/)
  })

  it('replays the only record of a one-record collection rather than stalling', () => {
    const lib = randomLibrary(5, 1)
    const decision = selectNext(inputFor(lib, { history: [], outgoing: outgoingPlay(lib, 'r0') }))
    expect(decision.chosen).toBe('r0')
    expect(decision.excludedRecent).toEqual([])
    expect(decision.rationale.join(' ')).toMatch(/played again/)
  })

  it('with two records always alternates', () => {
    const lib = randomLibrary(6, 2)
    expect(selectNext(inputFor(lib, { outgoing: outgoingPlay(lib, 'r0') })).chosen).toBe('r1')
    expect(selectNext(inputFor(lib, { history: ['r0'], outgoing: outgoingPlay(lib, 'r1') })).chosen).toBe('r0')
  })
})

describe('README 9d — scoring', () => {
  const out = buildRecord(standardSpec('out', { tonic: 9, mode: 'minor', lowBar: [...KICK_PATTERNS[2]] }))
  const twin = buildRecord(standardSpec('twin', { tonic: 9, mode: 'minor', lowBar: [...KICK_PATTERNS[2]] }))
  const clash = buildRecord(standardSpec('clash', { tonic: 3, mode: 'minor', lowBar: [...KICK_PATTERNS[2]] }))
  const offPattern = buildRecord(standardSpec('offPattern', { tonic: 9, mode: 'minor', lowBar: [...KICK_PATTERNS[3]] }))
  const shortRunway = buildRecord(
    standardSpec('short', {
      tonic: 9,
      mode: 'minor',
      lowBar: [...KICK_PATTERNS[2]],
      sections: [
        { kind: 'break', beats: 4 },
        { kind: 'drop', beats: 64, prime: true },
        { kind: 'break', beats: 32 },
        { kind: 'drop', beats: 64 },
        { kind: 'break', beats: 32 },
        { kind: 'drop', beats: 32 },
      ],
    }),
  )
  const lib = libraryOf([out, clash, offPattern, shortRunway, twin])
  const decision = selectNext(inputFor(lib, { outgoing: playOf(out, 0), recentExclusionRatio: 0 }))
  const scoreOf = (id: string) => {
    const found = decision.candidates.find((c) => c.recordId === id)
    if (!found) throw new Error(`no score for ${id}`)
    return found
  }

  it('picks the harmonically and rhythmically matching record', () => {
    expect(decision.mode).toBe('auto')
    expect(decision.chosen).toBe('twin')
    expect(decision.excludedRecent).toEqual(['out'])
  })

  it('penalises each criterion separately', () => {
    expect(scoreOf('clash').harmonic).toBeLessThan(scoreOf('twin').harmonic)
    expect(scoreOf('twin').harmonic).toBeGreaterThan(0.9)
    expect(scoreOf('offPattern').lowPattern).toBeLessThan(scoreOf('twin').lowPattern)
    expect(scoreOf('twin').lowPattern).toBeCloseTo(1, 6)
    expect(scoreOf('short').fit).toBeLessThan(scoreOf('twin').fit)
    expect(scoreOf('twin').energy).toBeCloseTo(1, 6)
    for (const c of decision.candidates) expect(c.notes.length).toBeGreaterThan(0)
  })

  it('explains the decision with a margin', () => {
    const text = decision.rationale.join(' ')
    expect(text).toContain('"Track twin"')
    expect(text).toMatch(/Margin over the runner-up/)
    expect(text).toMatch(/Excluded the record now playing \(0% of 5 rounds down to none\)/)
  })

  it('scores neutrally when the outgoing analysis is unavailable', () => {
    const analyses = new Map(lib.analyses)
    const d = selectNext(inputFor(lib, { outgoing: playOf(out, 0), analyses: (id) => (id === 'out' ? undefined : analyses.get(id)) }))
    expect(d.excludedOther.map((e) => e.recordId)).toEqual(['out'])
    for (const c of d.candidates) {
      expect(c.harmonic).toBe(0.5)
      expect(c.lowPattern).toBe(0)
    }
  })
})

describe('modes', () => {
  const lib = randomLibrary(77, 9)
  const outgoing = outgoingPlay(lib, 'r0')
  const auto = selectNext(inputFor(lib, { outgoing, recentExclusionRatio: 0 }))

  it('reroll walks down the ranking, skipping earlier picks', () => {
    const avoid: RecordId[] = []
    let previous = auto
    for (let i = 1; i < auto.candidates.length; i++) {
      avoid.push(previous.chosen)
      const next = selectNext(inputFor(lib, { outgoing, recentExclusionRatio: 0, mode: 'reroll', avoid: [...avoid] }))
      expect(next.mode).toBe('reroll')
      expect(avoid).not.toContain(next.chosen)
      expect(next.chosen).toBe(auto.candidates[i].recordId)
      previous = next
    }
  })

  it('reroll falls back to a weighted draw once everything was offered, never repeating the last pick', () => {
    const avoid = auto.candidates.map((c) => c.recordId)
    const rng = seededRng(5)
    const seen = new Set<RecordId>()
    for (let i = 0; i < 300; i++) {
      const next = selectNext(inputFor(lib, { outgoing, recentExclusionRatio: 0, mode: 'reroll', avoid, rng }))
      expect(next.chosen).not.toBe(avoid[avoid.length - 1])
      expect(next.chosen).not.toBe('r0')
      seen.add(next.chosen)
    }
    expect(seen.size).toBeGreaterThan(3)
  })

  it('manual override uses the forced record but still shows the machine choice', () => {
    const forced = auto.candidates[auto.candidates.length - 1].recordId
    const d = selectNext(inputFor(lib, { outgoing, recentExclusionRatio: 0, mode: 'manual', forced }))
    expect(d.mode).toBe('manual')
    expect(d.chosen).toBe(forced)
    expect(d.candidates.map((c) => c.recordId)).toEqual(auto.candidates.map((c) => c.recordId))
    expect(d.rationale.join(' ')).toContain('The machine would have chosen')
  })

  it('manual override may reach past the recency exclusion and outside the playlist', () => {
    const d = selectNext(inputFor(lib, { outgoing, history: ['r1', 'r2', 'r3'], mode: 'manual', forced: 'r3' }))
    expect(d.excludedRecent).toContain('r3')
    expect(d.chosen).toBe('r3')
    expect(d.candidates.some((c) => c.recordId === 'r3')).toBe(true)

    const small = { ...lib, playlist: makePlaylist('small', ['r0', 'r1', 'r2']) }
    const outside = selectNext(inputFor(small, { outgoing, mode: 'manual', forced: 'r8' }))
    expect(outside.chosen).toBe('r8')
    expect(outside.playlistId).toBe('small')
    expect(outside.rationale.join(' ')).toMatch(/not in playlist/)
  })

  it('manual override refuses unplayable or unknown records', () => {
    const broken = { ...lib, analyses: new Map(lib.analyses) }
    broken.analyses.delete('r4')
    expect(() => selectNext(inputFor(broken, { outgoing, mode: 'manual', forced: 'r4' }))).toThrow(InvalidOverrideError)
    expect(() => selectNext(inputFor(lib, { outgoing, mode: 'manual', forced: 'nope' }))).toThrow(InvalidOverrideError)
  })

  it('playlist-switch behaves like auto against the new playlist', () => {
    const other = { ...lib, playlist: makePlaylist('other', ['r5', 'r6', 'r7']) }
    const d = selectNext(inputFor(other, { outgoing, mode: 'playlist-switch' }))
    expect(d.mode).toBe('playlist-switch')
    expect(d.playlistId).toBe('other')
    expect(['r5', 'r6', 'r7']).toContain(d.chosen)
    expect(d.chosen).toBe(d.candidates[0].recordId)
    expect(d.excludedRecent).toEqual([])
  })
})

describe('freshness — rotating through the whole collection', () => {
  it('scores 1 for a record never played and climbs from 0 as a played record ages out of the exclusion', () => {
    // 8 playable records, the 4 most recent excluded: the scale runs from 4 plays ago to a full turn of 8
    expect(freshnessOf(undefined, 8, 4).value).toBe(1)
    expect(freshnessOf(0, 8, 4).value).toBe(0)
    expect(freshnessOf(4, 8, 4).value).toBe(0)
    expect(freshnessOf(5, 8, 4).value).toBe(0.25)
    expect(freshnessOf(7, 8, 4).value).toBe(0.75)
    expect(freshnessOf(8, 8, 4).value).toBe(1)
    expect(freshnessOf(500, 8, 4).value).toBe(1)
    expect(freshnessOf(4, 8, 0).value).toBe(0.5)
    expect(freshnessOf(4, 4, 4).value).toBe(0)
    expect(freshnessOf(undefined, 8, 4).note).toMatch(/not played yet/)
    expect(freshnessOf(5, 8, 4).note).toMatch(/last played 5 records ago/)
    expect(freshnessOf(0, 8, 4).note).toMatch(/playing now/)
  })

  it('appears in every candidate row and breaks a tie in favour of the record played longer ago', () => {
    // identical twins: the only thing that can tell them apart is how recently each was played
    const twins = ['a', 'b', 'c', 'd', 'e'].map((id) => buildRecord(standardSpec(id)))
    const lib = libraryOf(twins)
    const decision = selectNext(inputFor(lib, { history: ['c', 'd', 'b'], outgoing: outgoingPlay(lib, 'a') }))
    // 5 records, 2 excluded (a, b); d then c are the played candidates, e was never played
    expect(decision.excludedRecent).toEqual(['a', 'b'])
    expect(decision.candidates.map((c) => c.recordId)).toEqual(['e', 'c', 'd'])
    expect(decision.candidates.map((c) => c.freshness)).toEqual([1, 1 / 3, 0])
    expect(decision.chosen).toBe('e')
    expect(decision.rationale.join(' ')).toMatch(/freshness 1\.00/)
    // without history every candidate is equally fresh and playlist order decides, as before
    const cold = selectNext(inputFor(lib, { outgoing: outgoingPlay(lib, 'a') }))
    expect(cold.candidates.map((c) => c.freshness)).toEqual([1, 1, 1, 1])
    expect(cold.chosen).toBe('b')
  })

  it.each([3, 7, 11, 15, 40])('plays every record of a %i-record collection within 200 plays', (size) => {
    const TOP_FEW = 3
    for (const seed of [1, 2, 3, 4]) {
      const lib = randomLibrary(seed * 100 + size, size)
      const ids = lib.records.map((r) => r.id)
      const rng = seededRng(seed)
      const history: RecordId[] = []
      const playCount = new Map<RecordId, number>()
      let harmonicChosen = 0
      let harmonicPool = 0
      let scored = 0
      let betterTotal = 0
      let current = selectNext(inputFor(lib, { mode: 'first-random', rng })).chosen
      playCount.set(current, 1)
      for (let play = 1; play < 200; play++) {
        const decision = selectNext(inputFor(lib, { history, outgoing: outgoingPlay(lib, current), rng }))

        // README 9c, checked against an independent reference: never one of the most recently played half
        const recent: RecordId[] = []
        for (const id of [current, ...[...history].reverse()]) if (!recent.includes(id)) recent.push(id)
        const forbidden = recent.slice(0, Math.max(1, Math.floor(size * 0.5)))
        expect(forbidden).not.toContain(decision.chosen)
        expect(decision.excludedRecent).toEqual(forbidden)

        // the choice is the best total, and rotation is bounded: a fresher record is only ever preferred
        // over a better-sounding one when the difference in sound is smaller than the freshness weight
        expect(decision.chosen).toBe(decision.candidates[0].recordId)
        const quality = (c: (typeof decision.candidates)[number]): number => c.total - SELECTION_WEIGHTS.freshness * c.freshness
        const chosen = decision.candidates[0]
        // Records already played this session wait while any has not been; the soft rotation bound holds among the rest.
        const heard = new Set([current, ...history])
        const peers = decision.candidates.filter((c) => heard.has(c.recordId) === heard.has(chosen.recordId))
        const better = peers.filter((c) => quality(c) > quality(chosen) + 1e-12).length
        const bestQuality = Math.max(...peers.map(quality))
        expect(bestQuality - quality(chosen)).toBeLessThanOrEqual(SELECTION_WEIGHTS.freshness + 1e-12)
        betterTotal += better
        if (decision.candidates.length > 1) {
          harmonicChosen += chosen.harmonic
          harmonicPool += decision.candidates.reduce((sum, c) => sum + c.harmonic, 0) / decision.candidates.length
          scored++
        }

        history.push(current)
        current = decision.chosen
        playCount.set(current, (playCount.get(current) ?? 0) + 1)
      }
      expect([...playCount.keys()].sort()).toEqual([...ids].sort())
      // nobody is starved: with 200 plays every record comes round again and again
      const fair = 200 / size
for (const id of ids) expect(playCount.get(id) ?? 0).toBeGreaterThanOrEqual(Math.max(1, Math.floor(fair / 3)))
      // ...and on average it is one of the few best-sounding candidates
      expect(betterTotal / 199).toBeLessThan(TOP_FEW)
      // harmony still drives the choice wherever there is a choice to make
      if (scored > 0 && size >= 7) expect(harmonicChosen / scored).toBeGreaterThan(harmonicPool / scored + 0.02)
    }
  })
})

describe('tempo (README 9a)', () => {
  it('says when a record is too far from the session tempo, and when half or double time would fit', () => {
    expect(tempoExclusion(124, 126, 0.1)).toBeUndefined()
    expect(tempoExclusion(174, 126, 0.1)).toMatch(/174 BPM would be stretched −27\.6% to 126, beyond the ±10% limit\./)
    expect(tempoExclusion(174, 90, 0.1)).toMatch(/half time \(87\)/)
    expect(tempoExclusion(64, 126, 0.1)).toMatch(/double time \(128\)/)
    expect(tempoExclusion(174, 126, undefined)).toBeUndefined()
  })

  it('suggests the whole BPM that fits the most records and stretches the furthest least', () => {
    expect(suggestTargetBpm([118, 122, 130], 0.1)?.bpm).toBe(124)
    const mixed = suggestTargetBpm([124, 122, 128, 174], 0.1)
    expect(mixed).toMatchObject({ fits: 3, total: 4 })
    expect(mixed?.bpm).toBe(125)
    // A tempo the human set stands when it does as well.
    expect(suggestTargetBpm([118, 122, 130], 0.1, 124.5)?.bpm).toBe(124.5)
    expect(suggestTargetBpm([118, 122, 130], 0.1, 140)?.bpm).toBe(124)
    expect(suggestTargetBpm([], 0.1)).toBeNull()
  })
})

describe('selection keeps to records that stretch to the session tempo', () => {
  const lib = libraryOf([
    buildRecord(standardSpec('house', { bpm: 124 })),
    buildRecord(standardSpec('deep', { bpm: 122 })),
    buildRecord(standardSpec('dnb', { bpm: 174, title: 'Amen Pressure' })),
  ])

  it('leaves a record beyond the stretch limit out of automatic picks, and logs why', () => {
    const outgoing = outgoingPlay(lib, 'house')
    for (let seed = 1; seed < 20; seed++) {
      const decision = selectNext(inputFor(lib, { outgoing, mode: 'reroll', rng: seededRng(seed), targetBpm: 126, maxStretch: 0.1, recentExclusionRatio: 0 }))
      expect(decision.chosen).not.toBe('dnb')
      expect(decision.excludedOther.find((e) => e.recordId === 'dnb')?.reason).toMatch(/beyond the ±10% limit/)
      expect(decision.rationale.join(' ')).toMatch(/Left out for tempo .*"Amen Pressure"/)
    }
    const first = selectNext(inputFor(lib, { mode: 'first-random', rng: () => 0.99, targetBpm: 126, maxStretch: 0.1 }))
    expect(first.chosen).not.toBe('dnb')
  })

  it('still plays it when a human asks for it, and says it is stretched far', () => {
    const decision = selectNext(inputFor(lib, { outgoing: outgoingPlay(lib, 'house'), mode: 'manual', forced: 'dnb', targetBpm: 126, maxStretch: 0.1 }))
    expect(decision.chosen).toBe('dnb')
    expect(decision.rationale.join(' ')).toMatch(/further from the session tempo than the machine would go/)
  })

  it('notes each candidate’s stretch, and refuses honestly when nothing is near the tempo', () => {
    const decision = selectNext(inputFor(lib, { outgoing: outgoingPlay(lib, 'house'), targetBpm: 126, maxStretch: 0.1 }))
    expect(decision.candidates[0].notes.join(' ')).toMatch(/stretched \+/)
    expect(() => selectNext(inputFor(lib, { mode: 'first-random', targetBpm: 160, maxStretch: 0.05 }))).toThrow(/too far from 160 BPM/)
  })
})

describe('first-time-user fixes: the opener and repeats', () => {
  const crate = (): TestLibrary => {
    const records = [
      buildRecord({ ...standardSpec('heard-near'), bpm: 127 }),
      buildRecord({ ...standardSpec('heard-far'), bpm: 140 }),
      buildRecord({ ...standardSpec('quick-near'), bpm: 128 }),
      buildRecord({ ...standardSpec('quick-far'), bpm: 117 }),
    ]
    for (const built of records) if (built.record.id.startsWith('quick')) built.record.prep.quick = true
    return libraryOf(records)
  }

  it('opens at random, but only on records checked by ear and near their own tempo when there are any', () => {
    const lib = crate()
    const rng = seededRng(5)
    const seen = new Set<RecordId>()
    for (let i = 0; i < 200; i++) {
      const decision = selectNext(inputFor(lib, { mode: 'first-random', rng, targetBpm: 128, maxStretch: 0.1 }))
      seen.add(decision.chosen)
      expect(decision.rationale.join(' ')).toMatch(/checked by ear and within ±6% of their own tempo/)
    }
    expect([...seen]).toEqual(['heard-near'])
  })

  it('falls back to every candidate when no record is both heard and near the tempo', () => {
    const lib = crate()
    for (const record of lib.records) record.prep.quick = true
    const rng = seededRng(6)
    const seen = new Set<RecordId>()
    for (let i = 0; i < 200; i++) seen.add(selectNext(inputFor(lib, { mode: 'first-random', rng, targetBpm: 128, maxStretch: 0.1 })).chosen)
    // all unheard: the ones near the tempo
    expect([...seen].sort()).toEqual(['heard-near', 'quick-near'])
  })

  it('does not bring back a record already played while one has not been, even on a reroll', () => {
    const lib = libraryOf(['a', 'b', 'c', 'd'].map((id) => buildRecord(standardSpec(id))))
    // a opened, b played, c is playing: a has left the exclusion (2 of 4) but d has not been played at all
    const auto = selectNext(inputFor(lib, { history: ['a', 'b'], outgoing: outgoingPlay(lib, 'c') }))
    expect(auto.chosen).toBe('d')
    const reroll = selectNext(inputFor(lib, { history: ['a', 'b'], outgoing: outgoingPlay(lib, 'c'), mode: 'reroll', avoid: [] }))
    expect(reroll.chosen).toBe('d')
    expect(reroll.rationale.join(' ')).toMatch(/1 record already played this session comes after the 1 record not played yet/)
  })

  it('words a partly filled exclusion so it does not read like a miscount', () => {
    const lib = libraryOf(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map((id) => buildRecord(standardSpec(id))))
    const decision = selectNext(inputFor(lib, { history: ['a', 'b'], outgoing: outgoingPlay(lib, 'c') }))
    expect(decision.rationale.join(' ')).toMatch(/Excluded the 3 records played so far \(up to 5: 50% of 11\)/)
  })
})
