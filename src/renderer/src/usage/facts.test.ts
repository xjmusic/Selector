import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Transition } from '@shared/types'
import { MILESTONE_IDS } from '@shared/types'
import { USAGE_EVENTS, USAGE_SCREENS, isUsageEvent, screenEvent, type UsageEvent } from '@shared/usage'
import { STEP_MILESTONES } from '../onboarding/model'
import { isKeyOrMousePress, questionDue, screenShown, sessionEvents, transitionHeard, type SessionGlimpse } from './facts'
import { reportTutorialMilestones, reportUsage, resetTutorialReports, tutorialEventOf } from './report'

const transition = (id: string, toPlayId: string, start: number, end: number): Transition => ({ id, toPlayId, fromPlayId: 'from', startMasterBeat: start, endMasterBeat: end }) as unknown as Transition

const view = (status: SessionGlimpse['status'], beat = 0, currentPlayId: string | null = null, transitions: Transition[] = []): SessionGlimpse =>
  ({ status, beat, currentPlayId, session: { transitions } }) as SessionGlimpse

describe('the screen that is up', () => {
  it('is the welcome while its pages are open, whatever is under them, and the rail\'s screen otherwise', () => {
    expect(screenShown(true, 'library')).toBe('welcome')
    expect(screenShown(true, 'perform')).toBe('welcome')
    for (const screen of ['library', 'prepare', 'perform', 'connections', 'settings'] as const) expect(screenShown(false, screen)).toBe(screen)
  })

  it('has an event for every screen', () => {
    for (const screen of USAGE_SCREENS) expect(isUsageEvent(screenEvent(screen))).toBe(true)
  })
})

describe('what a change of the session means', () => {
  it('a set starts when the session begins to play, not while it is being prepared', () => {
    const counted = new Set<string>()
    expect(sessionEvents(view('idle'), view('preparing'), counted)).toEqual([])
    expect(sessionEvents(view('preparing'), view('playing'), counted)).toEqual(['set-started'])
    expect(sessionEvents(view('playing'), view('playing', 1), counted)).toEqual([])
  })

  it('a set is over when the session stops playing, however that came about', () => {
    const counted = new Set<string>()
    for (const status of ['stopped', 'error', 'preparing', 'idle'] as const) expect(sessionEvents(view('playing'), view(status), counted)).toEqual(['set-ended'])
    // A start that never played is no set.
    expect(sessionEvents(view('preparing'), view('error'), counted)).toEqual([])
    expect(sessionEvents(view('preparing'), view('stopped'), counted)).toEqual([])
  })

  it('a transition has played when the record it brought in is playing and its end has been reached: the tutorial\'s rule', () => {
    const transitions = [transition('t1', 'b', 64, 96)]
    // The first record of a set comes in by no transition.
    expect(transitionHeard(view('playing', 200, 'a', transitions))).toBeNull()
    // The incoming record is current from the transition's start; the mix is not through yet.
    expect(transitionHeard(view('playing', 64, 'b', transitions))).toBeNull()
    expect(transitionHeard(view('playing', 95, 'b', transitions))).toBeNull()
    expect(transitionHeard(view('playing', 96, 'b', transitions))).toBe('t1')
    // Only while playing: a stopped session's last view proves nothing.
    expect(transitionHeard(view('stopped', 120, 'b', transitions))).toBeNull()
  })

  it('each transition of a set is told once, and the next set counts its own', () => {
    const counted = new Set<string>()
    const transitions = [transition('t1', 'b', 64, 96), transition('t2', 'c', 160, 192)]
    const told: UsageEvent[] = []
    let previous = view('preparing')
    const step = (next: SessionGlimpse): void => {
      told.push(...sessionEvents(previous, next, counted))
      previous = next
    }
    step(view('playing', 0, 'a', transitions))
    for (let beat = 1; beat <= 200; beat++) step(view('playing', beat, beat < 64 ? 'a' : beat < 160 ? 'b' : 'c', transitions))
    step(view('stopped', 200, 'c', transitions))
    expect(told).toEqual(['set-started', 'transition-played', 'transition-played', 'set-ended'])

    // The next set: the planner numbers its transitions afresh, and the same ids count again.
    told.length = 0
    step(view('preparing'))
    step(view('playing', 0, 'a', transitions))
    step(view('playing', 96, 'b', transitions))
    step(view('error', 96, 'b', transitions))
    expect(told).toEqual(['set-started', 'transition-played', 'set-ended'])
  })

  it('a set that starts with its first transition already heard through tells both, the start first', () => {
    const counted = new Set<string>()
    expect(sessionEvents(view('preparing'), view('playing', 100, 'b', [transition('t1', 'b', 64, 96)]), counted)).toEqual(['set-started', 'transition-played'])
  })
})

describe('the first key or click', () => {
  it('is a key or a mouse button pressed by a person', () => {
    expect(isKeyOrMousePress({ type: 'keydown', isTrusted: true })).toBe(true)
    expect(isKeyOrMousePress({ type: 'pointerdown', isTrusted: true, pointerType: 'mouse' })).toBe(true)
  })

  it('is not a touch or a pen, which are no keyboard and mouse, and not a press made by a script', () => {
    expect(isKeyOrMousePress({ type: 'pointerdown', isTrusted: true, pointerType: 'touch' })).toBe(false)
    expect(isKeyOrMousePress({ type: 'pointerdown', isTrusted: true, pointerType: 'pen' })).toBe(false)
    expect(isKeyOrMousePress({ type: 'pointerdown', isTrusted: true })).toBe(false)
    expect(isKeyOrMousePress({ type: 'keydown', isTrusted: false })).toBe(false)
    expect(isKeyOrMousePress({ type: 'pointerdown', isTrusted: false, pointerType: 'mouse' })).toBe(false)
    expect(isKeyOrMousePress({ type: 'pointermove', isTrusted: true, pointerType: 'mouse' })).toBe(false)
  })
})

describe('when the question is asked', () => {
  const ready = {
    privacy: { available: true, needsConsent: true },
    dismissed: false,
    libraryReady: true,
    onboardingKnown: true,
    welcomeOpen: false,
    sessionStatus: 'idle',
  }

  it('once the main window is in use: the library is open and the welcome pages are done', () => {
    expect(questionDue(ready)).toBe(true)
    expect(questionDue({ ...ready, sessionStatus: 'stopped' })).toBe(true)
    expect(questionDue({ ...ready, sessionStatus: 'error' })).toBe(true)
    expect(questionDue({ ...ready, libraryReady: false })).toBe(false)
    expect(questionDue({ ...ready, onboardingKnown: false })).toBe(false)
    expect(questionDue({ ...ready, welcomeOpen: true })).toBe(false)
  })

  it('never during a set, or while one is being started', () => {
    expect(questionDue({ ...ready, sessionStatus: 'playing' })).toBe(false)
    expect(questionDue({ ...ready, sessionStatus: 'preparing' })).toBe(false)
  })

  it('only while there is no answer, and not again in a run in which it was closed', () => {
    expect(questionDue({ ...ready, privacy: { available: true, needsConsent: false } })).toBe(false)
    expect(questionDue({ ...ready, dismissed: true })).toBe(false)
  })

  it('never in a build that reports nothing, and never before the state is known', () => {
    expect(questionDue({ ...ready, privacy: { available: false, needsConsent: false } })).toBe(false)
    // Whatever such a build were to say about consent, it has nobody to ask for.
    expect(questionDue({ ...ready, privacy: { available: false, needsConsent: true } })).toBe(false)
    expect(questionDue({ ...ready, privacy: null })).toBe(false)
  })
})

describe('telling the main process', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetTutorialReports()
  })

  const bridge = (record: (event: UsageEvent) => Promise<void>): void => void vi.stubGlobal('window', { selector: { usage: { record } } })

  it('does nothing, and throws nothing, where there is no window or no bridge', () => {
    expect(() => reportUsage('reroll')).not.toThrow()
    vi.stubGlobal('window', {})
    expect(() => reportUsage('reroll')).not.toThrow()
  })

  it('sends the name and nothing else, and swallows a refusal', async () => {
    const calls: unknown[][] = []
    bridge((...args) => {
      calls.push(args)
      return Promise.reject(new Error('refused'))
    })
    reportUsage('manual-pick')
    await Promise.resolve()
    expect(calls).toEqual([['manual-pick']])
  })

  it('never lets a broken bridge reach the caller', () => {
    bridge(() => {
      throw new Error('no bridge today')
    })
    expect(() => reportUsage('reroll')).not.toThrow()
  })

  it('maps the tutorial\'s five steps, in the tutorial\'s own order, and nothing else', () => {
    expect(STEP_MILESTONES.map(tutorialEventOf)).toEqual([
      'tutorial-music-imported',
      'tutorial-record-prepared',
      'tutorial-three-prepared',
      'tutorial-set-started',
      'tutorial-first-transition',
    ])
    const others = MILESTONE_IDS.filter((id) => !STEP_MILESTONES.includes(id))
    expect(others.length).toBeGreaterThan(0)
    for (const id of others) expect(tutorialEventOf(id), id).toBeUndefined()
    // Every tutorial event there is belongs to a step.
    expect(USAGE_EVENTS.filter((event) => event.startsWith('tutorial-')).sort()).toEqual(STEP_MILESTONES.map(tutorialEventOf).sort())
  })

  it('tells each step once a run, however many times the tutorial looks', async () => {
    const told: UsageEvent[] = []
    bridge(async (event) => void told.push(event))
    reportTutorialMilestones(['imported', 'analysed'])
    reportTutorialMilestones(['imported', 'analysed', 'prepared1'])
    reportTutorialMilestones(['imported', 'analysed', 'prepared1', 'touched', 'demoWatched'])
    expect(told).toEqual(['tutorial-music-imported', 'tutorial-record-prepared'])
  })
})
