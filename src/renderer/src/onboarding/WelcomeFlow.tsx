import { useEffect, useState, type ReactElement } from 'react'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { FlowDiagram } from './FlowDiagram'
import { useLibrary } from '../state/library'
import { finishWelcome, useOnboarding } from './store'

function ImportArt() {
  return (
    <span className="welcome-art welcome-art-import" aria-hidden="true">
      <Icon name="import" size={32} />
    </span>
  )
}

function PrepareArt() {
  const heights = [10, 14, 9, 18, 26, 30, 28, 24, 12, 16, 11, 8]
  return (
    <svg className="welcome-art" viewBox="0 0 56 56" aria-hidden="true">
      {heights.map((h, i) => (
        <rect key={i} x={4 + i * 4} y={34 - h / 2} width={2.5} height={h} rx={1} fill="var(--band-mid)" opacity={i >= 4 && i <= 7 ? 1 : 0.55} />
      ))}
      <rect x={18.5} y={16} width={16.5} height={36} rx={2} fill="none" stroke="var(--marker-prime)" strokeWidth={1.5} />
      <text x={26.75} y={13} textAnchor="middle" fontSize={10} fill="var(--marker-prime)">
        ★
      </text>
      <line x1={14} x2={14} y1={20} y2={48} stroke="var(--marker-break)" strokeWidth={1.5} />
      <line x1={40} x2={40} y1={20} y2={48} stroke="var(--marker-break)" strokeWidth={1.5} />
    </svg>
  )
}

function PlayArt() {
  return (
    <svg className="welcome-art" viewBox="0 0 56 56" aria-hidden="true">
      <rect x={2} y={12} width={30} height={12} rx={2} fill="var(--marker-prime-dim)" stroke="var(--marker-prime)" />
      <rect x={22} y={30} width={30} height={12} rx={2} fill="var(--marker-prime-dim)" stroke="var(--marker-prime)" />
      <line x1={27} x2={27} y1={8} y2={46} stroke="var(--marker-prime)" strokeWidth={1.2} strokeDasharray="3 2" />
      <circle cx={12} cy={44} r={7} fill="none" stroke="var(--accent-text)" strokeWidth={1.5} />
      <line x1={12} x2={15} y1={44} y2={39.5} stroke="var(--accent-text)" strokeWidth={1.5} strokeLinecap="round" />
    </svg>
  )
}

const PANELS: { title: string; text: string; art: () => ReactElement }[] = [
  { title: 'Import your music', text: 'Drop a folder or files. They can stay where they are, and are analysed automatically.', art: ImportArt },
  {
    title: 'Prepare each record',
    text: 'Tag your favourite part: the Prime Drop. XJ Selector suggests the drops and breaks; you check the grid by ear and confirm. About a minute a record.',
    art: PrepareArt,
  },
  {
    title: 'Play live',
    text: 'The first-gen DJing (selection, beatmatching, EQ, blends) is done for you. You focus on the next-gen: kills, filters, effects, and bending the plan.',
    art: PlayArt,
  },
]

/**
 * "Welcome to XJ Selector": two pages, shown at the first launch and from
 * Help → Show Welcome. Page 1 says what kind of DJing this is, with the
 * picture; page 2 the three steps. A click beside it does nothing, so it is
 * never lost by accident; Skip and Get started both lead to the Library.
 */
export function WelcomeFlow() {
  const open = useOnboarding((s) => s.welcomeOpen && s.enabled)
  const trackLimit = useLibrary((s) => s.appInfo?.trackLimit)
  const [page, setPage] = useState<0 | 1>(0)

  // Each opening starts on page 1. Files dropped on the welcome are imported and close it (ImportDrop.tsx).
  useEffect(() => {
    if (open) setPage(0)
  }, [open])

  if (!open) return null

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowRight' && page === 0) {
      event.preventDefault()
      setPage(1)
    } else if (event.key === 'ArrowLeft' && page === 1) {
      event.preventDefault()
      setPage(0)
    } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault()
      if (page === 0) setPage(1)
      else finishWelcome()
    }
  }

  // Esc: back from page 2, and on page 1 the same as Skip.
  const onClose = (): void => (page === 1 ? setPage(0) : finishWelcome())

  return (
    <div className="welcome-keys" onKeyDown={onKeyDown}>
      <Modal
        key={page}
        title={page === 0 ? 'Welcome to XJ Selector' : 'Three steps'}
        onClose={onClose}
        width="welcome"
        dismissOnScrim={false}
        testId="welcome"
        footer={
          page === 0 ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={finishWelcome} data-testid="welcome-skip">
                Skip
              </button>
              <span className="grow" />
              <span className="welcome-page faint num" aria-live="polite">
                1 / 2
              </span>
              <button type="button" className="btn btn-primary" onClick={() => setPage(1)} data-autofocus="" data-testid="welcome-next">
                Next →
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setPage(0)} data-testid="welcome-back">
                ← Back
              </button>
              <span className="grow" />
              <span className="welcome-page faint num" aria-live="polite">
                2 / 2
              </span>
              <button type="button" className="btn btn-primary" onClick={finishWelcome} data-autofocus="" data-testid="welcome-start">
                Get started
              </button>
            </>
          )
        }
      >
        {page === 0 ? (
          <div className="welcome-body" data-page="1">
            <p className="welcome-lead">XJ Selector is for one kind of DJing: non-stop, moving fast from record to record.</p>
            <FlowDiagram />
            <p className="welcome-text">
              Every record plays its best part: <strong>Preprime Break → Prime Drop → Postprime Break</strong>. The next record's Preprime Break lands exactly on this record's Postprime Break, and
              every Prime Drop plays solo.
            </p>
            <p className="welcome-honest">It is not two decks and a crossfader. You don't beatmatch and you don't ride the blend. XJ Selector does that part; you play on top of it.</p>
          </div>
        ) : (
          <div className="welcome-body" data-page="2">
            <ol className="welcome-panels">
              {PANELS.map((panel, index) => (
                <li key={panel.title} className="welcome-panel" data-testid="welcome-panel">
                  <panel.art />
                  <h3>
                    <span className="welcome-n num">{index + 1}</span> {panel.title}
                  </h3>
                  <p>
                    {panel.text}
                    {/* The demo edition: said where importing is first promised, so the welcome promises no more than it gives. */}
                    {index === 0 && trackLimit != null && <span data-testid="welcome-edition"> The demo holds {trackLimit} tracks.</span>}
                  </p>
                  {index < PANELS.length - 1 && (
                    <span className="welcome-arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                </li>
              ))}
            </ol>
            <p className="welcome-rights">
              Keyboard and mouse only for now: no MIDI controller mapping yet. Headphones on a second sound card can be a cue output for checking records in Prepare (Settings → Audio). Your files, your responsibility: import only audio you have the right to use.
            </p>
          </div>
        )}
      </Modal>
    </div>
  )
}
