/**
 * Smoke check of the Library screen's first-launch path: the empty library
 * offers "Add demo records", and the job's progress is shown in the screen
 * once the guide has made way for the first record.
 */
import { useDemoJob } from '@renderer/audio/demoJob'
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
    const button = await smokeWaitFor('the "Add demo records" button of the empty library', () =>
      document.querySelector<HTMLButtonElement>('[data-testid="library-add-demo"]'),
    )
    smokeAssert(!button.disabled, 'the "Add demo records" button is disabled although no job is running')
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
