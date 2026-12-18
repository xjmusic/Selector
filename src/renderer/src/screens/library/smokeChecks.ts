/**
 * Smoke checks of the Library screen.
 *
 * - 'library-first-launch': the empty library is a place to put music, offers
 *   the demo crate second, and shows the demo job's progress.
 * - 'library-import-folder': a folder imported by path (the way a drop arrives)
 *   ends up as tagged, analysed records, and everything left out is accounted for.
 */
import { ensureAnalyzed, useAnalysis, useAnalysisQueue } from '@renderer/audio/analysisService'
import { useDemoJob } from '@renderer/audio/demoJob'
import { dismissImportResult, useImportJob } from '@renderer/state/importJob'
import { runImport } from './importFlow'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '@renderer/smoke'
import { useLibrary } from '@renderer/state/library'
import { useNav } from '@renderer/state/nav'

registerSmokeCheck('library-first-launch', async () => {
  await useLibrary.getState().init()
  const previous = useNav.getState().screen
  // The guide only shows for a library with nothing in it. The smoke run starts on an empty library and every check
  // removes what it made; this one never deletes anything itself, so it can do no harm if run against a real library.
  const { library } = useLibrary.getState()
  smokeAssert(
    library.records.length === 0 && library.playlists.length === 0,
    `the library is not empty (${library.records.length} records, ${library.playlists.length} playlists): an earlier check left something behind, or this is not a fresh library`,
  )

  useNav.getState().go('library')
  try {
    // Your own music first: the drop zone and its two pickers, then the demo crate.
    const zone = await smokeWaitFor('the drop zone of the empty library', () => document.querySelector<HTMLElement>('[data-testid="library-dropzone"]'))
    smokeAssert(zone.textContent?.includes('Drop a folder or files here'), `the drop zone reads "${zone.textContent}"`)
    smokeAssert(zone.textContent?.includes('your originals are never changed'), 'the drop zone does not say that the originals are left alone')
    for (const id of ['library-choose-files', 'library-choose-folder', 'library-import']) {
      smokeAssert(document.querySelector(`[data-testid="${id}"]`), `the empty library has no ${id} control`)
    }
    // The rail follows the work: Library, Prepare, Perform; services and settings after them.
    const rail = [...document.querySelectorAll<HTMLElement>('.rail [data-tutorial^="rail-"]')].map((item) => item.dataset.tutorial)
    smokeAssert(rail.join(',') === 'rail-library,rail-prepare,rail-perform,rail-connections,rail-settings', `the rail reads ${rail.join(',')}`)

    const button = await smokeWaitFor('the demo crate button of the empty library', () =>
      document.querySelector<HTMLButtonElement>('[data-testid="library-add-demo"]'),
    )
    smokeAssert(!button.disabled, 'the demo crate button is disabled although no job is running')
    smokeAssert(!document.querySelector('[data-testid="library-demo-progress"]'), 'the demo progress shows although no job is running')

    // The job itself is covered by the 'demo-records' check; here only that its state reaches this screen.
    useDemoJob.setState({ running: true, progress: { index: 2, total: 6, title: 'Low Tide', stage: 'analysing', fraction: 0.4 } })
    try {
      const banner = await smokeWaitFor('the demo progress banner', () => document.querySelector<HTMLElement>('[data-testid="library-demo-progress"]'))
      smokeAssert(banner.textContent?.includes('Low Tide (3 of 6)'), `the demo progress banner reads "${banner.textContent}"`)
      await smokeWaitFor('the button to be disabled while the job runs', () => document.querySelector<HTMLButtonElement>('[data-testid="library-add-demo"]')?.disabled)
    } finally {
      useDemoJob.setState({ running: false, progress: null })
    }
    await smokeWaitFor('the banner to go away', () => !document.querySelector('[data-testid="library-demo-progress"]'))
  } finally {
    useNav.getState().go(previous)
  }
})

registerSmokeCheck(
  'library-import-folder',
  async () => {
    const api = window.selector.library
    const store = (): ReturnType<typeof useLibrary.getState> => useLibrary.getState()
    await store().init()
    smokeAssert(store().library.records.length === 0 && store().library.playlists.length === 0, 'the library is not empty: an earlier check left something behind')

    // scripts/smoke.mjs wrote the folder next to the library before the app started.
    const crate = `${store().library.libraryDir.replace(/[\\/][^\\/]+[\\/]?$/, '')}/smoke-import/Smoke Crate`
    const previous = useNav.getState().screen
    const summaryText = (): string => document.querySelector('[data-testid="library-import-summary"]')?.textContent ?? ''
    // Started from another screen, as a drop anywhere on the window would be: the import brings the Library up.
    useNav.getState().go('settings')
    try {
      const result = await runImport({ paths: [crate] })
      smokeAssert(result, `importing ${crate} returned nothing: is the fixture of scripts/smoke.mjs there?`)
      smokeAssert(result.imported.length === 2, `imported ${result.imported.length} records, expected 2 (skipped: ${JSON.stringify(result.skipped)})`)
      smokeAssert(useNav.getState().screen === 'library', 'the import did not bring up the Library')

      await smokeWaitFor('the import summary', () => summaryText().includes('Imported 2.'))
      const expected = 'Skipped 4: 1 already in your library, 1 damaged or not really audio, 1 empty, 1 not audio.'
      smokeAssert(summaryText().includes(expected), `the import summary reads "${summaryText()}"`)
      smokeAssert(!useImportJob.getState().importId, 'the import job still counts as running')

      // A folder becomes a playlist of its name, selected; tags win over the file name, the file name over nothing.
      const playlist = await smokeWaitFor('the playlist named after the folder', () => store().library.playlists.find((p) => p.name === 'Smoke Crate'))
      smokeAssert(useNav.getState().playlistId === playlist.id, 'the new playlist is not the one being shown')
      const records = playlist.recordIds.map((id) => store().library.records.find((r) => r.id === id))
      const [first, tagged] = records
      smokeAssert(first && tagged && records.length === 2, `the playlist holds ${records.length} records`)
      smokeAssert(first.title === 'First Tune' && first.artists.join() === 'Smoke Artist', `the file name was read as "${first.title}" by "${first.artists.join()}"`)
      smokeAssert(tagged.title === 'Title From The Tag' && tagged.artists.join() === 'Tag Artist', `the tag was read as "${tagged.title}" by "${tagged.artists.join()}"`)

      const row = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`tr[data-record-id="${id}"]`)
      await smokeWaitFor('the imported rows', () => row(first.id) && row(tagged.id))
      smokeAssert(row(first.id)?.textContent?.includes('To prepare'), `the row of a new import reads "${row(first.id)?.textContent}"`)
      const tabs = [...document.querySelectorAll('.library-filters .tab')].map((tab) => tab.textContent?.replace(/\d+$/, '').trim())
      smokeAssert(tabs.join(',') === 'All,To prepare,Prepared', `the status tabs read ${tabs.join(',')}: "No audio" must stay away until a record lacks audio`)

      // The analysis line and the per-row state (the queue itself does not run under the smoke test).
      useAnalysisQueue.setState({ active: true, currentId: first.id, done: 0, total: 2 })
      useAnalysis.setState((state) => ({ jobs: { ...state.jobs, [first.id]: { phase: 'analysing', progress: 0.4 } } }))
      try {
        const strip = await smokeWaitFor('the analysis line', () => document.querySelector<HTMLElement>('[data-testid="library-analysis"]'))
        smokeAssert(strip.textContent?.includes('Analysing your music — 1 of 2'), `the analysis line reads "${strip.textContent}"`)
        await smokeWaitFor('the row to say it is being analysed', () => row(first.id)?.textContent?.includes('Analysing 40%'))
        await smokeWaitFor('the next row to say it is queued', () => row(tagged.id)?.querySelector('[data-testid="record-queued"]'))
      } finally {
        useAnalysisQueue.setState({ active: false, currentId: null, done: 0, total: 0 })
        useAnalysis.setState((state) => {
          const jobs = { ...state.jobs }
          delete jobs[first.id]
          return { jobs }
        })
      }
      await smokeWaitFor('the analysis line to go away', () => !document.querySelector('[data-testid="library-analysis"]'))

      // A failed analysis is remembered by the library and shown on the row with its reason.
      await api.setAnalysisFailure(tagged.id, 'Smoke: this file could not be decoded.')
      const failed = await smokeWaitFor('the failed row', () => row(tagged.id)?.querySelector<HTMLElement>('[data-testid="record-analysis-failed"]'))
      smokeAssert(failed.title.includes('could not be decoded') && row(tagged.id)?.textContent?.includes('could not be decoded'), 'the failed row does not give the reason')
      await api.setAnalysisFailure(tagged.id, null)
      await smokeWaitFor('the failure to be forgotten', () => !row(tagged.id)?.querySelector('[data-testid="record-analysis-failed"]'))

      // The real thing, on a real file: tempo and length reach the row before anyone opens Prepare.
      const analysis = await ensureAnalyzed(first)
      smokeAssert(analysis, 'the imported file was not analysed')
      const analysed = await smokeWaitFor('the detected tempo to reach the record', () => {
        const record = store().library.records.find((r) => r.id === first.id)
        return record?.detectedBpm !== undefined ? record : undefined
      })
      smokeAssert(Math.abs((analysed.detectedBpm ?? 0) - 120) < 0.5, `a 120 BPM kick was detected as ${analysed.detectedBpm} BPM`)
      await smokeWaitFor('tempo and length in the row', () => {
        const cells = row(first.id)?.textContent ?? ''
        return cells.includes('120') && cells.includes('0:16')
      })

      // Double-click (or Enter) on a row opens it in Prepare. Tried on the record that is already analysed: Prepare
      // would start analysing the other one, and this check deletes its records before that could finish.
      row(first.id)?.querySelector('.record-title')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      smokeAssert(useNav.getState().screen === 'prepare' && useNav.getState().recordId === first.id, 'double-clicking a row did not open the record in Prepare')
      useNav.getState().go('library', { recordId: undefined })
      const focusable = await smokeWaitFor('the row again', () => row(first.id))
      focusable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      smokeAssert(useNav.getState().screen === 'prepare' && useNav.getState().recordId === first.id, 'Enter on a row did not open the record in Prepare')
      useNav.getState().go('library', { recordId: undefined })
      await smokeWaitFor('the Library again', () => row(first.id))
      // A click on a control inside the row is the control's own business.
      row(tagged.id)?.querySelector('[data-testid="record-select"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      smokeAssert(useNav.getState().screen === 'library', 'double-clicking a checkbox opened Prepare')

      // The same folder again: nothing is copied twice, and it says so.
      const again = await runImport({ paths: [crate] })
      smokeAssert(again && again.imported.length === 0 && again.alreadyInLibrary.length === 3, `re-importing gave ${JSON.stringify(again)}`)
      await smokeWaitFor('the second summary', () => summaryText().includes('Nothing was imported.') && summaryText().includes('3 already in your library'))
      smokeAssert(store().library.records.length === 2, `the library holds ${store().library.records.length} records after importing the folder twice`)
    } finally {
      dismissImportResult()
      const { records, playlists } = await api.get()
      for (const record of records) await api.deleteRecord(record.id).catch(() => undefined)
      for (const playlist of playlists) await api.deletePlaylist(playlist.id).catch(() => undefined)
      await smokeWaitFor('the library to be empty again', () => store().library.records.length === 0 && store().library.playlists.length === 0)
      useNav.getState().go(previous)
    }
  },
  60000,
)
