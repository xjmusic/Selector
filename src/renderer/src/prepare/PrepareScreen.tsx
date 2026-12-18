import { useEffect, useMemo, useRef, useState } from 'react'
import { barNumberOf, beatCountFor, gridKey, isUsableGrid, secToBeat } from '@core/grid'
import { cueHintsOf } from '@core/cueHints'
import { analyzeStructure } from '@core/structure'
import type { MarkerId, RecordId, SectionRole, SelectorRecord } from '@shared/types'
import { analysisNeedOf } from '../audio/analysisCache'
import { analyzeRecordNow, ensureAnalyzed, getAnalysisCached, getWaveformCached, loadAnalysis, loadWaveform, useAnalysis } from '../audio/analysisService'
import type { DemoProgress } from '../audio/demo'
import { StatusPill } from '../components/badges'
import type { WaitReason } from '../engine/memoryBudget'
import { ConfirmDialog } from '../components/Modal'
import { statusOf, tagBpmHintOf, useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { errorMessage, toast, useToasts } from '../state/toasts'
import { createCommands, type Commands, type Facts } from './actions'
import type { AuditionAudio } from './audition'
import { DetailCanvas, OverviewCanvas, type SceneData } from './Canvases'
import { addDemoRecords, useDemoJob } from './demoJob'
import type { MarkerDraw } from './draw'
import { GridPanel } from './GridPanel'
import { canRedo, canUndo } from './history'
import { Glyph } from './icons'
import { MarkersPanel } from './MarkersPanel'
import { PrepareSteps } from './PrepareStepStrip'
import { currentPrepareStep, drumsDetector, firstDrumBarBeat, heardGridBeats, prepareStepCopy, prepareSteps, type PrepareStepId, type PrepareStepInput } from './prepareSteps'
import { DEFAULT_METER, samePrep } from './prepEdit'
import { WAVE_TOP } from './hitTest'
import { Queue } from './Queue'
import { nextUnprepared } from './queueModel'
import {
  adoptDetectedGrid,
  clearSuggested,
  closeRecord,
  confirmPrepared,
  flushSave,
  isDirty,
  markBreaksChecked,
  markGridChecked,
  openRecord,
  placeSuggestions,
  publishStep,
  redoEdit,
  setAutoNext,
  setSnapToBar,
  suggestAgain,
  undoEdit,
  usePrepare,
} from './session'
import { suggestFor, suggestedMarkers } from './suggestEdit'
import { Transport } from './Transport'
import { hasSeparateCue, useOutputDevices } from '../audio/outputDevices'
import { auditionBlock } from './auditionGate'
import { controlKeepsKey, modalIsOpen } from '../components/keyTarget'
import { useSession } from '../session/store'
import { VerdictPanel } from './VerdictPanel'
import { buildPyramid } from './waveformLod'
import { Workbench } from './workbench'
import './prepare.css'
import './smokeChecks'

/** Narrow windows show Markers and Check as two tabs; wide ones show them side by side. */
function useWide(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = (): void => setMatches(media.matches)
    media.addEventListener('change', onChange)
    onChange()
    return () => media.removeEventListener('change', onChange)
  }, [query])
  return matches
}

const ANALYSIS_PHASE: Record<string, string> = {
  queued: 'Waiting to analyse',
  decoding: 'Decoding the audio',
  analysing: 'Analysing',
  saving: 'Saving the analysis',
}
const ANALYSIS_STAGE: Record<string, string> = {
  loudness: 'loudness',
  grid: 'tempo and beat grid',
  key: 'key',
  bands: 'isolator crossovers',
  features: 'per-beat energy and waveform',
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'play / pause'],
  ['← →', 'move one beat (Shift: one bar, Ctrl: four bars)'],
  ['Home End', 'start / end of the record'],
  ['Enter', 'do the highlighted step'],
  ['[ ]', 'previous / next marker'],
  ['D B', 'mark a Drop / a Break at the playhead'],
  ['P', 'this is my favourite part: the Drop at the playhead becomes the Prime Drop'],
  ['Del', 'delete the selected marker'],
  ['Shift+D', 'downbeat at the playhead'],
  ['T', 'tap tempo'],
  ['C', 'click on / off'],
  ['S', 'snap to beat / bar'],
  ['L', 'jump to the last 16 bars'],
  ['+ − 0', 'zoom in / out / whole record'],
  ['Ctrl+Z', 'undo (Ctrl+Shift+Z: redo)'],
  ['Ctrl+Enter', 'confirm: ready to play'],
  ['N', 'next unprepared record'],
]

/** Beats with drums, played with the click on, after which the human can be taken to have heard the grid. */
const GRID_HEARD_BEATS = 4
/** A toast shown this recently before another record opens is about that change ("… is ready to play"), and stays. */
const RECORD_TOAST_GRACE_MS = 600

/** `waiting`: what the decode waits for during a set (the deck goes first; see engine/memoryBudget.ts). */
type AudioState = { status: 'loading'; waiting?: WaitReason } | { status: 'ready'; audio: AuditionAudio } | { status: 'error'; message: string }

/** What Prepare says while its audio waits for the set, by what it waits for. */
const WAITING_FOR_SET: Record<WaitReason, string> = {
  slot: 'Waiting for the set: the next record is loading (a few seconds)…',
  blend: 'Waiting for the set: a transition is playing. The audio loads as soon as it ends…',
  memory: 'Waiting for the set: memory is tight on this computer. The audio loads when the set lets go of a record…',
}

interface WorkbenchProps {
  record: SelectorRecord
  onNextUnprepared: (() => void) | null
}

function RecordWorkbench({ record, onNextUnprepared }: WorkbenchProps) {
  const prep = usePrepare((s) => s.history.present)
  const history = usePrepare((s) => s.history)
  const selectedMarkerId = usePrepare((s) => s.selectedMarkerId)
  const snapToBar = usePrepare((s) => s.snapToBar)
  const saveState = usePrepare((s) => s.saveState)
  const saveError = usePrepare((s) => s.saveError)
  const dirty = usePrepare(isDirty)
  const confirming = usePrepare((s) => s.confirming)
  const confirmStage = usePrepare((s) => s.confirmStage)
  const gridChecked = usePrepare((s) => s.gridChecked)
  const breaksChecked = usePrepare((s) => s.breaksChecked)
  const meterIsHumans = usePrepare((s) => s.meterIsHumans)
  const suggestionsPlaced = usePrepare((s) => s.suggestionsPlaced)
  const suggestionNotes = usePrepare((s) => s.suggestionNotes)
  const autoNext = usePrepare((s) => s.autoNext)
  const go = useNav((s) => s.go)
  const job = useAnalysis((s) => s.jobs[record.id])
  // Notes about the record that was open before ("Prime Drop: the suggested drop at bar 81…") go when another opens;
  // the one that said it was confirmed, shown the moment before, stays to be read.
  useEffect(() => {
    useToasts.getState().dismissBefore(performance.now() - RECORD_TOAST_GRACE_MS)
  }, [record.id])
  // Subscribing to the revision is what makes the two cache reads below re-run when the caches change.
  useAnalysis((s) => s.revision)
  const analysis = getAnalysisCached(record.id)
  const waveform = getWaveformCached(record.id)
  const wide = useWide('(min-width: 1420px)')
  const [tab, setTab] = useState<'markers' | 'check'>('markers')
  const [tapSignal, setTapSignal] = useState(0)
  const [showKeys, setShowKeys] = useState(false)

  const importedAt = record.audio?.importedAt
  const [bench, setBench] = useState<Workbench | null>(null)
  const [audio, setAudio] = useState<AudioState>({ status: 'loading' })

  // One workbench (view, transport, decoded audio) per record and audio file.
  useEffect(() => {
    const created = new Workbench()
    // Gated from its first moment; the effect below follows the session from here on.
    created.audition.setBlocked(auditionBlock(useSession.getState().status, hasSeparateCue(useOutputDevices.getState())))
    let current = true
    setBench(created)
    setAudio({ status: 'loading' })
    created.audition
      .load(record.id, importedAt, record.title, {
        ...(record.audio ? { facts: record.audio } : {}),
        onWait: (reason) => {
          if (current) setAudio(reason ? { status: 'loading', waiting: reason } : { status: 'loading' })
        },
        // Only a set that plays (or is starting) has a claim on the memory before the record being prepared.
        mayExceed: () => {
          const status = useSession.getState().status
          return status !== 'playing' && status !== 'preparing'
        },
      })
      .then(
        (loaded) => {
          if (current && loaded) setAudio({ status: 'ready', audio: loaded })
        },
        (error: unknown) => {
          if (current) setAudio({ status: 'error', message: errorMessage(error) })
        },
      )
    return () => {
      current = false
      created.dispose()
    }
  }, [record.id, importedAt])

  // The session keeps playing while the human is here, on the output the audition would use: while it is
  // live (or starting) the audition is silenced, and one already playing stops when a session starts.
  const separateCue = useOutputDevices(hasSeparateCue)
  const auditionBlocked = auditionBlock(useSession((s) => s.status), separateCue)
  useEffect(() => {
    bench?.audition.setBlocked(auditionBlocked)
  }, [bench, auditionBlocked])

  // Analysis and waveform: read what is stored, and (re)compute what is missing or stale for the saved grid.
  const savedGridKey = record.prep.grid ? gridKey(record.prep.grid) : ''
  useEffect(() => {
    void loadAnalysis(record.id).catch(() => null)
    void loadWaveform(record.id).catch(() => null)
    // A failure is reported through the record's job state, which this screen shows.
    if (analysisNeedOf(record) !== 'none') void ensureAnalyzed(record).catch(() => null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the facts that decide staleness, not on the record object
  }, [record.id, record.analysisKey, importedAt, savedGridKey])

  // README 8a: the detected grid is the starting point for a record that has none.
  const suggestion = analysis?.suggestedGrid
  useEffect(() => {
    if (suggestion && !prep.grid) adoptDetectedGrid(record.id, suggestion)
  }, [record.id, suggestion, prep.grid])

  const grid = isUsableGrid(prep.grid) ? prep.grid : undefined
  const meter = prep.meter ?? DEFAULT_METER
  const durationSec =
    (audio.status === 'ready' ? audio.audio.durationSec : undefined) ?? record.audio?.durationSec ?? waveform?.durationSec ?? analysis?.durationSec ?? 0
  const beatCount = grid ? beatCountFor(grid, durationSec) : 0
  const analysisCurrent = analysis !== null && grid !== undefined && analysis.gridKey === gridKey(grid)
  const structure = useMemo(
    () => analyzeStructure(prep, beatCount, analysisCurrent && analysis ? analysis : undefined),
    [prep, beatCount, analysisCurrent, analysis],
  )
  const roles = useMemo(() => {
    const map = new Map<MarkerId, SectionRole>()
    for (const section of structure.sections) if (section.markerId) map.set(section.markerId, section.role)
    return map
  }, [structure])
  const flagged = useMemo(() => new Set(structure.issues.filter((i) => i.severity === 'error' && i.markerId).map((i) => i.markerId as MarkerId)), [structure])
  const markers = useMemo<MarkerDraw[]>(
    () => prep.markers.map((m) => ({ id: m.id, beat: m.beat, role: roles.get(m.id) ?? m.kind, ...(m.label ? { label: m.label } : {}), ...(m.suggested ? { suggested: true } : {}) })),
    [prep.markers, roles],
  )
  const pyramid = useMemo(() => (waveform ? buildPyramid(waveform) : null), [waveform])

  // README 8c: suggested Drops and Breaks, from the analysis made against the grid in use. Only a draft is
  // ever placed, and only on a record that has no labels; the human accepts, moves, deletes or redoes them.
  const proposal = useMemo(
    () => (analysisCurrent && analysis ? suggestFor(analysis, meter, !meterIsHumans, cueHintsOf(record.serato, grid)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the meter and grid by value: new objects with the same numbers suggest the same
    [analysisCurrent, analysis, meter.beatsPerBar, meter.beatUnit, meter.downbeatOffset, meterIsHumans, record.serato, grid?.bpm, grid?.firstBeatSec],
  )
  useEffect(() => {
    if (proposal && !suggestionsPlaced && prep.markers.length === 0 && !prep.confirmed) placeSuggestions(record.id, proposal)
  }, [record.id, proposal, suggestionsPlaced, prep.markers.length, prep.confirmed])
  const suggestedCount = useMemo(() => suggestedMarkers(prep).length, [prep])

  const facts = useRef<Facts>({ grid, meter, beatCount, durationSec })
  facts.current = { grid, meter, beatCount, durationSec, candidateBeats: proposal?.primeCandidates.map((c) => c.beat) ?? [] }
  const scene = useRef<SceneData>({
    durationSec,
    pyramid,
    raw: null,
    grid,
    meter,
    beatCount,
    sections: structure.sections,
    markers,
    selectedMarkerId,
    snapToBar,
  })
  scene.current = {
    durationSec,
    pyramid,
    raw: audio.status === 'ready' ? audio.audio : null,
    grid,
    meter,
    beatCount,
    sections: structure.sections,
    markers,
    selectedMarkerId,
    snapToBar,
  }
  useEffect(() => {
    if (!bench) return
    bench.setDuration(durationSec)
    bench.audition.gridSource = () => {
      const current = facts.current
      return current.grid ? { grid: current.grid, meter: current.meter, beatCount: current.beatCount } : null
    }
    bench.invalidate()
  })

  const commands = useMemo<Commands | null>(() => (bench ? createCommands(bench, () => facts.current) : null), [bench])

  const status = statusOf(record)
  // A record accepted from its suggestions plays, but is not done here until somebody has listened and confirmed.
  const quick = prep.confirmed && prep.quick === true
  const isPrepared = status === 'prepared' && prep.confirmed && !quick && !dirty
  const canConfirm = structure.valid && !confirming && !isPrepared
  const nextRef = useRef(onNextUnprepared)
  nextRef.current = onNextUnprepared
  const confirm = (): void => {
    if (!canConfirm) return
    confirmPrepared().then(
      () => {
        // Read at the moment it finishes: the list of what is left has changed with this very confirmation.
        const next = usePrepare.getState().autoNext ? nextRef.current : null
        toast.success(next ? `"${record.title}" is ready to play. On to the next record.` : `"${record.title}" is ready to play.`)
        next?.()
      },
      (error: unknown) => toast.error(`Could not confirm: ${errorMessage(error)}`),
    )
  }
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm

  // The four steps, from real state (prepareSteps.ts). Published so the tutorial can follow along.
  const analysing = job !== undefined && job.phase !== 'done' && job.phase !== 'error'
  const drumsFromBeat = analysisCurrent ? firstDrumBarBeat(analysis, meter) : null
  const tooShortIssue = structure.issues.find((issue) => issue.code === 'record.tooShort')
  const stepInput: PrepareStepInput = {
    prep,
    structure,
    isPrepared,
    gridChecked,
    breaksChecked,
    analysing,
    audioReady: audio.status === 'ready',
    ...(drumsFromBeat !== null ? { drumsFromBar: barNumberOf(meter, drumsFromBeat) } : {}),
    ...(tooShortIssue ? { tooShort: tooShortIssue.message } : {}),
  }
  const steps = prepareSteps(stepInput)
  const step = currentPrepareStep(steps)
  const stepCopy = prepareStepCopy(step, stepInput, suggestedCount, meter.beatsPerBar)
  useEffect(() => publishStep(record.id, step ?? 'done'), [record.id, step])

  // Listening is checking: a few beats of the record with the click on, and the grid counts as heard. Only beats
  // with a kick count: over a beatless intro of pads there is nothing to hear the click against.
  const drums = useMemo(() => (analysisCurrent ? drumsDetector(analysis) : null), [analysisCurrent, analysis])
  const drumsRef = useRef(drums)
  drumsRef.current = drums
  useEffect(() => {
    if (!bench || gridChecked) return
    let lastBeat: number | null = null
    let heard = 0
    return bench.onPaint(() => {
      const current = facts.current
      if (!bench.audition.playing || !bench.audition.clickOn || !current.grid) {
        lastBeat = null
        return
      }
      const beat = secToBeat(current.grid, bench.audition.audiblePosition())
      if (lastBeat !== null) heard += heardGridBeats(lastBeat, beat, drumsRef.current)
      lastBeat = beat
      if (heard >= GRID_HEARD_BEATS) markGridChecked()
    })
  }, [bench, gridChecked])

  const stepAction = (): void => {
    // Enter does what the strip's button says, and nothing when the step offers no button.
    if (!commands || !stepCopy.action || audio.status === 'error') return
    if (step === 'grid') markGridChecked()
    else if (step === 'prime') commands.markPrime()
    else if (step === 'breaks') {
      // With both Breaks in place the step asks to hear them; without, its button adds the missing one.
      if (structure.prime && structure.valid) markBreaksChecked()
      else commands.addLabel('break')
    }
    else if (step === 'confirm') confirmRef.current()
  }
  const stepActionRef = useRef(stepAction)
  stepActionRef.current = stepAction
  const goToStep = (target: PrepareStepId): void => {
    if (!bench || !commands) return
    if (target === 'grid') {
      // Where the drums come in, not bar 1: a beatless intro has no kick to hear the click against.
      commands.jumpToFirstBar(drumsFromBeat ?? undefined)
      bench.audition.setClick(true)
      if (!bench.audition.playing) void bench.audition.play()
    } else if (target === 'prime') {
      // The most likely signature drop when the suggestions are in; otherwise the chosen one, otherwise stay put.
      const candidate = proposal?.primeCandidates.map((c) => prep.markers.find((m) => m.kind === 'drop' && m.beat === c.beat)).find((m) => m !== undefined)
      const drop = prep.markers.find((m) => m.id === prep.primeDropMarkerId) ?? candidate ?? prep.markers.find((m) => m.kind === 'drop')
      if (drop) commands.jumpToMarker(drop.id)
    } else {
      commands.showPrime()
      if (!wide) setTab('check')
    }
  }

  useEffect(() => {
    if (!bench || !commands) return
    const onKeyDown = (event: KeyboardEvent): void => {
      // A text field keeps every key; a slider, checkbox or select only the ones it works with, so
      // Space, D and B still act after the click volume or the meter has been touched.
      if (event.defaultPrevented || controlKeepsKey(event.target, event.key) || modalIsOpen()) return
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      let handled = true
      if (mod && key === 'z') {
        if (event.shiftKey) redoEdit()
        else undoEdit()
      } else if (mod && key === 'y') redoEdit()
      else if (mod && key === 'Enter') confirmRef.current()
      else if (key === 'Enter' && !event.shiftKey && !event.altKey) stepActionRef.current()
      else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        const direction = key === 'ArrowLeft' ? -1 : 1
        const bar = facts.current.meter.beatsPerBar
        commands.step(direction * (mod ? 4 * bar : event.shiftKey ? bar : 1))
      } else if (mod || event.altKey) handled = false
      else if (key === ' ') bench.audition.toggle()
      else if (key === 'Home') bench.seek(0)
      else if (key === 'End') bench.seek(facts.current.durationSec)
      else if (key === '[') commands.jumpToAdjacentMarker(-1)
      else if (key === ']') commands.jumpToAdjacentMarker(1)
      else if (key === 'd' && event.shiftKey) commands.setDownbeatHere()
      else if (key === 'd') commands.addLabel('drop')
      else if (key === 'b') commands.addLabel('break')
      else if (key === 'p') commands.markPrime()
      else if (key === 'Delete' || key === 'Backspace') commands.deleteSelected()
      else if (key === 't') setTapSignal((n) => n + 1)
      else if (key === 'c') bench.audition.setClick(!bench.audition.clickOn)
      else if (key === 's') setSnapToBar(!usePrepare.getState().snapToBar)
      else if (key === 'l') commands.jumpToLastBars()
      else if (key === '+' || key === '=') bench.zoomAtPlayhead(1.6)
      else if (key === '-' || key === '_') bench.zoomAtPlayhead(1 / 1.6)
      else if (key === '0') bench.fit()
      else if (key === 'n') nextRef.current?.()
      else handled = false
      if (handled) {
        event.preventDefault()
        // A focused button would otherwise also "click" on Space.
        if (key === ' ' && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bench, commands])

  const wasConfirmed = !prep.confirmed && (history.past.some((p) => p.confirmed) || history.future.some((p) => p.confirmed))
  const saveLabel = saveState === 'error' ? 'Not saved' : saveState === 'saving' ? 'Saving…' : dirty ? 'Unsaved changes' : prep.confirmed ? 'Saved' : 'Draft saved'

  const markersPanel = commands && (
    <MarkersPanel
      prep={prep}
      roles={roles}
      selectedMarkerId={selectedMarkerId}
      flagged={flagged}
      commands={commands}
      suggestedCount={suggestedCount}
      suggestionNotes={suggestionNotes}
      // Suggestions come from the analysis of the grid in use; while that is being redone there is nothing to suggest from.
      canSuggest={proposal !== null && !confirming}
      suggestWait={analysing ? 'The analysis is still running.' : proposal === null ? 'Waiting for the analysis of this grid.' : null}
      onSuggest={() => {
        if (!proposal) return
        suggestAgain(proposal)
        if (proposal.markers.length === 0) toast.info(proposal.notes[0] ?? 'Nothing stood out to suggest. Mark the Drop you like with P.')
      }}
      onClear={clearSuggested}
    />
  )

  return (
    <div className="prep-main" data-testid="prepare-workbench">
      <header className="prep-header">
        <div className="grow prep-heading">
          <h1 className="truncate">{record.title}</h1>
          <p className="muted truncate">{record.artists.join(', ') || 'Unknown artist'}</p>
        </div>
        <span className={`prep-save prep-save-${saveState === 'error' ? 'error' : dirty || saveState === 'saving' ? 'busy' : 'idle'}`} title={saveError ?? 'Drafts are saved automatically'} data-testid="prepare-save-state">
          {saveLabel}
        </span>
        <StatusPill status={isPrepared ? 'prepared' : status === 'prepared' ? 'acquired' : status} />
        <div className="prep-seg">
          <button type="button" className="btn btn-icon" disabled={!canUndo(history) || confirming} onClick={undoEdit} title="Undo (Ctrl+Z)" aria-label="Undo">
            <Glyph name="undo" />
          </button>
          <button type="button" className="btn btn-icon" disabled={!canRedo(history) || confirming} onClick={redoEdit} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <Glyph name="redo" />
          </button>
        </div>
        <div className="prep-keys-anchor">
          <button type="button" className="btn btn-icon" aria-expanded={showKeys} onClick={() => setShowKeys((open) => !open)} title="Keyboard shortcuts" aria-label="Keyboard shortcuts">
            ?
          </button>
          {showKeys && (
            <div className="prep-keys menu" role="dialog" aria-label="Keyboard shortcuts" onMouseLeave={() => setShowKeys(false)}>
              {SHORTCUTS.map(([keys, what]) => (
                <div key={keys} className="prep-keys-row">
                  <span className="kbd">{keys}</span>
                  <span>{what}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn"
          disabled={!onNextUnprepared}
          onClick={() => onNextUnprepared?.()}
          title="Open the next record that still needs preparing (N)"
          data-tutorial="prepare-next"
          data-testid="prepare-next"
        >
          Next unprepared <Glyph name="next" size={14} />
        </button>
      </header>

      <PrepareSteps
        steps={steps}
        current={step}
        copy={audio.status === 'error' ? { help: 'This record cannot be prepared: its file cannot be read as audio.' } : stepCopy}
        actionDisabled={confirming || (step === 'confirm' && !canConfirm) || (step !== 'grid' && step !== 'confirm' && !grid)}
        confirming={confirming}
        onAction={stepAction}
        onStep={goToStep}
        autoNext={autoNext}
        onAutoNext={setAutoNext}
        onNext={onNextUnprepared}
      />

      {(analysing || job?.phase === 'error' || audio.status !== 'ready' || confirming || wasConfirmed || quick || auditionBlocked !== null || saveState === 'error') && (
        <div className="prep-notices">
          {auditionBlocked !== null && (
            // Persistent and full width, not a toast or a clipped line: it explains why Play and Space do nothing while it is so.
            <div className="prep-notice prep-notice-warn" role="status" data-testid="prepare-audition-blocked">
              <Glyph name="alert" size={14} />
              <span className="grow">{auditionBlocked}</span>
              <button type="button" className="btn btn-sm" onClick={() => go('settings')}>
                Choose a cue output
              </button>
            </div>
          )}
          {quick && !confirming && (
            <div className="prep-notice prep-notice-warn" role="status" data-testid="prepare-quick-notice">
              <Glyph name="alert" size={14} />
              <span>Accepted from its suggestions without being heard: it already plays in sets. Go through the steps by ear and Confirm, and it is marked as checked.</span>
            </div>
          )}
          {confirming && (
            <div className="prep-notice" role="status">
              <span className="spinner prep-spinner-sm" />
              <span>{confirmStage ?? 'Confirming…'}</span>
            </div>
          )}
          {wasConfirmed && !confirming && (
            <div className="prep-notice prep-notice-warn" role="status" data-testid="prepare-unconfirmed-notice">
              <Glyph name="alert" size={14} />
              <span>This record was confirmed; your edit withdrew that. It stays out of the mix until you confirm it again (or undo the edit).</span>
            </div>
          )}
          {saveState === 'error' && (
            <div className="prep-notice prep-notice-error" role="alert">
              <Glyph name="alert" size={14} />
              <span className="grow">The draft could not be saved: {saveError}</span>
              <button type="button" className="btn btn-sm" onClick={() => void flushSave()}>
                Try again
              </button>
            </div>
          )}
          {audio.status === 'loading' && (
            <div className="prep-notice" role="status">
              <span className="spinner prep-spinner-sm" />
              <span data-testid="prepare-audio-loading">{audio.waiting ? WAITING_FOR_SET[audio.waiting] : 'Decoding the audio for playback…'}</span>
            </div>
          )}
          {audio.status === 'error' && (
            <div className="prep-notice prep-notice-error" role="alert" data-testid="prepare-audio-error">
              <Glyph name="alert" size={14} />
              <span className="grow selectable" title={audio.message}>
                This file can't be read as audio: it may be damaged, or not really {/\.(\w+)$/.exec(record.audio?.fileName ?? '')?.[1]?.toUpperCase() ?? 'audio'}. Remove the record in the Library, or attach a
                good copy of the file there. <span className="faint">({audio.message})</span>
              </span>
              <button type="button" className="btn btn-sm" onClick={() => go('library')}>
                Go to Library
              </button>
              {onNextUnprepared && (
                <button type="button" className="btn btn-sm" onClick={onNextUnprepared}>
                  Next record
                </button>
              )}
            </div>
          )}
          {analysing && job && (
            <div className="prep-notice" role="status">
              <span className="prep-notice-text">
                {ANALYSIS_PHASE[job.phase] ?? 'Analysing'}
                {job.phase === 'analysing' && job.stage && ANALYSIS_STAGE[job.stage] ? `: ${ANALYSIS_STAGE[job.stage]}` : ''}…
              </span>
              <span className="progress prep-notice-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
                <span style={{ width: `${Math.round(job.progress * 100)}%` }} />
              </span>
              <span className="num faint">{Math.round(job.progress * 100)}%</span>
            </div>
          )}
          {job?.phase === 'error' && audio.status !== 'error' && (
            <div className="prep-notice prep-notice-error" role="alert">
              <Glyph name="alert" size={14} />
              <span className="grow selectable">The analysis failed: {job.error ?? 'unknown error'}</span>
              <button type="button" className="btn btn-sm" onClick={() => void analyzeRecordNow(record.id).catch(() => null)}>
                Analyse again
              </button>
            </div>
          )}
        </div>
      )}

      {bench && commands ? (
        <>
          <div className="prep-overview">
            <OverviewCanvas bench={bench} scene={scene} />
          </div>
          <div className="prep-detail" data-tutorial="prepare-detail" data-tutorial-lane={WAVE_TOP}>
            <DetailCanvas bench={bench} scene={scene} onFlagDoubleClick={commands.makePrime} />
            {!waveform && audio.status !== 'error' && (
              <div className="prep-detail-wait">
                <span className="spinner" />
                <span>{analysing ? 'The waveform appears when the analysis finishes.' : 'Loading the waveform…'}</span>
              </div>
            )}
          </div>
          <Transport bench={bench} facts={facts} commands={commands} snapToBar={snapToBar} canPlay={audio.status === 'ready'} />
          <div className={`prep-panels ${wide ? 'is-wide' : ''}`}>
            <GridPanel prep={prep} analysis={analysis} commands={commands} tapSignal={tapSignal} recordId={record.id} tagBpm={tagBpmHintOf({ ...record, prep })} tagIsSerato={record.serato?.bpm !== undefined} />
            {!wide && (
              <div className="prep-tabbed">
                <div className="tabs prep-tabs" role="tablist">
                  <button type="button" role="tab" className="tab" aria-selected={tab === 'markers'} onClick={() => setTab('markers')}>
                    Markers <span className="num">{prep.markers.length}</span>
                  </button>
                  <button type="button" role="tab" className="tab" aria-selected={tab === 'check'} onClick={() => setTab('check')} data-tutorial="prepare-verdict">
                    Check{' '}
                    <span className={`num ${structure.valid ? 'prep-ok' : 'prep-bad'}`}>
                      {structure.valid ? '✓' : structure.issues.filter((i) => i.severity === 'error').length}
                    </span>
                  </button>
                </div>
                {tab === 'markers' ? (
                  markersPanel
                ) : (
                  <VerdictPanel prep={prep} structure={structure} analysis={analysis} analysisCurrent={analysisCurrent} commands={commands} />
                )}
              </div>
            )}
            {wide && markersPanel}
            {wide && <VerdictPanel prep={prep} structure={structure} analysis={analysis} analysisCurrent={analysisCurrent} commands={commands} />}
          </div>
        </>
      ) : (
        <div className="empty grow">
          <span className="spinner" />
        </div>
      )}
    </div>
  )
}

const DEMO_STAGE: Record<DemoProgress['stage'], string> = { synthesizing: 'synthesizing', importing: 'importing', analysing: 'analysing', done: 'done' }

function DemoButton() {
  const busy = useDemoJob((s) => s.running)
  return (
    <button type="button" className="btn" disabled={busy} onClick={() => void addDemoRecords()} data-testid="prepare-add-demo">
      {busy && <span className="spinner prep-spinner-sm" />}
      Try the demo crate
    </button>
  )
}

function DemoProgressLine() {
  const busy = useDemoJob((s) => s.running)
  const progress = useDemoJob((s) => s.progress)
  if (!busy) return null
  return (
    <div className="prep-demo-progress" role="status">
      <span className="progress">
        <span style={{ width: `${Math.round((progress?.fraction ?? 0) * 100)}%` }} />
      </span>
      <span className="faint">{progress ? `${progress.title} (${progress.index + 1} of ${progress.total}): ${DEMO_STAGE[progress.stage]}…` : 'Starting…'}</span>
    </div>
  )
}

/**
 * The Prepare screen (README 7d, 8): the human expert's workbench for giving a
 * record its beat grid, meter, Drops, Breaks and Prime Drop, and signing it off.
 */
export function PrepareScreen() {
  const records = useLibrary((s) => s.library.records)
  const navRecordId = useNav((s) => s.recordId)
  const go = useNav((s) => s.go)
  const sessionRecordId = usePrepare((s) => s.recordId)
  const [blocked, setBlocked] = useState<{ target: RecordId; error: string } | null>(null)
  // While the demo records are being made they change under our feet (audio, then preparation, then analysis);
  // the workbench waits until they are finished rather than opening on a half-made record.
  const demoRunning = useDemoJob((s) => s.running)

  const withAudio = useMemo(() => records.filter((r) => r.audio), [records])
  const navRecord = navRecordId ? records.find((r) => r.id === navRecordId) : undefined
  const unprepared = useMemo(() => withAudio.filter((r) => statusOf(r) !== 'prepared'), [withAudio])
  // With nothing chosen (or the chosen record gone), start on the first record that still needs work.
  const fallback = unprepared[0] ?? withAudio[0]
  const target = demoRunning ? undefined : navRecord ? (navRecord.audio ? navRecord : undefined) : fallback
  const targetId = target?.id ?? null

  useEffect(() => {
    if (!navRecord && fallback && !demoRunning) go('prepare', { recordId: fallback.id })
  }, [navRecord, fallback, demoRunning, go])

  // Switching records: whatever is unsaved on the old one is written first. If that fails the human decides.
  useEffect(() => {
    if (blocked) return
    const session = usePrepare.getState()
    if (targetId === sessionRecordId) {
      // The library's copy changed behind a clean session (another screen, a re-import): start over from it.
      if (target && session.saved && session.saveState === 'idle' && !isDirty(session) && !session.confirming && !samePrep(target.prep, session.saved)) {
        openRecord(target)
      }
      return
    }
    let cancelled = false
    void (async () => {
      if (sessionRecordId && useLibrary.getState().library.records.some((r) => r.id === sessionRecordId)) {
        const saved = await flushSave()
        if (cancelled) return
        if (!saved && targetId) {
          setBlocked({ target: targetId, error: usePrepare.getState().saveError ?? 'unknown error' })
          return
        }
      }
      if (target) openRecord(target)
      else closeRecord()
    })()
    return () => {
      cancelled = true
    }
  }, [targetId, sessionRecordId, target, blocked])

  // Leaving the screen: the session (and its undo history) is kept, the draft is written.
  useEffect(() => {
    return () => void flushSave()
  }, [])

  const select = (recordId: RecordId): void => {
    if (recordId !== navRecordId) go('prepare', { recordId })
  }
  const sessionRecord = sessionRecordId ? records.find((r) => r.id === sessionRecordId) : undefined
  const nextId = useMemo(() => nextUnprepared(records, sessionRecordId), [records, sessionRecordId])

  return (
    <div className="screen prep" data-testid="prepare-screen">
      {withAudio.length === 0 || demoRunning ? (
        <div className="empty grow prep-empty">
          <h2>{demoRunning ? 'Making the demo records' : 'Nothing to prepare yet'}</h2>
          <p>Records appear here as soon as they have audio. Import your music in the Library, or try the demo crate.</p>
          <p className="faint">
            Preparing a record takes about a minute: check the beat grid, mark your favourite part, check the breaks either side of it, confirm. Drops and Breaks are suggested for you.
          </p>
          <div className="row gap-4">
            <button type="button" className="btn btn-primary" onClick={() => go('library')}>
              Go to Library
            </button>
            <DemoButton />
          </div>
          <DemoProgressLine />
        </div>
      ) : (
        <>
          <Queue records={withAudio} activeId={sessionRecordId} onSelect={select} />
          {sessionRecord && sessionRecord.audio && sessionRecordId === targetId ? (
            <RecordWorkbench key={`${sessionRecord.id}|${sessionRecord.audio.importedAt}`} record={sessionRecord} onNextUnprepared={nextId ? () => select(nextId) : null} />
          ) : navRecord && !navRecord.audio ? (
            <div className="empty grow">
              <h2 className="truncate">"{navRecord.title}" has no audio yet</h2>
              <p>Acquire it or attach a file in the library first, or pick a record from the list.</p>
              <button type="button" className="btn" onClick={() => go('library')}>
                Go to the library
              </button>
            </div>
          ) : (
            <div className="empty grow">
              <span className="spinner" />
            </div>
          )}
        </>
      )}
      {blocked && (
        <ConfirmDialog
          title="Unsaved changes"
          message={
            <>
              <p>The changes to "{sessionRecord?.title ?? 'this record'}" could not be saved:</p>
              <p className="error-text">{blocked.error}</p>
              <p>Switch records anyway and lose them?</p>
            </>
          }
          confirmLabel="Discard changes"
          danger
          onConfirm={() => {
            const next = records.find((r) => r.id === blocked.target)
            setBlocked(null)
            if (next?.audio) openRecord(next)
          }}
          onClose={() => {
            setBlocked(null)
            if (sessionRecordId) go('prepare', { recordId: sessionRecordId })
          }}
        />
      )}
    </div>
  )
}

export default PrepareScreen
