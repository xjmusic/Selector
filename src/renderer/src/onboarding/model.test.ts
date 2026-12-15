import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ONBOARDING, DEMO_ARTIST, type LibrarySnapshot, type MilestoneId, type OnboardingState, type Play, type SelectorRecord, type Transition } from '@shared/types'
import type { SessionSignal } from '../session/signals'
import type { FactsInput, TutorialFacts } from './facts'

// Whether a record is prepared is core's business and tested there; here a confirmed record with audio counts as prepared.
vi.mock('../state/recordView', () => ({
  statusOf: (record: SelectorRecord) => (!record.audio ? 'wanted' : record.prep.confirmed ? 'prepared' : 'acquired'),
}))

const { buildFacts } = await import('./facts')
const { currentStep, guideView, milestonesReached } = await import('./model')

// --- builders --------------------------------------------------------------------

let nextId = 0
function record(options: { own?: boolean; audio?: boolean; analysed?: boolean; prepared?: boolean; title?: string; failed?: boolean } = {}): SelectorRecord {
  const { own = true, audio = true, analysed = false, prepared = false } = options
  const id = `r${++nextId}`
  const importedAt = '2026-12-01T00:00:00.000Z'
  return {
    id,
    title: options.title ?? id,
    artists: own ? ['Someone'] : [DEMO_ARTIST],
    prep: { markers: [], confirmed: prepared },
    ...(audio ? { audio: { fileName: `${id}.wav`, importedAt } } : {}),
    ...(analysed || prepared ? { analysisKey: 'v1:x' } : {}),
    ...(options.failed ? { analysisError: { message: 'unreadable', audioImportedAt: importedAt } } : {}),
  } as unknown as SelectorRecord
}

function libraryOf(playlists: { name: string; records: SelectorRecord[] }[], loose: SelectorRecord[] = []): LibrarySnapshot {
  return {
    libraryDir: '/lib',
    records: [...playlists.flatMap((p) => p.records), ...loose],
    playlists: playlists.map((p, index) => ({ id: `p${index + 1}`, name: p.name, provider: 'local', recordIds: p.records.map((r) => r.id) }) as unknown as LibrarySnapshot['playlists'][number]),
  }
}

const idleSession: FactsInput['session'] = {
  status: 'idle',
  session: { status: 'idle', targetBpm: 126, plays: [], transitions: [], history: [], log: [] } as unknown as FactsInput['session']['session'],
  beat: 0,
  currentPlayId: null,
  lock: null,
  holds: {},
  targetBpm: 126,
}

function input(library: LibrarySnapshot, overrides: Partial<FactsInput> = {}): FactsInput {
  return {
    library,
    screen: 'library',
    queue: { active: true, done: 0, total: 0 },
    session: idleSession,
    prepare: { recordId: null, step: null },
    importing: false,
    demoCreating: false,
    ...overrides,
  }
}

/** A session with two plays: A (playing first), B joining on a transition from beat 64 to 96. */
function playingSession(library: LibrarySnapshot, a: SelectorRecord, b: SelectorRecord, beat: number, lockedFromBeat = 32): FactsInput['session'] {
  const plays = [
    { id: 'pa', recordId: a.id },
    { id: 'pb', recordId: b.id },
  ] as unknown as Play[]
  const transition = { id: 't1', fromPlayId: 'pa', toPlayId: 'pb', startMasterBeat: 64, endMasterBeat: 96, lowSwapMasterBeat: 80 } as unknown as Transition
  const current = beat >= 64 ? 'pb' : 'pa'
  return {
    status: 'playing',
    session: { status: 'playing', targetBpm: 126, plays, transitions: [transition], history: [a.id], log: [] } as unknown as FactsInput['session']['session'],
    beat,
    currentPlayId: current,
    lock:
      current === 'pa'
        ? {
            playId: 'pb',
            transitionId: 't1',
            locked: beat >= lockedFromBeat,
            choiceClosed: beat >= lockedFromBeat,
            lockMasterBeat: lockedFromBeat,
            startMasterBeat: 64,
            beatsUntilLock: Math.max(0, lockedFromBeat - beat),
            secondsUntilLock: 0,
            beatsUntilStart: 64 - beat,
            secondsUntilStart: 0,
          }
        : null,
    holds: {},
    targetBpm: 126,
  }
  void library
}

const onboarding = (completed: MilestoneId[] = [], extra: Partial<OnboardingState> = {}): OnboardingState => ({
  ...DEFAULT_ONBOARDING,
  welcomeSeen: true,
  completed: Object.fromEntries(completed.map((id) => [id, '2026-12-01T00:00:00.000Z'])),
  ...extra,
})

const none = new Set<SessionSignal>()
const ALL_REQUIRED: MilestoneId[] = ['imported', 'analysed', 'prepared1', 'prepared3', 'started', 'watched']

// --- milestones ------------------------------------------------------------------

describe('milestonesReached', () => {
  it('reports nothing for an empty library, and nothing required for the demo crate alone', () => {
    expect(milestonesReached(buildFacts(input(libraryOf([]))), none)).toEqual([])
    const demo = libraryOf([{ name: 'Demo Crate', records: [record({ own: false, prepared: true }), record({ own: false, prepared: true })] }])
    expect(milestonesReached(buildFacts(input(demo)), none)).toEqual([])
  })

  it('follows the own records: with audio, analysed, one prepared', () => {
    expect(milestonesReached(buildFacts(input(libraryOf([{ name: 'A', records: [record()] }]))), none)).toEqual(['imported'])
    expect(milestonesReached(buildFacts(input(libraryOf([{ name: 'A', records: [record({ analysed: true })] }]))), none)).toEqual(['imported', 'analysed'])
    expect(milestonesReached(buildFacts(input(libraryOf([{ name: 'A', records: [record({ prepared: true })] }]))), none)).toEqual(['imported', 'analysed', 'prepared1'])
  })

  it('wants three prepared in ONE playlist: 2 + 1 across two playlists is not enough', () => {
    const spread = libraryOf([
      { name: 'A', records: [record({ prepared: true }), record({ prepared: true })] },
      { name: 'B', records: [record({ prepared: true })] },
    ])
    expect(milestonesReached(buildFacts(input(spread)), none)).not.toContain('prepared3')
    const together = libraryOf([{ name: 'A', records: [record({ prepared: true }), record({ prepared: true }), record({ prepared: true })] }])
    expect(milestonesReached(buildFacts(input(together)), none)).toContain('prepared3')
  })

  it('counts a started session only on own music, and the first mix only once the incoming Prime Drop is reached', () => {
    const a = record({ prepared: true })
    const b = record({ prepared: true })
    const library = libraryOf([{ name: 'A', records: [a, b] }])
    const at = (beat: number): MilestoneId[] => milestonesReached(buildFacts(input(library, { session: playingSession(library, a, b, beat) })), none)
    expect(at(10)).toContain('started')
    expect(at(10)).not.toContain('watched')
    expect(at(95)).not.toContain('watched')
    expect(at(96)).toContain('watched')
    expect(at(96)).not.toContain('demoWatched')
  })

  it('records the same moment on the demo crate as demoWatched only', () => {
    const a = record({ own: false, prepared: true })
    const b = record({ own: false, prepared: true })
    const library = libraryOf([{ name: 'Demo Crate', records: [a, b] }])
    const reached = milestonesReached(buildFacts(input(library, { session: playingSession(library, a, b, 100) })), none)
    expect(reached).toEqual(['demoWatched'])
  })

  it('maps the live signals to the bonus milestones, only while playing', () => {
    const a = record({ prepared: true })
    const b = record({ prepared: true })
    const library = libraryOf([{ name: 'A', records: [a, b] }])
    const signals = new Set<SessionSignal>(['live-touch', 'plan-edit'])
    expect(milestonesReached(buildFacts(input(library)), signals)).not.toContain('touched')
    const playing = milestonesReached(buildFacts(input(library, { session: playingSession(library, a, b, 10) })), signals)
    expect(playing).toEqual(expect.arrayContaining(['touched', 'planEdited']))
  })
})

describe('currentStep', () => {
  it('is the first step whose milestone is missing, whatever else is there', () => {
    expect(currentStep({})).toBe(1)
    expect(currentStep({ imported: 't' })).toBe(2)
    expect(currentStep({ imported: 't', analysed: 't' })).toBe(2)
    expect(currentStep({ prepared3: 't', started: 't' })).toBe(1)
    expect(currentStep({ imported: 't', prepared1: 't', prepared3: 't' })).toBe(4)
    expect(currentStep(Object.fromEntries(ALL_REQUIRED.map((id) => [id, 't'])))).toBe('done')
  })
})

// --- the view ----------------------------------------------------------------------

describe('guideView', () => {
  const empty = libraryOf([])

  it('shows nothing while tips are hidden', () => {
    expect(guideView(onboarding([], { tipsHidden: true }), buildFacts(input(empty)))).toBeNull()
  })

  it('step 1 on the empty Library: a ring on the drop zone, which speaks for itself', () => {
    const view = guideView(onboarding(), buildFacts(input(empty)))
    expect(view).toMatchObject({ tone: 'step', step: 1, lead: 'Import your music.' })
    expect(view?.text).toContain('Three records are enough')
    expect(view?.coach).toEqual({ anchor: { kind: 'dom', selector: '[data-tutorial="library-dropzone"]' } })
  })

  it('on the wrong screen: "Next: …", a button to go there, and a ring on its rail item', () => {
    const view = guideView(onboarding(), buildFacts(input(empty, { screen: 'settings' })))
    expect(view?.lead).toBe('Next: import your music.')
    expect(view?.action).toEqual({ kind: 'go', label: 'Go to Library', screen: 'library' })
    expect(view?.coach).toEqual({ anchor: { kind: 'dom', selector: '[data-tutorial="rail-library"]' } })
  })

  it('step 2 while the analysis runs: counts, ring on the progress line, no callout', () => {
    const library = libraryOf([{ name: 'A', records: [record(), record()] }])
    const view = guideView(onboarding(['imported']), buildFacts(input(library, { queue: { active: true, done: 1, total: 5 } })))
    expect(view?.lead).toBe('Analysing your music…')
    expect(view?.text).toContain('1 of 5')
    expect(view?.coach).toEqual({ anchor: { kind: 'dom', selector: '[data-tutorial="library-analysis"]' } })
  })

  it('step 2 on the Library points at the Prepare button of the first analysed own record', () => {
    const waiting = record()
    const ready = record({ analysed: true })
    const library = libraryOf([{ name: 'A', records: [record({ own: false, prepared: true }), waiting, ready] }])
    const view = guideView(onboarding(['imported', 'analysed']), buildFacts(input(library)))
    expect(view?.lead).toBe('Prepare your first record.')
    expect(view?.coach?.anchor).toEqual({ kind: 'dom', selector: `[data-tutorial="library-prepare"][data-record-id="${ready.id}"]` })
  })

  it('step 2 elsewhere goes to Prepare on that record', () => {
    const ready = record({ analysed: true })
    const view = guideView(onboarding(['imported', 'analysed']), buildFacts(input(libraryOf([{ name: 'A', records: [ready] }]), { screen: 'perform' })))
    expect(view?.action).toEqual({ kind: 'go', label: 'Go to Prepare', screen: 'prepare', params: { recordId: ready.id } })
    expect(view?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="rail-prepare"]' })
  })

  it('on Prepare with an own record open, the bar follows its step strip', () => {
    const open = record({ analysed: true, title: 'Mine' })
    const library = libraryOf([{ name: 'A', records: [open] }])
    const facts = (step: 'grid' | 'prime' | 'breaks' | 'confirm'): TutorialFacts => buildFacts(input(library, { screen: 'prepare', prepare: { recordId: open.id, step } }))
    expect(guideView(onboarding(['imported', 'analysed']), facts('grid'))).toMatchObject({ lead: 'Record 1 of 3 · Check the grid.', coach: { anchor: { selector: '[data-tutorial="prepare-play"]' } } })
    expect(guideView(onboarding(['imported', 'analysed']), facts('prime'))?.coach).toMatchObject({ anchor: { selector: '[data-tutorial="prepare-detail"]' }, edge: 'top' })
    expect(guideView(onboarding(['imported', 'analysed']), facts('breaks'))?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="prepare-verdict"]' })
    expect(guideView(onboarding(['imported', 'analysed']), facts('confirm'))?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="prepare-confirm"]' })
  })

  it('a demo record open in Prepare is not "your first record": it offers one of theirs', () => {
    const demo = record({ own: false, prepared: true })
    const mine = record({ analysed: true })
    const library = libraryOf([{ name: 'A', records: [demo, mine] }])
    const view = guideView(onboarding(['imported', 'analysed']), buildFacts(input(library, { screen: 'prepare', prepare: { recordId: demo.id, step: 'done' } })))
    expect(view?.action).toMatchObject({ kind: 'go', screen: 'prepare', params: { recordId: mine.id } })
  })

  describe('step 3', () => {
    const done2 = onboarding(['imported', 'analysed', 'prepared1'])

    it('one prepared: "two more", with the reason; two prepared: "one more"', () => {
      const one = libraryOf([{ name: 'A', records: [record({ prepared: true }), record({ analysed: true }), record({ analysed: true })] }])
      expect(guideView(done2, buildFacts(input(one, { screen: 'prepare' })))).toMatchObject({ step: 3, lead: 'One down. Prepare two more.' })
      expect(guideView(done2, buildFacts(input(one, { screen: 'prepare' })))?.text).toContain('most recently played half')
      const two = libraryOf([{ name: 'A', records: [record({ prepared: true }), record({ prepared: true }), record({ analysed: true })] }])
      expect(guideView(done2, buildFacts(input(two, { screen: 'prepare' })))).toMatchObject({ lead: 'One more to go.' })
      expect(guideView(done2, buildFacts(input(two, { screen: 'prepare' })))?.text).toContain('ping-pong')
    })

    it('the second record in Prepare is "Record 2 of 3"', () => {
      const open = record({ analysed: true })
      const library = libraryOf([{ name: 'A', records: [record({ prepared: true }), open, record()] }])
      const view = guideView(done2, buildFacts(input(library, { screen: 'prepare', prepare: { recordId: open.id, step: 'prime' } })))
      expect(view?.lead).toBe('Record 2 of 3 · Mark your favourite part.')
      // Seen once already: a ring, no callout.
      expect(view?.coach).toEqual({ anchor: { kind: 'dom', selector: '[data-tutorial="prepare-detail"]' }, edge: 'top' })
      const grid = guideView(done2, buildFacts(input(library, { screen: 'prepare', prepare: { recordId: open.id, step: 'grid' } })))
      expect(grid?.text).toContain('Why three')
    })

    it('too few records imported: asks for more', () => {
      const library = libraryOf([{ name: 'A', records: [record({ prepared: true })] }])
      expect(guideView(done2, buildFacts(input(library)))?.lead).toBe('Import at least 2 more.')
    })

    it('three prepared but spread over playlists: one playlist, please', () => {
      const spread = libraryOf([
        { name: 'A', records: [record({ prepared: true }), record({ prepared: true })] },
        { name: 'B', records: [record({ prepared: true })] },
      ])
      expect(guideView(done2, buildFacts(input(spread)))?.lead).toBe('Put three prepared records in one playlist.')
    })
  })

  describe('steps 4 and 5', () => {
    const a = record({ prepared: true, title: 'Alpha' })
    const b = record({ prepared: true, title: 'Bravo' })
    const library = libraryOf([{ name: 'Friday', records: [a, b, record({ prepared: true })] }])
    const ready = onboarding(['imported', 'analysed', 'prepared1', 'prepared3'])
    const live = onboarding(['imported', 'analysed', 'prepared1', 'prepared3', 'started'])

    it('step 4 off Perform goes there with the playlist; on Perform it points at Start', () => {
      const off = guideView(ready, buildFacts(input(library)))
      expect(off?.action).toEqual({ kind: 'go', label: 'Go to Perform', screen: 'perform', params: { playlistId: 'p1' } })
      const on = guideView(ready, buildFacts(input(library, { screen: 'perform' })))
      expect(on).toMatchObject({ step: 4, lead: 'Press Start.', coach: { anchor: { selector: '[data-tutorial="perform-start"]' } } })
    })

    it('step 5 follows the live phases: before lock-in, locked in, the mix', () => {
      const at = (beat: number) => guideView(live, buildFacts(input(library, { screen: 'perform', session: playingSession(library, a, b, beat) })))
      expect(at(10)).toMatchObject({ step: 5, lead: "It's playing.", coach: { anchor: { selector: '[data-tutorial="perform-lock"]' } } })
      const locked = at(40)
      expect(locked?.lead).toBe('Locked in.')
      expect(locked?.text).toContain('“Bravo” joins in 24 beats')
      expect(locked?.coach).toEqual({ anchor: { kind: 'virtual', id: 'perform-join' } })
      expect(at(70)).toMatchObject({ lead: 'This is the mix.', coach: { anchor: { kind: 'virtual', id: 'perform-low-swap' } } })
    })

    it('step 5 says nothing about "lands exactly" for a transition re-timed for a late deck', () => {
      const session = playingSession(library, a, b, 70)
      session.session.transitions[0] = { ...session.session.transitions[0], delayed: { joinMasterBeat: 70, blendUntilMasterBeat: 96 } }
      expect(guideView(live, buildFacts(input(library, { screen: 'perform', session })))?.lead).toBe('The next record is joining late.')
    })

    it('step 5 after a Stop: start again', () => {
      const stopped = { ...idleSession, status: 'stopped' as const }
      expect(guideView(live, buildFacts(input(library, { screen: 'perform', session: stopped })))?.lead).toBe('Start again')
    })
  })

  describe('the demo detour', () => {
    const demoLibrary = libraryOf([{ name: 'Demo Crate', records: [record({ own: false, prepared: true }), record({ own: false, prepared: true })] }])

    it('before it is heard: go to Perform and press Start', () => {
      const off = guideView(onboarding(), buildFacts(input(demoLibrary)))
      expect(off).toMatchObject({ tone: 'demo', lead: 'The demo crate is ready.', action: { kind: 'go', screen: 'perform', params: { playlistId: 'p1' } } })
      const on = guideView(onboarding(), buildFacts(input(demoLibrary, { screen: 'perform' })))
      expect(on?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="perform-start"]' })
    })

    it('after it was heard: back to importing your own music', () => {
      const view = guideView(onboarding(['demoWatched']), buildFacts(input(demoLibrary)))
      expect(view).toMatchObject({ tone: 'step', step: 1, lead: 'That was six synthesized records.' })
      expect(view?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="library-import"]' })
    })
  })

  describe('after everything', () => {
    const a = record({ prepared: true })
    const b = record({ prepared: true })
    const library = libraryOf([{ name: 'A', records: [a, b] }])
    const playing = (screen: 'perform' | 'library' = 'perform') => buildFacts(input(library, { screen, session: playingSession(library, a, b, 100) }))

    it('the completion moment, with the two bonus prompts and a coach mark on the first undone one', () => {
      const view = guideView(onboarding(ALL_REQUIRED), playing())
      expect(view).toMatchObject({ tone: 'done', lead: "You've had the full XJ Selector experience.", bonus: { touched: false, planEdited: false }, action: { kind: 'celebrated' } })
      expect(view?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="perform-kill"]' })
      const touched = guideView(onboarding([...ALL_REQUIRED, 'touched']), playing())
      expect(touched?.coach?.anchor).toEqual({ kind: 'dom', selector: '[data-tutorial="perform-reroll"]' })
      expect(guideView(onboarding([...ALL_REQUIRED, 'touched', 'planEdited']), playing())?.coach).toBeUndefined()
    })

    it('points at a fade handle instead of Reroll while the next record is locked in (Reroll is disabled then)', () => {
      const locked = buildFacts(input(library, { screen: 'perform', session: playingSession(library, a, b, 40) }))
      expect(locked.session.phase).toBe('locked')
      expect(guideView(onboarding([...ALL_REQUIRED, 'touched']), locked)?.coach).toEqual({ anchor: { kind: 'virtual', id: 'perform-fade-handle' } })
    })

    it('goes quiet once celebrated, or once its time in this run is over', () => {
      const done = onboarding(ALL_REQUIRED, { completedAt: '2026-12-01T00:00:00.000Z' })
      expect(guideView({ ...done, celebratedAt: '2026-12-01T00:01:00.000Z' }, playing())).toBeNull()
      expect(guideView(done, playing(), { celebrationOver: true })).toBeNull()
    })

    it('quiet reference tips when the tips were switched back on after completion', () => {
      const reference = onboarding(ALL_REQUIRED, { completedAt: '2026-12-01T00:00:00.000Z', celebratedAt: '2026-12-01T00:01:00.000Z', tipsShownAgainAt: '2026-12-02T00:00:00.000Z' })
      expect(guideView(reference, playing('library'))).toMatchObject({ tone: 'reference', lead: 'Tip:', action: { kind: 'restart' } })
      expect(guideView(reference, buildFacts(input(library, { screen: 'settings' })))).toBeNull()
      expect(guideView(reference, playing())?.coach).toBeUndefined()
    })
  })
})
