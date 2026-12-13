/**
 * Smoke check of the welcome and the tutorial, run on the empty library of
 * the smoke run with the tutorial switched on for the duration of the check
 * (it is off for every other check, see store.ts):
 * welcome → Next → Get started → guide bar and ring on each screen → hide →
 * restore → milestone write → restart; everything put back afterwards.
 */
import { modalIsOpen } from '../components/keyTarget'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { enableOnboardingForSmoke, openWelcome, useOnboarding } from './store'

const q = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector)
const byTestId = <T extends Element = HTMLElement>(id: string): T | null => q<T>(`[data-testid="${id}"]`)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function key(target: Element, keyName: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }))
}

/** The ring is drawn around its target, a few pixels out: within `slack` px on every side. */
function ringAround(selector: string, slack = 8): boolean {
  const target = q(selector)?.getBoundingClientRect()
  const ring = byTestId('coach-ring')?.getBoundingClientRect()
  if (!target || !ring || ring.width === 0) return false
  return (
    Math.abs(ring.left - target.left) <= slack &&
    Math.abs(ring.top - target.top) <= slack &&
    Math.abs(ring.right - target.right) <= slack &&
    Math.abs(ring.bottom - target.bottom) <= slack
  )
}

registerSmokeCheck('onboarding', async () => {
  await useLibrary.getState().init()
  const { library } = useLibrary.getState()
  smokeAssert(library.records.length === 0, 'the onboarding check needs the empty library of a fresh smoke run')
  const previous = useNav.getState().screen

  // 1. Off under the smoke run: no welcome, no bar, nothing blocking the keyboard of the other checks.
  smokeAssert(!q('.modal-scrim'), 'a dialog is open at the start of the smoke run')
  smokeAssert(!byTestId('guide-bar'), 'the guide bar shows during the smoke run although the tutorial is off there')

  const api = window.selector.onboarding
  try {
    await api.update({ reset: true, welcomeSeen: false })
    enableOnboardingForSmoke(true)
    openWelcome()

    // 2. The welcome, page 1.
    const dialog = await smokeWaitFor('the welcome', () => byTestId('welcome'))
    smokeAssert(dialog.textContent?.includes('Welcome to XJ Selector'), `the welcome is titled "${dialog.querySelector('h2')?.textContent}"`)
    smokeAssert(dialog.querySelector('svg[role="img"]'), 'the welcome has no diagram')
    smokeAssert(dialog.textContent?.includes('Preprime Break → Prime Drop → Postprime Break'), 'the welcome does not name the three parts of a record')
    smokeAssert(modalIsOpen(), 'the welcome does not count as an open dialog, so screen shortcuts would act behind it')

    // 3. A stray click beside it does nothing; arrows, Esc and Enter move between the pages.
    const scrim = q('.modal-scrim')
    scrim?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await sleep(50)
    smokeAssert(byTestId('welcome'), 'a click beside the welcome closed it')
    key(byTestId('welcome') as Element, 'ArrowRight')
    const panels = await smokeWaitFor('page 2 with its three panels', () => (document.querySelectorAll('[data-testid="welcome-panel"]').length === 3 ? true : null))
    smokeAssert(panels, 'page 2 has no panels')
    const page2 = byTestId('welcome')?.textContent ?? ''
    for (const text of ['Import your music', 'Prepare each record', 'Play live', 'Your files, your responsibility']) smokeAssert(page2.includes(text), `page 2 does not say "${text}"`)
    key(byTestId('welcome') as Element, 'Escape')
    await smokeWaitFor('Esc to go back to page 1', () => byTestId('welcome-next'))
    key(byTestId('welcome') as Element, 'Enter')
    const start = await smokeWaitFor('Enter to go on to page 2', () => byTestId<HTMLButtonElement>('welcome-start'))
    useNav.getState().go('settings')
    start.click()

    // 4. Get started: the Library, the welcome remembered, step 1 with its ring on the drop zone.
    await smokeWaitFor('the welcome to close', () => !byTestId('welcome'))
    smokeAssert(useNav.getState().screen === 'library', `Get started went to ${useNav.getState().screen}, not the Library`)
    await smokeWaitFor('welcomeSeen to be saved', () => useOnboarding.getState().onboarding?.welcomeSeen)
    smokeAssert((await api.get()).welcomeSeen, 'welcomeSeen is not saved in the main process')
    const bar = await smokeWaitFor('the guide bar', () => byTestId('guide-bar'))
    smokeAssert(bar.textContent?.includes('1 of 5'), `the guide bar reads "${bar.textContent}"`)
    smokeAssert(byTestId('guide-bar-text')?.textContent?.includes('Import your music'), `the guide bar text reads "${byTestId('guide-bar-text')?.textContent}"`)
    smokeAssert(Math.round(bar.getBoundingClientRect().height) === 40, `the guide bar is ${bar.getBoundingClientRect().height} px tall, not 40`)
    await smokeWaitFor('the ring around the drop zone', () => ringAround('[data-tutorial="library-dropzone"]'), 3000)
    await smokeWaitFor('the callout beside the drop zone', () => byTestId('coach-callout')?.style.visibility !== 'hidden' && byTestId('coach-callout'))

    // 5. On another screen: "Next: …" with a button that goes there, and the ring on the rail item.
    for (const screen of ['prepare', 'perform', 'connections', 'settings'] as const) {
      useNav.getState().go(screen)
      await smokeWaitFor(`the guide bar on ${screen}`, () => byTestId('guide-bar-text')?.textContent?.startsWith('Next: import your music'))
      await smokeWaitFor(`the ring on the Library rail item while on ${screen}`, () => ringAround('[data-tutorial="rail-library"]'), 3000)
    }
    const go = byTestId<HTMLButtonElement>('guide-bar-action')
    smokeAssert(go?.textContent === 'Go to Library', `the bar's button reads "${go?.textContent}"`)
    go.click()
    await smokeWaitFor('the button to go to the Library', () => useNav.getState().screen === 'library')

    // 6. Hide all tutorial tips, through the bar's menu and its confirmation.
    byTestId<HTMLButtonElement>('guide-bar-menu')?.click()
    const hideItem = await smokeWaitFor('the Hide item of the bar menu', () => [...document.querySelectorAll<HTMLButtonElement>('.menu-item')].find((item) => item.textContent === 'Hide all tutorial tips'))
    hideItem.click()
    const confirm = await smokeWaitFor('the hide confirmation', () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((d) => d.textContent?.includes('Hide all tutorial tips?')))
    smokeAssert(confirm.textContent?.includes('Help → Show Tutorial Tips'), 'the confirmation does not say how to bring the tips back')
    smokeAssert(document.activeElement?.textContent === 'Keep tips', `"${document.activeElement?.textContent}" has the focus in the confirmation, not "Keep tips"`)
    const hideButton = [...confirm.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Hide tips')
    hideButton?.click()
    await smokeWaitFor('the bar and the ring to go', () => !byTestId('guide-bar') && !byTestId('coach-ring'))
    smokeAssert((await api.get()).tipsHidden, 'tipsHidden was not saved')

    // 7. Back, the way Help → Show Tutorial Tips does it.
    await api.update({ tipsHidden: false })
    await smokeWaitFor('the guide bar to come back', () => byTestId('guide-bar'))

    // 8. A milestone is stamped once, by the main process.
    const first = await api.update({ complete: ['demoWatched'] })
    const stamped = first.completed.demoWatched
    smokeAssert(typeof stamped === 'string' && Number.isFinite(Date.parse(stamped)), `the milestone was stamped ${JSON.stringify(stamped)}`)
    const second = await api.update({ complete: ['demoWatched'] })
    smokeAssert(second.completed.demoWatched === stamped, 'a second report of the milestone changed its time')
    await smokeWaitFor('the bar to follow the milestone', () => byTestId('guide-bar-text')?.textContent?.startsWith('That was six synthesized records'))

    // 9. Restart: progress gone, the welcome still counted as seen.
    const restarted = await api.update({ reset: true })
    smokeAssert(Object.keys(restarted.completed).length === 0 && restarted.welcomeSeen, 'restarting the tutorial did not forget the progress, or forgot the welcome')
    await smokeWaitFor('the bar to start over', () => byTestId('guide-bar-text')?.textContent?.startsWith('Import your music'))
  } finally {
    enableOnboardingForSmoke(false)
    await api.update({ reset: true }).catch(() => undefined)
    useNav.getState().go(previous)
  }
  await smokeWaitFor('the tutorial to be gone again', () => !byTestId('guide-bar') && !byTestId('coach-ring') && !q('.modal-scrim'))
  smokeAssert(!useOnboarding.getState().welcomeOpen, 'the welcome is still open')
})
