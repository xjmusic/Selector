/**
 * Smoke check of opt-in usage reporting, as far as a self-test can see it. The smoke run has no reporting client
 * (it is not a packaged build, and a self-test never gets one: src/main/usageReporting.ts), so nothing here can
 * be counted or sent. It checks what such a build must do: say that it reports nothing, ask nothing, accept the
 * closed list of events and refuse anything else. Then it shows the window the state of a build that does report
 * (pinned in the store, never in the main process) to see the question and the full Privacy section on screen.
 */
import type { UsageEvent, UsagePrivacy } from '@shared/usage'
import { USAGE_EVENTS } from '@shared/usage'
import { modalIsOpen } from '../components/keyTarget'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { QUESTION_DELAY_MS, pinUsageForSmoke, refreshPrivacy, useUsage } from './store'

const byTestId = <T extends Element = HTMLElement>(id: string): T | null => document.querySelector<T>(`[data-testid="${id}"]`)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const rejects = async (run: () => Promise<unknown>): Promise<string | null> => {
  try {
    await run()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

registerSmokeCheck(
  'usage',
  async () => {
    await useLibrary.getState().init()
    const api = window.selector.usage
    const previous = useNav.getState().screen

    try {
      // 1. This build reports nothing, and says so.
      const real = await api.getPrivacy()
      smokeAssert(real.available === false, 'a self-test run has a usage reporting client')
      smokeAssert(real.state === 'DISABLED' && !real.needsConsent && !real.sharing, `reporting is ${real.state}, needsConsent ${real.needsConsent}, sharing ${real.sharing}`)
      smokeAssert(real.preview === null && real.lastSent.length === 0, 'a build that reports nothing has a summary to send')
      smokeAssert(real.copy.prompt_title === 'Help improve XJ Selector?', `the question is titled ${JSON.stringify(real.copy.prompt_title)}`)
      smokeAssert(real.policyUrl === 'https://xjmusic.com/privacy#selector', `the policy is at ${JSON.stringify(real.policyUrl)}`)

      // 2. A yes changes nothing where there is nothing to switch on.
      const afterYes = await api.setConsent(true)
      smokeAssert(afterYes.available === false && !afterYes.sharing && afterYes.preview === null, 'a yes switched something on in a build that reports nothing')

      // 3. The window can say the names on the list and nothing else.
      for (const event of USAGE_EVENTS) await api.record(event)
      for (const value of ['screen-nowhere', 'reroll:My Track.mp3', '', 600, null, { event: 'reroll' }]) {
        const refusal = await rejects(() => api.record(value as unknown as UsageEvent))
        smokeAssert(refusal !== null && /usage events/.test(refusal), `usage.record(${JSON.stringify(value)}) was ${refusal === null ? 'accepted' : `refused with "${refusal}"`}`)
      }
      const notBoolean = await rejects(() => api.setConsent('yes' as unknown as boolean))
      smokeAssert(notBoolean !== null, 'usage.setConsent took something that is not yes or no')
      smokeAssert((await api.getPrivacy()).preview === null, 'something was counted in a build that reports nothing')

      // 4. Nothing is asked, and Settings says why.
      await refreshPrivacy()
      await sleep(QUESTION_DELAY_MS + 300)
      smokeAssert(!byTestId('usage-question') && !modalIsOpen(), 'the question is on screen in a build that reports nothing')
      useNav.getState().go('settings')
      const panel = await smokeWaitFor('Settings › Privacy', () => byTestId('settings-privacy'))
      await smokeWaitFor('the line that this build reports nothing', () => byTestId('privacy-unavailable'))
      smokeAssert(panel.textContent?.includes('This build does not report usage.'), `Settings › Privacy reads "${panel.textContent}"`)
      smokeAssert(!byTestId('privacy-share'), 'Settings › Privacy offers a switch in a build that reports nothing')
      useNav.getState().go('library')

      // 5. The question, as a build that reports would ask it. Shown to the window only: the main process still has no client.
      const pretend: UsagePrivacy = {
        ...real,
        available: true,
        state: 'AWAITING_CONSENT',
        needsConsent: true,
        sharing: false,
        preview: {
          rows: [
            ['sessions', '1'],
            ['screens', 'library → settings ×1'],
          ],
          hex: 'a10fa8a3bcd03d19f0c7',
          bytes: 10,
        },
        lastSent: ['a10f0001'],
      }
      pinUsageForSmoke(pretend)
      // Not at once: everything must have been in place for a moment first.
      smokeAssert(!byTestId('usage-question'), 'the question came up without waiting')
      const dialog = await smokeWaitFor('the question', () => byTestId('usage-question'), QUESTION_DELAY_MS + 3000)
      smokeAssert(dialog.querySelector('h2')?.textContent === pretend.copy.prompt_title, `the question is titled "${dialog.querySelector('h2')?.textContent}"`)
      smokeAssert(byTestId('usage-question-body')?.textContent === pretend.copy.prompt_body, 'the question does not say what the catalog says')
      const yes = byTestId<HTMLButtonElement>('usage-question-yes')
      const no = byTestId<HTMLButtonElement>('usage-question-no')
      smokeAssert(yes && no, 'the question does not have its two answers')
      smokeAssert(yes.textContent === pretend.copy.prompt_yes && no.textContent === pretend.copy.prompt_no, `the answers read "${yes.textContent}" and "${no.textContent}"`)
      // The same control twice: the same class, the same box, and neither is where Enter or the focus lands.
      const a = yes.getBoundingClientRect()
      const b = no.getBoundingClientRect()
      smokeAssert(yes.className === no.className, `the answers are styled "${yes.className}" and "${no.className}"`)
      smokeAssert(a.width > 0 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5, `the answers measure ${a.width}×${a.height} and ${b.width}×${b.height}`)
      const style = (button: HTMLElement): string => {
        const computed = getComputedStyle(button)
        return [computed.backgroundColor, computed.color, computed.fontWeight, computed.fontSize, computed.borderColor].join(' | ')
      }
      smokeAssert(style(yes) === style(no), `the answers look different: ${style(yes)} / ${style(no)}`)
      smokeAssert(!dialog.querySelector('form') && !dialog.querySelector('.btn-primary') && !dialog.querySelector('[type="submit"]'), 'the question has a default answer')
      smokeAssert(document.activeElement === byTestId('usage-question-what'), `the focus starts on ${document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName}`)
      smokeAssert(byTestId('usage-question-policy')?.getAttribute('title') === pretend.policyUrl, 'the question does not link the policy')

      // A click beside it does nothing; Escape closes it without an answer, and it stays away for this run.
      document.querySelector('.modal-scrim')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await sleep(50)
      smokeAssert(byTestId('usage-question'), 'a click beside the question closed it')
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await smokeWaitFor('the question to close', () => !byTestId('usage-question'))
      smokeAssert(useUsage.getState().dismissed && useUsage.getState().privacy?.needsConsent === true, 'closing the question was taken for an answer')
      await sleep(QUESTION_DELAY_MS + 300)
      smokeAssert(!byTestId('usage-question'), 'the question came back in the same run after it was closed')

      // 6. "What exactly is sent?" leads to Settings › Privacy, where the switch and the next summary are.
      pinUsageForSmoke(pretend)
      await smokeWaitFor('the question again', () => byTestId('usage-question'), QUESTION_DELAY_MS + 3000)
      byTestId('usage-question-what')?.click()
      await smokeWaitFor('the question to step aside', () => !byTestId('usage-question'))
      smokeAssert(useNav.getState().screen === 'settings', `"What exactly is sent?" led to ${useNav.getState().screen}`)
      const toggle = await smokeWaitFor('the switch', () => byTestId<HTMLInputElement>('privacy-share'))
      smokeAssert(!toggle.checked && !toggle.disabled, 'the switch is on, or cannot be moved, before any answer')
      smokeAssert(document.querySelector(`label[for="${toggle.id}"]`)?.textContent === pretend.copy.privacy_share, 'the switch is not labelled as the catalog says')
      const rows = [...(byTestId('privacy-preview')?.querySelectorAll('tr') ?? [])].map((row) => [row.querySelector('th')?.textContent, row.querySelector('td')?.textContent])
      smokeAssert(JSON.stringify(rows) === JSON.stringify(pretend.preview?.rows), `the next summary reads ${JSON.stringify(rows)}`)
      smokeAssert(byTestId('privacy-preview-hex')?.textContent === pretend.preview?.hex, 'the bytes of the next summary are not shown under its rows')
      smokeAssert(byTestId('privacy-last-sent')?.textContent === pretend.lastSent[0], 'the last summary sent is not shown')
      smokeAssert(byTestId('privacy-reset')?.textContent === pretend.copy.privacy_reset && byTestId('privacy-policy')?.textContent === pretend.copy.privacy_policy, 'Reset local stats or the policy link is missing')

      // 7. An answer goes to the main process, and what it says back is what the window then shows.
      useNav.getState().go('library')
      useUsage.setState({ dismissed: false })
      pinUsageForSmoke(pretend)
      await smokeWaitFor('the question a third time', () => byTestId('usage-question'), QUESTION_DELAY_MS + 3000)
      pinUsageForSmoke(null)
      byTestId('usage-question-no')?.click()
      await smokeWaitFor('the answer to come back from the main process', () => useUsage.getState().privacy?.available === false)
      await smokeWaitFor('the question to close on its answer', () => !byTestId('usage-question'))
    } finally {
      pinUsageForSmoke(null)
      useUsage.setState({ dismissed: false, questionOpen: false })
      await refreshPrivacy()
      useNav.getState().go(previous)
    }
  },
  30_000,
)
