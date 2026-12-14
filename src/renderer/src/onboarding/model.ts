/**
 * The tutorial as a pure function of state: which milestones the facts show,
 * which step the user is on, and what the guide bar and the one coach mark say.
 * Nothing here is ever advanced by a click on the tutorial itself.
 *
 * Steps shown to the user, "n of 5" (analysis is a sub-state of step 2):
 *   1 Import your music · 2 Prepare your first record · 3 Prepare two more ·
 *   4 Start a session · 5 Watch the first mix
 * then a short completion moment with two bonus prompts (a live touch, a plan edit).
 */
import { REQUIRED_MILESTONES, type MilestoneId, type OnboardingState, type RecordId } from '@shared/types'
import { PREPARE_STEP_TITLE, type PrepareStepId } from '../prepare/prepareSteps'
import type { SessionSignal } from '../session/signals'
import type { NavParams, Screen } from '../state/nav'
import { COPY } from './copy'
import type { TutorialFacts } from './facts'

export type StepNumber = 1 | 2 | 3 | 4 | 5
export const STEP_COUNT = 5
/** The milestone that ends each step. */
export const STEP_MILESTONES: readonly MilestoneId[] = ['imported', 'prepared1', 'prepared3', 'started', 'watched']

/** Milestones the facts show right now (plus the live signals heard while playing). */
export function milestonesReached(facts: TutorialFacts, signals: ReadonlySet<SessionSignal>): MilestoneId[] {
  const reached: MilestoneId[] = []
  if (facts.ownWithAudio > 0) reached.push('imported')
  if (facts.ownAnalysed > 0) reached.push('analysed')
  if (facts.ownPrepared > 0) reached.push('prepared1')
  if (facts.bestPlaylist && facts.bestPlaylist.prepared >= 3) reached.push('prepared3')
  const { session } = facts
  if (session.status === 'playing') {
    if (session.own === true) reached.push('started')
    if (session.heardJoin) reached.push(session.own === true ? 'watched' : 'demoWatched')
    if (signals.has('live-touch')) reached.push('touched')
    if (signals.has('plan-edit')) reached.push('planEdited')
  }
  return reached
}

export function currentStep(completed: OnboardingState['completed']): StepNumber | 'done' {
  const index = STEP_MILESTONES.findIndex((id) => completed[id] === undefined)
  return index < 0 ? 'done' : ((index + 1) as StepNumber)
}

export const allRequiredDone = (completed: OnboardingState['completed']): boolean => REQUIRED_MILESTONES.every((id) => completed[id] !== undefined)

// --- the view --------------------------------------------------------------------

export type Side = 'top' | 'bottom' | 'left' | 'right'

/** Controls drawn inside the Perform timeline canvas; Timeline.tsx supplies their rectangles. */
export type VirtualAnchorId = 'perform-join' | 'perform-low-swap' | 'perform-lock-tag' | 'perform-fade-handle'

export type AnchorRef = { kind: 'dom'; selector: string } | { kind: 'virtual'; id: VirtualAnchorId }

export interface Coach {
  anchor: AnchorRef
  /** Absent: a ring only, the bar says it all. */
  callout?: { text: string; side: Side }
  /** Ring only the top edge of the anchor (the marker lane of the waveform), so the waveform is not boxed in. */
  edge?: 'top'
}

export type GuideAction =
  | { kind: 'go'; label: string; screen: Screen; params?: NavParams }
  | { kind: 'celebrated'; label: string }
  | { kind: 'restart'; label: string }

export interface GuideView {
  /** 'step': the tutorial; 'demo': the demo-crate detour; 'done': the completion moment; 'reference': quiet tips after it. */
  tone: 'step' | 'demo' | 'done' | 'reference'
  step?: StepNumber
  lead: string
  text: string
  action?: GuideAction
  coach?: Coach
  bonus?: { touched: boolean; planEdited: boolean }
  /** Identity of what is being asked, so the bar can mark a change and a collapsed callout stays collapsed. */
  key: string
}

export const dom = (anchor: string): AnchorRef => ({ kind: 'dom', selector: `[data-tutorial="${anchor}"]` })
const virtual = (id: VirtualAnchorId): AnchorRef => ({ kind: 'virtual', id })
/** The Prepare button of one row of the Library table. */
export const libraryPrepareAnchor = (recordId: RecordId): AnchorRef => ({ kind: 'dom', selector: `[data-tutorial="library-prepare"][data-record-id=${JSON.stringify(recordId)}]` })

const ACTION_LABEL: Partial<Record<Screen, string>> = { library: COPY.actions.library, prepare: COPY.actions.prepare, perform: COPY.actions.perform }

/** "Go there" when the next thing to do lives on another screen: the button, and a ring on the rail item. */
function goTo(screen: Screen, params?: NavParams): { action: GuideAction; coach: Coach } {
  return { action: { kind: 'go', label: ACTION_LABEL[screen] ?? 'Go there', screen, ...(params ? { params } : {}) }, coach: { anchor: dom(`rail-${screen}`) } }
}

export interface GuideOptions {
  /** The completion moment has had its time in this run (Done, 8 s after both bonuses, or a new app start). */
  celebrationOver?: boolean
}

/**
 * What the guide shows now, or null for nothing at all. `completed` should
 * already include what `milestonesReached` reports, so the bar moves on the
 * moment the user does the thing, not when the write comes back.
 */
export function guideView(onboarding: OnboardingState, facts: TutorialFacts, options: GuideOptions = {}): GuideView | null {
  if (onboarding.tipsHidden) return null
  const { completed } = onboarding
  const complete = onboarding.completedAt !== undefined || allRequiredDone(completed)
  if (complete) {
    if (onboarding.completedAt && onboarding.tipsShownAgainAt && onboarding.tipsShownAgainAt > onboarding.completedAt) return referenceView(facts, completed)
    if (onboarding.celebratedAt || options.celebrationOver) return null
    return doneView(facts, completed)
  }
  const step = currentStep(completed)
  if (step === 'done') return null
  switch (step) {
    case 1:
      return step1(facts, completed)
    case 2:
      return step2(facts)
    case 3:
      return step3(facts)
    case 4:
      return step4(facts)
    case 5:
      return step5(facts)
  }
}

function step1(facts: TutorialFacts, completed: OnboardingState['completed']): GuideView {
  const base = { tone: 'step' as const, step: 1 as const }
  if (facts.importing) return { ...base, lead: COPY.step1.importingLead, text: COPY.step1.importingText, key: '1:importing' }

  // The demo crate: a detour to hear a mix in a minute, then back to importing.
  if (completed.demoWatched === undefined) {
    if (facts.session.status === 'playing' && facts.session.own === false) return { ...liveView(facts, 'demo'), tone: 'demo' }
    if (facts.demo.creating) return { tone: 'demo', lead: COPY.demo.creatingLead, text: COPY.demo.creatingText, key: 'demo:creating' }
    if (facts.demo.prepared > 0) {
      if (facts.screen === 'perform') {
        if (facts.session.status === 'preparing') return { tone: 'demo', lead: COPY.step4.preparingLead, text: COPY.step4.preparingText(facts.session.targetBpm), key: 'demo:preparing' }
        return { tone: 'demo', lead: COPY.demo.startLead, text: COPY.demo.startText, coach: { anchor: dom('perform-start') }, key: 'demo:start' }
      }
      const params: NavParams | undefined = facts.demo.playlistId ? { playlistId: facts.demo.playlistId } : undefined
      return { tone: 'demo', lead: COPY.demo.readyLead, text: COPY.demo.readyText, ...goTo('perform', params), key: 'demo:ready' }
    }
  }
  const lead = completed.demoWatched !== undefined ? COPY.demo.watchedLead : COPY.step1.lead
  const text = completed.demoWatched !== undefined ? COPY.demo.watchedText : COPY.step1.text
  if (facts.screen !== 'library') {
    return completed.demoWatched !== undefined ? { ...base, lead, text, ...goTo('library'), key: '1:off' } : { ...base, lead: COPY.step1.offLead, text: '', ...goTo('library'), key: '1:off' }
  }
  // The drop zone says what to do in large type already; a callout beside it would only cover the line under it.
  if (facts.libraryEmpty) return { ...base, lead, text, coach: { anchor: dom('library-dropzone') }, key: '1:zone' }
  return { ...base, lead, text, coach: { anchor: dom('library-import'), callout: { text: COPY.step1.importCallout, side: 'bottom' } }, key: '1:button' }
}

/** The bar on Prepare while one of the user's own records is open: it follows the record's step strip. */
function prepareView(facts: TutorialFacts, step: 2 | 3, recordNumber: number): GuideView | null {
  const { prepare } = facts
  if (facts.screen !== 'prepare' || !prepare.recordId || !prepare.own || prepare.step === null || prepare.step === 'done') return null
  const id: PrepareStepId = prepare.step
  const copy = COPY.prepare.steps[id]
  const lead = COPY.prepare.lead(recordNumber, PREPARE_STEP_TITLE[id])
  const key = `${step}:prepare:${id}`
  // From the second record on, the human has seen every callout once and the strip's help line says what to do;
  // the bar uses the first step of the record to say why three, and the coach marks are rings only.
  const repeat = recordNumber > 1
  const base = { tone: 'step' as const, step, lead, text: repeat && id === 'grid' ? COPY.step3.whyThree(recordNumber) : copy.text, key }
  if (repeat) {
    const anchor = { grid: 'prepare-play', prime: 'prepare-detail', breaks: 'prepare-verdict', confirm: 'prepare-confirm' }[id]
    return { ...base, coach: { anchor: dom(anchor), ...(id === 'prime' ? { edge: 'top' as const } : {}) } }
  }
  switch (id) {
    case 'grid':
      return { ...base, coach: { anchor: dom('prepare-play'), callout: { text: copy.callout, side: 'top' } } }
    case 'prime':
      return { ...base, coach: { anchor: dom('prepare-detail'), edge: 'top', callout: { text: copy.callout, side: 'bottom' } } }
    case 'breaks':
      return { ...base, coach: { anchor: dom('prepare-verdict'), callout: { text: copy.callout, side: 'left' } } }
    case 'confirm':
      return { ...base, coach: { anchor: dom('prepare-confirm'), callout: { text: copy.callout, side: 'bottom' } } }
  }
}

function step2(facts: TutorialFacts): GuideView {
  const base = { tone: 'step' as const, step: 2 as const }
  const working = prepareView(facts, 2, 1)
  if (working) return working
  if (facts.ownAnalysed === 0 && facts.analysing) {
    return {
      ...base,
      lead: COPY.step2.analysingLead,
      text: COPY.step2.analysingText(facts.analysing.done, facts.analysing.total),
      ...(facts.screen === 'library' ? { coach: { anchor: dom('library-analysis') } } : {}),
      key: '2:analysing',
    }
  }
  const target = facts.firstUnpreparedOwnId
  if (!target) return { ...base, lead: COPY.step2.unreadableLead, text: COPY.step2.unreadableText, ...(facts.screen === 'library' ? {} : goTo('library')), key: '2:unreadable' }
  if (facts.screen === 'library') {
    return { ...base, lead: COPY.step2.lead, text: COPY.step2.text, coach: { anchor: libraryPrepareAnchor(target), callout: { text: COPY.step2.rowCallout, side: 'left' } }, key: '2:library' }
  }
  if (facts.screen === 'prepare') {
    // A demo record, or nothing, is open: offer one of theirs.
    return { ...base, lead: COPY.step2.lead, text: COPY.step2.openOwnText, action: { kind: 'go', label: COPY.step2.openOwnAction, screen: 'prepare', params: { recordId: target } }, key: '2:open-own' }
  }
  return { ...base, lead: COPY.step2.offLead, text: '', ...goTo('prepare', { recordId: target }), key: '2:off' }
}

function step3(facts: TutorialFacts): GuideView {
  const base = { tone: 'step' as const, step: 3 as const }
  const best = facts.bestPlaylist
  const prepared = best?.prepared ?? 0
  const working = prepareView(facts, 3, prepared + 1)
  if (working) return working

  if (facts.ownWithAudio < 3) {
    const missing = 3 - facts.ownWithAudio
    if (facts.screen !== 'library') return { ...base, lead: COPY.step3.importMoreLead(missing), text: COPY.step3.importMoreText, ...goTo('library'), key: '3:import-more' }
    return { ...base, lead: COPY.step3.importMoreLead(missing), text: COPY.step3.importMoreText, coach: { anchor: dom('library-import'), callout: { text: COPY.step3.importMoreCallout, side: 'bottom' } }, key: '3:import-more' }
  }
  // Enough records, but not in one playlist: prepared ones spread out, or not enough with audio in any one.
  if (facts.ownPrepared >= 3 || (best?.withAudio ?? 0) < 3) {
    return { ...base, lead: COPY.step3.onePlaylistLead, text: COPY.step3.onePlaylistText, ...(facts.screen === 'library' ? {} : goTo('library')), key: '3:one-playlist' }
  }
  const lead = prepared >= 2 ? COPY.step3.twoLead : COPY.step3.oneLead
  const text = prepared >= 2 ? COPY.step3.twoText : COPY.step3.oneText
  const target = facts.firstUnpreparedOwnId
  if (facts.screen === 'prepare') {
    return { ...base, lead, text, coach: { anchor: dom('prepare-next'), ...(prepared < 2 ? { callout: { text: COPY.step3.nextCallout, side: 'bottom' as const } } : {}) }, key: `3:prepare:${prepared}` }
  }
  if (facts.screen === 'library') return { ...base, lead, text, ...(target ? { coach: { anchor: libraryPrepareAnchor(target) } } : {}), key: `3:library:${prepared}` }
  return { ...base, lead: COPY.step3.offLead(3 - prepared), text: '', ...goTo('prepare', target ? { recordId: target } : undefined), key: `3:off:${prepared}` }
}

function step4(facts: TutorialFacts): GuideView {
  const base = { tone: 'step' as const, step: 4 as const }
  const { session } = facts
  if (session.status === 'preparing') return { ...base, lead: COPY.step4.preparingLead, text: COPY.step4.preparingText(session.targetBpm), key: '4:preparing' }
  if (session.status === 'playing' && session.own === false) {
    return { ...base, lead: COPY.step4.demoPlayingLead, text: COPY.step4.demoPlayingText(facts.bestPlaylist?.name ?? 'your playlist'), key: '4:demo-playing' }
  }
  if (facts.screen === 'perform') {
    // Ring only: the tempo field right above Start already says what the callout would (stretched, pitch untouched),
    // and a callout beside Start would cover the line that says the first records are loaded.
    return { ...base, lead: COPY.step4.lead, text: COPY.step4.text, coach: { anchor: dom('perform-start') }, key: '4:start' }
  }
  return { ...base, lead: COPY.step4.offLead(facts.bestPlaylist?.prepared ?? 3), text: COPY.step4.offText, ...goTo('perform', facts.bestPlaylist ? { playlistId: facts.bestPlaylist.id } : undefined), key: '4:off' }
}

function step5(facts: TutorialFacts): GuideView {
  const base = { tone: 'step' as const, step: 5 as const }
  const { session } = facts
  if (session.status === 'preparing') return { ...base, lead: COPY.step4.preparingLead, text: COPY.step4.preparingText(session.targetBpm), key: '5:preparing' }
  if (session.status !== 'playing') {
    const params = facts.bestPlaylist ? { playlistId: facts.bestPlaylist.id } : undefined
    if (facts.screen === 'perform') return { ...base, lead: COPY.step5.againLead, text: COPY.step5.againText, coach: { anchor: dom('perform-start') }, key: '5:again' }
    return { ...base, lead: COPY.step5.againLead, text: COPY.step5.againText, ...goTo('perform', params), key: '5:again-off' }
  }
  return { ...liveView(facts, 'step'), ...base }
}

/** Coaching while a session plays: the same lesson for the demo crate and for the user's own records. */
function liveView(facts: TutorialFacts, prefix: string): GuideView {
  const { session } = facts
  const base = { tone: 'step' as const, step: 5 as const }
  if (facts.screen !== 'perform') return { ...base, lead: COPY.step5.offLead, text: COPY.step5.offText, ...goTo('perform'), key: `${prefix}:live-off` }
  if (session.unsettled && session.phase !== 'pre-lock') return { ...base, lead: COPY.step5.unsettledLead, text: COPY.step5.unsettledText, key: `${prefix}:unsettled` }
  switch (session.phase) {
    case 'pre-lock':
      return { ...base, lead: COPY.step5.preLockLead, text: COPY.step5.preLockText, coach: { anchor: dom('perform-lock'), callout: { text: COPY.step5.lockCallout, side: 'left' } }, key: `${prefix}:pre-lock` }
    case 'locked':
      return {
        ...base,
        lead: COPY.step5.lockedLead,
        text: COPY.step5.lockedText(session.nextTitle ?? 'The next record', session.beatsUntilStart),
        coach: { anchor: virtual('perform-join') },
        key: `${prefix}:locked`,
      }
    case 'mixing':
      return { ...base, lead: COPY.step5.mixingLead, text: COPY.step5.mixingText, coach: { anchor: virtual('perform-low-swap') }, key: `${prefix}:mixing` }
    case null:
      return { ...base, lead: COPY.step5.waitingLead, text: COPY.step5.waitingText, key: `${prefix}:waiting` }
  }
}

function doneView(facts: TutorialFacts, completed: OnboardingState['completed']): GuideView {
  const bonus = { touched: completed.touched !== undefined, planEdited: completed.planEdited !== undefined }
  let coach: Coach | undefined
  if (facts.screen === 'perform' && facts.session.status === 'playing') {
    if (!bonus.touched) coach = { anchor: dom('perform-kill'), callout: { text: COPY.done.killCallout, side: 'top' } }
    // Once the next record is locked in Reroll is disabled, so the mark moves to a fade handle, which stays editable.
    else if (!bonus.planEdited && (facts.session.phase === 'locked' || facts.session.phase === 'mixing')) coach = { anchor: virtual('perform-fade-handle') }
    else if (!bonus.planEdited) coach = { anchor: dom('perform-reroll'), callout: { text: COPY.done.rerollCallout, side: 'left' } }
  }
  return { tone: 'done', lead: COPY.done.lead, text: COPY.done.text, bonus, action: { kind: 'celebrated', label: COPY.actions.done }, ...(coach ? { coach } : {}), key: 'done' }
}

function referenceView(facts: TutorialFacts, completed: OnboardingState['completed']): GuideView | null {
  const tip = (text: string, key: string, bonus?: GuideView['bonus']): GuideView => ({ tone: 'reference', lead: 'Tip:', text, action: { kind: 'restart', label: COPY.actions.restart }, ...(bonus ? { bonus } : {}), key })
  switch (facts.screen) {
    case 'library':
      return tip(COPY.reference.library, 'ref:library')
    case 'prepare':
      return tip(COPY.reference.prepare, 'ref:prepare')
    case 'perform':
      if (facts.session.status !== 'playing') return tip(COPY.reference.preflight, 'ref:preflight')
      return tip(COPY.reference.live, 'ref:live', completed.touched && completed.planEdited ? undefined : { touched: completed.touched !== undefined, planEdited: completed.planEdited !== undefined })
    default:
      return null
  }
}
