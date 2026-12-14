import { Glyph } from './icons'
import { PREPARE_STEP_TITLE, type PrepareStep, type PrepareStepCopy, type PrepareStepId } from './prepareSteps'

interface PrepareStepsProps {
  steps: readonly PrepareStep[]
  /** The first step not done; null when the record is prepared. */
  current: PrepareStepId | null
  copy: PrepareStepCopy
  /** The step's primary action cannot run right now (confirming, or the audio cannot be read). */
  actionDisabled: boolean
  confirming: boolean
  /** Runs the current step's primary action. */
  onAction(): void
  /** A segment was clicked: take the human to where that step happens. */
  onStep(step: PrepareStepId): void
  autoNext: boolean
  onAutoNext(autoNext: boolean): void
  /** Opens the next record that still needs preparing; null when there is none. */
  onNext: (() => void) | null
}

const ACTION_TEST_ID: Record<PrepareStepId, string> = {
  grid: 'prepare-grid-ok',
  prime: 'prepare-pick-prime',
  breaks: 'prepare-breaks-action',
  confirm: 'prepare-confirm',
}

const STEP_HINT: Record<PrepareStepId, string> = {
  grid: 'Go to where the drums come in and play it with the click',
  prime: 'Jump to the most likely Prime Drop',
  breaks: 'Show the breaks either side of the Prime Drop',
  confirm: 'Show the breaks either side of the Prime Drop',
}

/**
 * The step strip of the Prepare screen: where the human is in preparing this
 * record, one line on what to do, and the single primary action of that step.
 * It derives everything from the record (see prepareSteps.ts) and never gates
 * anything: all commands work at every step.
 */
export function PrepareSteps({ steps, current, copy, actionDisabled, confirming, onAction, onStep, autoNext, onAutoNext, onNext }: PrepareStepsProps) {
  return (
    <div className="prep-steps" data-tutorial="prepare-steps" data-testid="prepare-steps" data-step={current ?? 'done'}>
      <div className="prep-steps-row">
        <ol className="prep-steps-list" aria-label="Steps to prepare this record">
          {steps.map((step, index) => {
            const state = step.done ? 'done' : step.id === current ? 'current' : 'todo'
            return (
              <li key={step.id}>
                <button
                  type="button"
                  className={`prep-step is-${state}`}
                  data-tutorial={`prepare-step-${step.id}`}
                  data-state={state}
                  aria-current={state === 'current' ? 'step' : undefined}
                  title={STEP_HINT[step.id]}
                  onClick={() => onStep(step.id)}
                >
                  <span className="prep-step-n num">{step.done ? <Glyph name="check" size={12} /> : index + 1}</span>
                  <span className="prep-step-title">{PREPARE_STEP_TITLE[step.id]}</span>
                </button>
                {index < steps.length - 1 && (
                  <span className="prep-step-sep" aria-hidden="true">
                    ›
                  </span>
                )}
              </li>
            )
          })}
        </ol>
        <span className="grow" />
        <label className="prep-steps-auto" title="After Confirm, open the next record that still needs preparing">
          <input type="checkbox" className="checkbox" checked={autoNext} onChange={(event) => onAutoNext(event.target.checked)} data-testid="prepare-auto-next" />
          <span>Then open the next record</span>
        </label>
      </div>
      <div className="prep-steps-row prep-steps-help" role="status">
        {current === null && (
          <span className="prep-steps-done">
            <Glyph name="check" size={14} />
          </span>
        )}
        <span className="prep-steps-text" data-testid="prepare-step-help" data-keep-clear title={copy.help}>
          {copy.help}
        </span>
        {current === null ? (
          <>
            {/* Kept as a disabled button so the place where Confirm was does not jump, and says why there is nothing to press. */}
            <button type="button" className="btn btn-sm" disabled data-testid="prepare-confirm" data-tutorial="prepare-confirm" title="This record is prepared. Editing its grid, meter or markers withdraws the confirmation.">
              <Glyph name="check" size={14} /> Prepared
            </button>
            {onNext && (
              <button type="button" className="btn btn-sm btn-primary" onClick={onNext} data-testid="prepare-next-record" title="Open the next record that still needs preparing (N)">
                Next record <Glyph name="next" size={14} />
              </button>
            )}
          </>
        ) : (
          copy.action && (
            <button
              type="button"
              className="btn btn-sm btn-primary prep-steps-action"
              disabled={actionDisabled}
              onClick={onAction}
              data-testid={ACTION_TEST_ID[current]}
              {...(current === 'confirm' ? { 'data-tutorial': 'prepare-confirm' } : {})}
            >
              {confirming && current === 'confirm' ? <span className="spinner prep-spinner-sm" /> : current === 'confirm' ? <Glyph name="check" size={14} /> : null}
              {copy.action}
              {copy.shortcut && <span className="kbd">{copy.shortcut}</span>}
            </button>
          )
        )}
      </div>
    </div>
  )
}
