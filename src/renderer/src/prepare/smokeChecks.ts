/**
 * Smoke check for the Prepare screen: a record goes through the real
 * workflow — the session store, the editing reducers, autosave through the
 * bridge, "Confirm prepared" — and must come out `prepared`. Then the short
 * way, on the screen itself: suggested Drops and Breaks appear on a record
 * with no markers, one press picks the Prime Drop, one confirms. Registered
 * when the screen module is loaded (App imports it at start-up).
 */
import { beatCountFor, beatToSec } from '@core/grid'
import { analyzeStructure } from '@core/structure'
import type { RecordId, SelectorRecord } from '@shared/types'
import { seratoBeatGrid, seratoMarkers2, wavWithSerato } from '@shared/testing/seratoFixtures'
import { analyzeRecordNow, getAnalysisCached, getWaveformCached, loadWaveform } from '../audio/analysisService'
import { createDemoRecords, demoSynthOptions, type DemoSpec } from '../audio/demo'
import { getDspClient } from '../audio/dspClient'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { statusOf, useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { Audition } from './audition'
import { clicksBetween } from './metronome'
import { addMarker, deleteMarker, moveMarker, setGrid, setMarkerLabel, setPrimeDrop } from './prepEdit'
import { acceptQuick, planQuickAccept } from './quickAccept'
import { closeRecord, confirmPrepared, currentPrep, editPrep, flushSave, isDirty, openRecord, redoEdit, setAutoNext, undoEdit, usePrepare } from './session'
import { buildPyramid, sampleEnvelope } from './waveformLod'

const recordOf = (recordId: RecordId): SelectorRecord | undefined => useLibrary.getState().library.records.find((r) => r.id === recordId)

registerSmokeCheck(
  'prepare',
  async () => {
    const api = window.selector.library
    await useLibrary.getState().init()
    const spec: DemoSpec = {
      title: 'Smoke Prepare',
      bpm: 126,
      keyTonic: 9,
      mode: 'minor',
      seed: 11,
      structure: [
        { kind: 'intro', bars: 2 },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 4, prime: true },
        { kind: 'break', bars: 2 },
        { kind: 'drop', bars: 2 },
        { kind: 'outro', bars: 2 },
      ],
    }
    // Long enough to have phrases: the suggestions work on 4-bar phrases and leave very short records alone.
    const longSpec: DemoSpec = {
      title: 'Smoke Suggest',
      bpm: 128,
      keyTonic: 2,
      mode: 'minor',
      seed: 23,
      structure: [
        { kind: 'intro', bars: 8 },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16, prime: true },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 8 },
        { kind: 'outro', bars: 8 },
      ],
    }
    const autoNextBefore = usePrepare.getState().autoNext
    const nav = useNav.getState()
    const navBefore = { screen: nav.screen, recordId: nav.recordId }
    let playlistId: string | undefined
    const audition = new Audition()
    try {
      playlistId = await createDemoRecords({ specs: [spec, longSpec], playlistName: `Smoke prepare ${Date.now()}` })
      const recordId = useLibrary.getState().library.playlists.find((p) => p.id === playlistId)?.recordIds[0]
      smokeAssert(recordId, 'the demo record was not created')
      const demo = recordOf(recordId)
      smokeAssert(demo?.audio && statusOf(demo) === 'prepared', 'the demo record did not arrive prepared')
      const truth = demo.prep
      const truthGrid = truth.grid
      const primeBeat = truth.markers.find((m) => m.id === truth.primeDropMarkerId)?.beat
      smokeAssert(truthGrid && primeBeat !== undefined, 'the demo record has no grid or Prime Drop')

      // --- the session: wipe the labels, as if the record had just been acquired ---
      openRecord(demo)
      for (const marker of truth.markers) editPrep((prep) => deleteMarker(prep, marker.id))
      smokeAssert(currentPrep().markers.length === 0 && !currentPrep().confirmed, 'deleting the labels did not withdraw the confirmation')
      smokeAssert(isDirty(usePrepare.getState()), 'the session does not know it has unsaved edits')
      smokeAssert(await flushSave(), `the draft could not be saved: ${usePrepare.getState().saveError}`)
      await smokeWaitFor('the unconfirmed draft to reach the library', () => {
        const record = recordOf(recordId)
        return record !== undefined && statusOf(record) === 'acquired' && record.prep.markers.length === 0
      })

      // --- a grid edit and its undo, through the history ---
      editPrep((prep) => setGrid(prep, { bpm: truthGrid.bpm + 0.5, firstBeatSec: truthGrid.firstBeatSec }))
      smokeAssert(currentPrep().grid?.bpm === truthGrid.bpm + 0.5, 'the grid edit was not applied')
      undoEdit()
      smokeAssert(currentPrep().grid?.bpm === truthGrid.bpm, 'undo did not restore the grid')
      redoEdit()
      undoEdit()

      // --- label it again through the reducers; one label goes down wrong and is dragged into place ---
      const invalid = analyzeStructure(currentPrep(), beatCountFor(truthGrid, demo.audio.durationSec ?? 0))
      smokeAssert(!invalid.valid && invalid.issues.some((issue) => issue.code === 'prime.missing'), 'an unlabelled record passed validation')
      let primeId: string | undefined
      for (const marker of truth.markers) {
        const misplaced = marker.beat === primeBeat ? marker.beat + 1 : marker.beat
        let added: string | undefined
        editPrep((prep) => {
          const result = addMarker(prep, misplaced, marker.kind)
          added = result.markerId
          return result.prep
        })
        smokeAssert(added, `a ${marker.kind} could not be added at beat ${misplaced}`)
        if (marker.beat === primeBeat) primeId = added
      }
      smokeAssert(primeId, 'the Prime Drop label was not created')
      const prime = primeId
      editPrep((prep) => moveMarker(prep, prime, primeBeat), { key: 'smoke-drag' })
      editPrep((prep) => setPrimeDrop(prep, prime))
      const prep = currentPrep()
      smokeAssert(prep.markers.length === truth.markers.length && prep.primeDropMarkerId === prime, 'the labels were not all restored')
      const structure = analyzeStructure(prep, beatCountFor(truthGrid, demo.audio.durationSec ?? 0))
      smokeAssert(structure.valid && structure.prime?.primeDropBeat === primeBeat, `the relabelled record is not valid: ${structure.issues.map((i) => i.code).join(', ')}`)
      smokeAssert(
        structure.sections.some((s) => s.role === 'preprime-break') && structure.sections.some((s) => s.role === 'postprime-break'),
        'the Preprime and Postprime Breaks were not derived',
      )

      // --- confirm ---
      await confirmPrepared()
      const confirmed = recordOf(recordId)
      smokeAssert(confirmed && statusOf(confirmed) === 'prepared', `after Confirm prepared the record is ${confirmed ? statusOf(confirmed) : 'missing'}`)
      smokeAssert(confirmed.prep.confirmed && confirmed.prep.markers.length === truth.markers.length, 'the confirmed preparation in the library is not the one that was edited')
      smokeAssert(currentPrep().confirmed && !isDirty(usePrepare.getState()), 'the session is not clean after confirming')
      const analysis = getAnalysisCached(recordId)
      smokeAssert(analysis && analyzeStructure(confirmed.prep, analysis.beatCount, analysis).sections.every((s) => s.beats === 0 || s.energy), 'sections have no energy after confirming')

      // --- what the canvases draw from ---
      const waveform = getWaveformCached(recordId) ?? (await loadWaveform(recordId))
      smokeAssert(waveform && waveform.low.length > 0, 'the waveform is missing')
      const pyramid = buildPyramid(waveform)
      const envelope = new Float32Array(600)
      sampleEnvelope(pyramid, 'low', 0, waveform.durationSec / envelope.length, envelope)
      smokeAssert(envelope.some((v) => v > 0.2), 'the low band of the overview is empty')

      // --- the audible check: the original audio decodes, plays, and its clicks follow the grid ---
      const audio = await audition.load(recordId, confirmed.audio?.importedAt, confirmed.title, confirmed.audio ? { facts: confirmed.audio } : {})
      smokeAssert(audio && Math.abs(audio.durationSec - waveform.durationSec) < 0.05 && audio.peak > 0.05, 'the audition did not decode the audio')
      const meter = confirmed.prep.meter
      smokeAssert(meter, 'the confirmed preparation has no meter')
      audition.gridSource = () => ({ grid: truthGrid, meter, beatCount: analysis.beatCount })
      const clicks = clicksBetween(truthGrid, meter, 0, audio.durationSec, analysis.beatCount)
      smokeAssert(clicks.length === analysis.beatCount && clicks[0].accent && !clicks[1].accent, 'the metronome does not follow the grid')
      audition.seek(1)
      // While a session is live the audition must stay silent: it would sound over the mix on the same output.
      audition.setBlocked('a session is live')
      await audition.play()
      smokeAssert(!audition.playing, 'the audition started although it was blocked by a live session')
      audition.setBlocked(null)
      if ((await window.selector.app.getInfo()).smokeNoAudio) {
        // Playing needs a running audio output, and this run was told there is none. Said out loud, so that a
        // green run is never read as "the audition was heard to advance".
        console.info('[prepare-smoke] SELECTOR_SMOKE_NO_AUDIO=1: the audition is not played; its decoding and its click grid were checked above.')
        smokeAssert(!audition.playing && audition.position() === 1, 'the audition did not seek while paused')
      } else {
        await audition.play()
        smokeAssert(audition.playing, 'the audition did not start')
        await smokeWaitFor('the audition to advance', () => audition.position() > 1.1, 3000)
        audition.pause()
        smokeAssert(!audition.playing && audition.position() > 1.1, 'the audition did not pause where it was')
      }

      // --- the screen itself mounts on this record ---
      useNav.getState().go('prepare', { recordId })
      await smokeWaitFor('the Prepare workbench to mount', () => document.querySelector('[data-testid="prepare-detail-canvas"]'), 5000)
      await smokeWaitFor('the screen to show the record as prepared', () => {
        const button = document.querySelector<HTMLButtonElement>('[data-testid="prepare-confirm"]')
        return button?.disabled === true && button.textContent?.includes('Prepared')
      })
      const bpmField = document.querySelector<HTMLInputElement>('[data-testid="prepare-bpm"]')
      smokeAssert(bpmField?.value === truthGrid.bpm.toFixed(2), `the BPM field shows ${bpmField?.value}, expected ${truthGrid.bpm.toFixed(2)}`)
      smokeAssert(document.querySelectorAll('[data-testid="prepare-markers"] tbody tr').length === truth.markers.length, 'the label table does not list every label')
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="prepare-detail-canvas"]')
      smokeAssert(canvas && canvas.width > 1 && canvas.height > 1, 'the detail canvas has no size')

      // --- a drag whose pointerup is lost ends on the next move; it does not go on editing the grid ---
      smokeAssert(!document.querySelector('[data-testid="prepare-audition-blocked"]'), 'the audition is shown as blocked although no session is playing')
      await smokeWaitFor('the workbench to hold the record', () => usePrepare.getState().recordId === recordId && currentPrep().grid !== undefined)
      const firstBeat = (): number => currentPrep().grid?.firstBeatSec ?? Number.NaN
      const rect = canvas.getBoundingClientRect()
      const send = (type: string, dx: number, buttons: number): void => {
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: rect.left + 200 + dx, clientY: rect.top + 4 }))
      }
      const untouched = firstBeat()
      // On the ruler: a drag there slides the grid.
      send('pointerdown', 0, 1)
      send('pointermove', 30, 1)
      const dragged = firstBeat()
      smokeAssert(dragged !== untouched, 'dragging the ruler did not move the grid')
      // No pointerup arrives; the mouse then moves with no button held.
      send('pointermove', 90, 0)
      send('pointermove', 150, 0)
      smokeAssert(firstBeat() === dragged, `the grid kept following the mouse after the button was released (first beat ${dragged} → ${firstBeat()})`)
      send('pointerup', 150, 0)
      undoEdit()
      smokeAssert(firstBeat() === untouched, 'undo did not take the ruler drag back')

      // --- the step strip tells the truth: all done on a prepared record, back to Confirm after an edit ---
      const strip = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-tutorial="prepare-steps"]')
      const segments = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-tutorial^="prepare-step-"]')].map((e) => `${e.dataset.tutorial}:${e.dataset.state}`)
      await smokeWaitFor('the step strip to show a prepared record as done', () => strip()?.dataset.step === 'done')
      smokeAssert(
        segments().join(' ') === 'prepare-step-grid:done prepare-step-prime:done prepare-step-breaks:done prepare-step-confirm:done',
        `the step strip of a prepared record reads "${segments().join(' ')}"`,
      )
      for (const anchor of ['prepare-play', 'prepare-click', 'prepare-grid', 'prepare-detail', 'prepare-markers', 'prepare-verdict', 'prepare-confirm', 'prepare-next']) {
        smokeAssert(document.querySelector(`[data-tutorial="${anchor}"]`), `the tutorial anchor "${anchor}" is missing from the Prepare screen`)
      }
      editPrep((prep) => setMarkerLabel(prep, prep.markers[0].id, 'smoke'))
      await smokeWaitFor('an edit to bring the strip back to Confirm', () => strip()?.dataset.step === 'confirm')
      smokeAssert(segments()[3] === 'prepare-step-confirm:current', `after an edit the strip reads "${segments().join(' ')}"`)
      undoEdit()
      smokeAssert(await flushSave(), `the draft could not be saved: ${usePrepare.getState().saveError}`)

      // --- the short way: suggestions on a record with no markers, pick the Prime Drop, confirm ---
      const longId = useLibrary.getState().library.playlists.find((p) => p.id === playlistId)?.recordIds[1]
      smokeAssert(longId, 'the second demo record was not created')
      const long = recordOf(longId)
      const longGrid = long?.prep.grid
      const longPrimeBeat = long?.prep.markers.find((m) => m.id === long.prep.primeDropMarkerId)?.beat
      smokeAssert(long?.audio && longGrid && long.prep.meter && longPrimeBeat !== undefined, 'the second demo record has no grid or Prime Drop')
      // As it would arrive from a download: a grid, and nothing marked.
      await api.savePrep(longId, { grid: longGrid, meter: long.prep.meter, markers: [], confirmed: false })
      await smokeWaitFor('the unmarked record to reach the library', () => {
        const record = recordOf(longId)
        return record !== undefined && statusOf(record) === 'acquired' && record.prep.markers.length === 0
      })
      setAutoNext(false)
      useNav.getState().go('prepare', { recordId: longId })
      const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-testid="prepare-markers"] tbody tr')]
      await smokeWaitFor('suggested Drops and Breaks to be placed on the record with no markers', () => usePrepare.getState().recordId === longId && rows().length >= 3, 30000)
      smokeAssert(rows().every((row) => row.dataset.suggested === 'true'), 'a placed suggestion is not marked as suggested')
      smokeAssert(document.querySelector('[data-testid="prepare-suggest-bar"]'), 'nothing on the screen says the markers are suggestions')
      smokeAssert(currentPrep().primeDropMarkerId === undefined && !currentPrep().confirmed, 'the suggestions chose a Prime Drop or confirmed the record: only the human may')
      smokeAssert(
        currentPrep().markers.some((m) => m.kind === 'drop' && m.beat === longPrimeBeat),
        `no Drop was suggested on the true drop (beat ${longPrimeBeat}): ${currentPrep().markers.map((m) => `${m.kind}@${m.beat}`).join(' ')}`,
      )
      smokeAssert(strip()?.dataset.step === 'grid', `a fresh record starts at step "${strip()?.dataset.step}", expected the grid`)
      const press = (testId: string): void => {
        const button = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
        smokeAssert(button && !button.disabled, `the button "${testId}" is missing or disabled`)
        button.click()
      }
      press('prepare-grid-ok')
      await smokeWaitFor('the strip to move on to the favourite part', () => strip()?.dataset.step === 'prime')
      // The needle drop: one click on the overview strip, a few bars into the favourite drop.
      await smokeWaitFor('the audio of the second record to be ready', () => !document.querySelector<HTMLButtonElement>('[data-testid="prepare-play"]')?.disabled, 20000)
      const overview = document.querySelector<HTMLCanvasElement>('[data-testid="prepare-overview-canvas"]')
      smokeAssert(overview && long.audio.durationSec, 'the overview strip is missing')
      const targetSec = beatToSec(longGrid, longPrimeBeat + 4 * long.prep.meter.beatsPerBar)
      const box = overview.getBoundingClientRect()
      const point = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: box.left + (targetSec / long.audio.durationSec) * box.width, clientY: box.top + box.height / 2 }
      overview.dispatchEvent(new PointerEvent('pointerdown', { ...point, buttons: 1 }))
      overview.dispatchEvent(new PointerEvent('pointerup', { ...point, buttons: 0 }))
      press('prepare-pick-prime')
      const picked = currentPrep()
      const pickedPrime = picked.markers.find((m) => m.id === picked.primeDropMarkerId)
      smokeAssert(pickedPrime?.beat === longPrimeBeat, `a click on the overview and "This is my favourite part" chose beat ${pickedPrime?.beat}, expected ${longPrimeBeat}`)
      smokeAssert(!pickedPrime.suggested, 'the Prime Drop the human chose is still marked as a suggestion')
      await smokeWaitFor('the Preprime and Postprime Breaks to be shown at once', () => {
        const text = rows().map((row) => row.textContent ?? '').join(' ')
        return /Preprime/i.test(text) && /Postprime/i.test(text)
      })
      // The Breaks around it are still suggestions: the step waits for the human to say they sound right, never ticks itself.
      await smokeWaitFor('the strip to ask about the suggested Breaks', () => strip()?.dataset.step === 'breaks')
      const breaksAction = document.querySelector<HTMLButtonElement>('[data-testid="prepare-breaks-action"]')
      smokeAssert(breaksAction?.textContent?.includes('Breaks sound right'), `the Breaks step offers "${breaksAction?.textContent ?? 'nothing'}", expected "Breaks sound right"`)
      press('prepare-breaks-action')
      await smokeWaitFor('the strip to reach Confirm', () => strip()?.dataset.step === 'confirm')
      smokeAssert(recordOf(longId) && statusOf(recordOf(longId) as SelectorRecord) === 'acquired', 'the record became prepared without Confirm')
      press('prepare-confirm')
      await smokeWaitFor('the record to be prepared after Confirm', () => {
        const record = recordOf(longId)
        return record !== undefined && statusOf(record) === 'prepared'
      }, 20000)
      smokeAssert(recordOf(longId)?.prep.markers.every((m) => !m.suggested), 'a confirmed record still carries markers flagged as suggestions')
      await smokeWaitFor('the strip to show the record as done', () => strip()?.dataset.step === 'done')
    } finally {
      setAutoNext(autoNextBefore)
      audition.dispose()
      useNav.getState().go(navBefore.screen, { recordId: navBefore.recordId })
      await flushSave().catch(() => false)
      closeRecord()
      if (playlistId) {
        const playlist = (await api.get()).playlists.find((p) => p.id === playlistId)
        for (const id of playlist?.recordIds ?? []) await api.deleteRecord(id).catch(() => undefined)
        await api.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  60000,
)

/**
 * "Accept suggestions" for records nobody has opened: a crate imported a minute ago is playable without
 * forty trips through Prepare, every record so prepared says it was not heard, and the suggestion lands
 * the Prime Drop on the record's real drop.
 */
registerSmokeCheck(
  'quick-accept',
  async () => {
    const api = window.selector.library
    await useLibrary.getState().init()
    const spec: DemoSpec = {
      title: 'Smoke Quick',
      bpm: 124,
      keyTonic: 5,
      mode: 'minor',
      seed: 31,
      structure: [
        { kind: 'intro', bars: 8 },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16, prime: true },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 8 },
        { kind: 'outro', bars: 8 },
      ],
    }
    const nav = useNav.getState()
    const navBefore = { screen: nav.screen, recordId: nav.recordId }
    let playlistId: string | undefined
    try {
      playlistId = await createDemoRecords({ specs: [spec], playlistName: `Smoke quick ${Date.now()}` })
      const recordId = useLibrary.getState().library.playlists.find((p) => p.id === playlistId)?.recordIds[0]
      smokeAssert(recordId, 'the demo record was not created')
      const demo = recordOf(recordId)
      const truthGrid = demo?.prep.grid
      const truthPrime = demo?.prep.markers.find((m) => m.id === demo.prep.primeDropMarkerId)
      smokeAssert(demo?.audio && truthGrid && truthPrime, 'the demo record has no grid or Prime Drop')
      // As it would arrive from an import: analysed, nothing set by a human.
      await api.savePrep(recordId, { markers: [], confirmed: false })
      await smokeWaitFor('the record to arrive unprepared', () => {
        const record = recordOf(recordId)
        return record !== undefined && statusOf(record) !== 'prepared' && record.prep.grid === undefined
      })
      const plan = planQuickAccept([recordOf(recordId) as SelectorRecord], getAnalysisCached)
      smokeAssert(plan.ready.length === 1, `the record was not offered for quick preparation: ${plan.refused.map((r) => r.reason).join('; ') || (plan.waiting.length ? 'still waiting for its analysis' : 'no reason')}`)
      const result = await acceptQuick(plan.ready)
      smokeAssert(result.accepted.length === 1, `the suggestions were not accepted: ${result.refused.map((r) => r.reason).join('; ')}`)
      await smokeWaitFor('the record to be prepared, marked as not heard', () => {
        const record = recordOf(recordId)
        return record !== undefined && statusOf(record) === 'prepared' && record.prep.quick === true
      })
      const quick = recordOf(recordId) as SelectorRecord
      const prime = quick.prep.markers.find((m) => m.id === quick.prep.primeDropMarkerId)
      const grid = quick.prep.grid
      smokeAssert(prime && grid, 'the accepted record has no Prime Drop or grid')
      const primeSec = beatToSec(grid, prime.beat)
      const truthSec = beatToSec(truthGrid, truthPrime.beat)
      smokeAssert(Math.abs(primeSec - truthSec) < 0.05, `the accepted Prime Drop is at ${primeSec.toFixed(2)} s, the record's drop at ${truthSec.toFixed(2)} s`)
      // Opened in Prepare it says it was not heard, and the grid step asks for a listen.
      useNav.getState().go('prepare', { recordId })
      await smokeWaitFor('the Prepare screen to say the record was accepted unheard', () => document.querySelector('[data-testid="prepare-quick-notice"]'), 10000)
      smokeAssert(document.querySelector<HTMLElement>('[data-tutorial="prepare-steps"]')?.dataset.step === 'grid', 'a record accepted unheard shows its grid as checked')
    } finally {
      useNav.getState().go(navBefore.screen, { recordId: navBefore.recordId })
      await flushSave().catch(() => false)
      closeRecord()
      if (playlistId) {
        const playlist = (await api.get()).playlists.find((p) => p.id === playlistId)
        for (const id of playlist?.recordIds ?? []) await api.deleteRecord(id).catch(() => undefined)
        await api.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  60000,
)

/**
 * A record that carries what Serato DJ wrote into its file: its tempo is offered in Prepare, and the DJ's
 * cue points become the suggested labels. The cue in the middle of the intro is the proof: the audio does
 * not change there, so nothing but the cue can have put a label on that bar.
 */
registerSmokeCheck(
  'serato-import',
  async () => {
    const api = window.selector.library
    await useLibrary.getState().init()
    const spec: DemoSpec = {
      title: 'Smoke Serato',
      bpm: 126,
      keyTonic: 5,
      mode: 'minor',
      seed: 31,
      structure: [
        { kind: 'intro', bars: 16 },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16, prime: true },
        { kind: 'break', bars: 8 },
        { kind: 'drop', bars: 16 },
        { kind: 'outro', bars: 8 },
      ],
    }
    const autoNextBefore = usePrepare.getState().autoNext
    const nav = useNav.getState()
    const navBefore = { screen: nav.screen, recordId: nav.recordId }
    let playlistId: string | undefined
    try {
      const track = await getDspClient().synth(demoSynthOptions(spec), { wav: true })
      smokeAssert(track.wav && track.primeDropBeat !== undefined, 'the test record could not be synthesized')
      const beatsPerBar = 4
      // On Serato's MP3 timeline positions sit some tens of milliseconds late; the app must still find the beat.
      const lateMs = 40
      const msOfBeat = (beat: number): number => Math.round(beatToSec(track.grid, beat) * 1000) + lateMs
      const mixInBeat = 8 * beatsPerBar
      const tagged = wavWithSerato(new Uint8Array(track.wav), {
        'Serato BeatGrid': seratoBeatGrid({ sec: track.grid.firstBeatSec + lateMs / 1000, bpm: track.grid.bpm }),
        'Serato Markers2': seratoMarkers2([
          { index: 0, ms: msOfBeat(mixInBeat), name: 'mix in' },
          { index: 1, ms: msOfBeat(track.primeDropBeat) },
        ]),
      })
      const playlist = await api.createLocalPlaylist(`Smoke serato ${Date.now()}`)
      playlistId = playlist.id
      const imported = await api.importBuffer(playlist.id, { fileName: 'Smoke Serato.wav', data: tagged.buffer.slice(tagged.byteOffset, tagged.byteOffset + tagged.byteLength) as ArrayBuffer, title: spec.title, artists: ['Selector'] })
      const recordId = imported.id
      smokeAssert(imported.serato?.bpm === track.grid.bpm, `Serato's tempo was not read at import: ${JSON.stringify(imported.serato)}`)
      smokeAssert(imported.serato.cues.length === 2 && imported.serato.cues[0].name === 'mix in', `Serato's cues were not read at import: ${JSON.stringify(imported.serato.cues)}`)
      await smokeWaitFor('the record with Serato data to reach the library', () => recordOf(recordId)?.serato !== undefined)

      await analyzeRecordNow(recordId)
      setAutoNext(false)
      useNav.getState().go('prepare', { recordId })
      const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-testid="prepare-markers"] tbody tr')]
      await smokeWaitFor('suggestions to be placed on the record from Serato', () => usePrepare.getState().recordId === recordId && rows().length >= 3, 30000)
      const prep = currentPrep()
      const grid = prep.grid
      smokeAssert(grid && Math.abs(grid.bpm - track.grid.bpm) < 0.05, `the grid in Prepare is at ${grid?.bpm} BPM, expected ${track.grid.bpm}`)
      const beatOf = (trueBeat: number): number => Math.round(((beatToSec(track.grid, trueBeat) - grid.firstBeatSec) * grid.bpm) / 60)
      const said = prep.markers.map((m) => `${m.kind}@${m.beat}${m.label ? `(${m.label})` : ''}`).join(' ')
      const mixIn = prep.markers.find((m) => m.beat === beatOf(mixInBeat))
      smokeAssert(mixIn?.kind === 'break' && mixIn.label === 'mix in' && mixIn.suggested, `the cue named "mix in" did not become a suggested Break on its beat (${beatOf(mixInBeat)}): ${said}`)
      smokeAssert(prep.markers.some((m) => m.kind === 'drop' && m.beat === beatOf(track.primeDropBeat as number)), `no Drop on the beat of the second cue (${beatOf(track.primeDropBeat)}): ${said}`)
      smokeAssert(prep.primeDropMarkerId === undefined && !prep.confirmed, 'cue points chose a Prime Drop or confirmed the record: only the human may')
      const bar = document.querySelector<HTMLElement>('[data-testid="prepare-suggest-bar"]')
      smokeAssert(bar?.textContent?.includes('2 of these are on your Serato cue points'), `the suggestion bar does not say the cues were used: "${bar?.textContent ?? ''}"`)
    } finally {
      setAutoNext(autoNextBefore)
      useNav.getState().go(navBefore.screen, { recordId: navBefore.recordId })
      await flushSave().catch(() => false)
      closeRecord()
      if (playlistId) {
        const playlist = (await api.get()).playlists.find((p) => p.id === playlistId)
        for (const id of playlist?.recordIds ?? []) await api.deleteRecord(id).catch(() => undefined)
        await api.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  60000,
)
