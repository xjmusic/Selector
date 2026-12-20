/**
 * Smoke checks of the Library screen.
 *
 * - 'library-first-launch': the empty library is a place to put music, offers
 *   the demo crate second, and shows the demo job's progress.
 * - 'library-import-in-place': the same folder added without copying, the one question about
 *   where music lives, and "Copy into library instead".
 * - 'library-import-folder': a folder imported by path (the way a drop arrives)
 *   ends up as tagged, analysed records, and everything left out is accounted for.
 * - 'edition-limit': twelve tracks imported at once. The full edition takes them all and says nothing of a limit;
 *   the demo edition takes ten, says so once, and offers the full version.
 */
import { ensureAnalyzed, useAnalysis, useAnalysisQueue } from '@renderer/audio/analysisService'
import { useDemoJob } from '@renderer/audio/demoJob'
import { dismissImportResult, useImportJob } from '@renderer/state/importJob'
import { runImport } from './importFlow'
import { chooseImportMode, useImportChoice } from '@renderer/state/importChoice'
import { audioUrl } from '@shared/ipc'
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

// The demo edition's limit (src/shared/edition.ts), where a person meets it. One check for both editions, so that the
// full self-test proves the full edition has no trace of a limit and a demo build's run (scripts/smoke.mjs) proves
// the demo's: ten of the twelve get in, one line says why, one button leads to the full version.
registerSmokeCheck(
  'edition-limit',
  async () => {
    const api = window.selector.library
    const store = (): ReturnType<typeof useLibrary.getState> => useLibrary.getState()
    await store().init()
    smokeAssert(store().library.records.length === 0 && store().library.playlists.length === 0, 'the library is not empty: an earlier check left something behind')
    const info = await window.selector.app.getInfo()
    const limit = info.trackLimit

    // scripts/smoke.mjs wrote twelve tracks next to the library before the app started.
    const crate = `${store().library.libraryDir.replace(/[\\/][^\\/]+[\\/]?$/, '')}/smoke-import/Edition Crate`
    const previous = useNav.getState().screen
    const find = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const summaryText = (): string => find('library-import-summary')?.textContent ?? ''
    try {
      // Copied, so that the question about where music lives (the in-place check's business) is not asked here.
      const result = await runImport({ paths: [crate], mode: 'copy' })
      smokeAssert(result, `importing ${crate} returned nothing: is the fixture of scripts/smoke.mjs there?`)
      const leftOut = result.skipped.filter((skip) => skip.reason === 'demo-limit')

      if (limit === null) {
        // The full edition: all twelve, and not a word or a control about a limit anywhere.
        smokeAssert(result.imported.length === 12 && result.skipped.length === 0, `the full edition imported ${result.imported.length} of 12 (skipped: ${JSON.stringify(result.skipped)})`)
        await smokeWaitFor('the import summary', () => summaryText().includes('Imported 12.'))
        for (const id of ['library-import-limit', 'library-track-room', 'full-version-link']) smokeAssert(!find(id), `the full edition shows ${id}`)
        smokeAssert(!/demo holds/i.test(document.body.textContent ?? ''), 'the full edition speaks of what the demo holds')
        return
      }

      smokeAssert(limit === 10, `the demo edition reported a limit of ${limit}`)
      smokeAssert(result.imported.length === limit && leftOut.length === 12 - limit && result.skipped.length === leftOut.length, `the demo imported ${result.imported.length} of 12 (skipped: ${JSON.stringify(result.skipped)})`)
      // The first ten of the folder, in its order: which ones get in is not left to chance.
      const titles = result.imported.map((id) => store().library.records.find((record) => record.id === id)?.title)
      smokeAssert(titles.join() === Array.from({ length: limit }, (_, i) => `Edition Tune ${i + 1}`).join(), `the demo kept ${titles.join(', ')}`)

      // Said plainly, once: how many were added, what the demo holds, and one way to the full version.
      await smokeWaitFor('the import summary', () => summaryText().includes(`Imported ${limit}.`))
      const line = await smokeWaitFor('the line about the limit', () => find('library-import-limit'))
      smokeAssert(line.textContent === `The demo holds ${limit} tracks, so 2 were left out.`, `the line about the limit reads "${line.textContent}"`)
      const links = document.querySelectorAll<HTMLButtonElement>('[data-testid="library-import-summary"] [data-testid="full-version-link"]')
      smokeAssert(links.length === 1 && links[0].textContent === 'Get the full version', `the summary has ${links.length} links to the full version`)
      smokeAssert(/^https:\/\//.test(info.fullVersionUrl), `the full version's address is ${info.fullVersionUrl}`)
      const room = await smokeWaitFor('the count beside Add music', () => find('library-track-room'))
      smokeAssert(room.textContent?.includes(`${limit} of ${limit} tracks`), `the count beside Add music reads "${room.textContent}"`)

      // The main process is what holds the line: asked directly, it refuses in the same words, and nothing is added.
      const playlistId = result.playlistIds[0]
      const refused = await api
        .importBuffer(playlistId, { fileName: 'one more.wav', data: new Uint8Array(64).buffer, title: 'One More', artists: ['Smoke Artist'] })
        .then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)))
      smokeAssert(refused?.includes(`The demo holds ${limit} tracks, and this library is full.`), `an eleventh track was answered with ${JSON.stringify(refused)}`)
      smokeAssert((await api.get()).records.length === limit, 'the refused track left a record behind')

      // Room comes back with a track removed, and the count says so.
      await api.deleteRecord(result.imported[0])
      await smokeWaitFor('the count to go down', () => find('library-track-room')?.textContent?.includes(`${limit - 1} of ${limit} tracks`))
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

// Music left where the DJ keeps it (issue #13): the same folder, added without copying a byte, plays and is
// analysed through the media protocol like any other; the one question about where music lives is asked and
// remembered; and "Copy into library instead" takes a copy afterwards without losing anything.
registerSmokeCheck(
  'library-import-in-place',
  async () => {
    const api = window.selector.library
    const store = (): ReturnType<typeof useLibrary.getState> => useLibrary.getState()
    await store().init()
    smokeAssert(store().library.records.length === 0 && store().library.playlists.length === 0, 'the library is not empty: an earlier check left something behind')
    const crate = `${store().library.libraryDir.replace(/[\\/][^\\/]+[\\/]?$/, '')}/smoke-import/Smoke Crate`
    const previous = useNav.getState().screen
    const summaryText = (): string => document.querySelector('[data-testid="library-import-summary"]')?.textContent ?? ''
    const recordOf = (id: string) => store().library.records.find((r) => r.id === id)
    useNav.getState().go('library')
    try {
      // The question, as the first import of a new installation asks it: answered once, kept as the setting.
      smokeAssert(store().settings.importMode === undefined, `a fresh installation already has importMode ${store().settings.importMode}`)
      const asked = chooseImportMode()
      const dialog = await smokeWaitFor('the dialog that asks where music should live', () => document.querySelector<HTMLElement>('[data-testid="import-choice"]'))
      smokeAssert(dialog.querySelector<HTMLInputElement>('[data-testid="import-choice-reference"] input')?.checked, 'leaving files where they are is not the choice offered first')
      dialog.querySelector<HTMLInputElement>('[data-testid="import-choice-copy"] input')?.click()
      dialog.querySelector<HTMLInputElement>('[data-testid="import-choice-reference"] input')?.click()
      dialog.querySelector<HTMLButtonElement>('[data-testid="import-choice-confirm"]')?.click()
      smokeAssert((await asked) === 'reference', 'the dialog did not answer with the option that was picked')
      await smokeWaitFor('the choice to be saved', () => store().settings.importMode === 'reference')
      smokeAssert((await window.selector.settings.get()).importMode === 'reference', 'the main process did not keep the choice')

      // No mode given: the saved choice applies.
      const result = await runImport({ paths: [crate] })
      smokeAssert(result && result.mode === 'reference' && result.imported.length === 2, `adding ${crate} in place gave ${JSON.stringify(result)}`)
      await smokeWaitFor('the summary to say where the files are', () => summaryText().includes('Imported 2.') && summaryText().includes('The files stay where they are.'))
      const [first, second] = result.imported.map(recordOf)
      smokeAssert(first?.audio && second?.audio, 'the records are not in the library')
      for (const record of [first, second]) {
        smokeAssert(record.audio?.storage === 'referenced', `"${record.title}" was not left in place: ${JSON.stringify(record.audio)}`)
        smokeAssert(record.audio.reference?.path.includes('Smoke Crate'), `"${record.title}" points at ${record.audio.reference?.path}`)
      }
      smokeAssert(!store().library.audioStatus, `files that are there are reported as ${JSON.stringify(store().library.audioStatus)}`)

      // Served from where it is, and only as the audio the window believes it to be.
      const served = await fetch(audioUrl(first.id, first.audio.importedAt))
      smokeAssert(served.ok && Number(served.headers.get('content-length')) === first.audio.sizeBytes, `the file left in place was served as ${served.status}, ${served.headers.get('content-length')} bytes`)
      await served.arrayBuffer()
      const stale = await fetch(audioUrl(first.id, '1999-01-01T00:00:00.000Z'))
      smokeAssert(stale.status === 404, `audio was served under an identity the record does not have (${stale.status})`)
      // Analysed like any other record: decoded in the helper, straight from the DJ's folder.
      smokeAssert(await ensureAnalyzed(first), 'the file left in place was not analysed')
      const analysed = await smokeWaitFor('the detected tempo to reach the record', () => (recordOf(first.id)?.detectedBpm !== undefined ? recordOf(first.id) : undefined))
      smokeAssert(Math.abs((analysed.detectedBpm ?? 0) - 120) < 0.5, `a 120 BPM kick left in place was detected as ${analysed.detectedBpm} BPM`)

      // The other answer, for this import, after the fact.
      const copy = await smokeWaitFor('the button that copies this import into the library', () => document.querySelector<HTMLButtonElement>('[data-testid="library-import-copy"]'))
      copy.click()
      await smokeWaitFor('both records to be in the library', () => result.imported.every((id) => recordOf(id)?.audio && recordOf(id)?.audio?.storage === undefined), 20000)
      const kept = recordOf(first.id)
      smokeAssert(kept?.audio?.importedAt === first.audio.importedAt && kept.detectedBpm !== undefined && kept.analysisKey !== undefined, 'copying into the library lost the analysis')
      smokeAssert((await fetch(audioUrl(first.id, first.audio.importedAt))).ok, 'the copy in the library is not served')
      await smokeWaitFor('the button to go away once nothing is left in place', () => !document.querySelector('[data-testid="library-import-copy"]'))
    } finally {
      dismissImportResult()
      useImportChoice.getState().pending?.(null)
      await window.selector.settings.set({ importMode: null as unknown as undefined }).then((settings) => store().setSettings(settings)).catch(() => undefined)
      const { records, playlists } = await api.get()
      for (const record of records) await api.deleteRecord(record.id).catch(() => undefined)
      for (const playlist of playlists) await api.deletePlaylist(playlist.id).catch(() => undefined)
      await smokeWaitFor('the library to be empty again', () => store().library.records.length === 0 && store().library.playlists.length === 0)
      useNav.getState().go(previous)
    }
  },
  60000,
)
