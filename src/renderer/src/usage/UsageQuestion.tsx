import { useState } from 'react'
import { Modal } from '../components/Modal'
import { attempt } from '../state/toasts'
import { dismissQuestion, setSharing, showWhatIsSent, useUsage } from './store'

/**
 * The one question of opt-in usage reporting (when it is asked: src/renderer/src/usage/store.ts). Its words come
 * from the catalog (`.signal/copy/en.yaml`), through the main process.
 *
 * The two answers are the same control, the same size and the same weight, and neither is the default: nothing in
 * the dialog is a form, so Enter answers nothing, and the focus starts on "What exactly is sent?". Escape closes it
 * without an answer, and so does going to look at what is sent: either way nothing is kept and the next launch asks
 * again. A click beside the dialog does nothing, so a stray click cannot send it away.
 */
export function UsageQuestion() {
  const open = useUsage((s) => s.questionOpen)
  const privacy = useUsage((s) => s.privacy)
  const [answering, setAnswering] = useState(false)
  if (!open || !privacy) return null
  const { copy, policyUrl } = privacy

  const answer = async (share: boolean): Promise<void> => {
    setAnswering(true)
    try {
      // A failure leaves the question up: an answer that was not kept must not look as if it was.
      await attempt('Could not save your answer', () => setSharing(share))
    } finally {
      setAnswering(false)
    }
  }

  return (
    <Modal
      title={copy.prompt_title}
      onClose={dismissQuestion}
      dismissOnScrim={false}
      testId="usage-question"
      footer={
        <div className="usage-answers">
          <button type="button" className="btn" disabled={answering} onClick={() => void answer(true)} data-testid="usage-question-yes">
            {copy.prompt_yes}
          </button>
          <button type="button" className="btn" disabled={answering} onClick={() => void answer(false)} data-testid="usage-question-no">
            {copy.prompt_no}
          </button>
        </div>
      }
    >
      <div className="col gap-4">
        <p data-testid="usage-question-body">{copy.prompt_body}</p>
        <div className="row gap-5">
          <button type="button" className="guide-link" onClick={showWhatIsSent} data-autofocus="" data-testid="usage-question-what">
            {copy.prompt_what}
          </button>
          {policyUrl && (
            <button
              type="button"
              className="guide-link"
              title={policyUrl}
              onClick={() => void attempt('Could not open the browser', () => window.selector.app.openExternal(policyUrl))}
              data-testid="usage-question-policy"
            >
              {copy.prompt_policy}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
