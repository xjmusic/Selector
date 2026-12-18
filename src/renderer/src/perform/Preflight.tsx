import { useEffect, useMemo, useState } from 'react'
import { suggestTargetBpm, tempoExclusion } from '@core/selection'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { PlaylistId, SelectorRecord } from '@shared/types'
import { getAnalysisCached, loadAnalyses, useAnalysis } from '../audio/analysisService'
import { DEMO_STAGE_LABEL as DEMO_STAGE, addDemoRecords, useDemoJob } from '../audio/demoJob'
import { ProviderIcon } from '../components/badges'
import { ConfirmDialog } from '../components/Modal'
import { OutputPicker } from '../components/OutputPicker'
import { acceptQuick, planQuickAccept } from '../prepare/quickAccept'
import { usePrepare } from '../prepare/session'
import { normalizeSetting, parseSettingInput, SETTING_LIMITS } from '../screens/settings/settingsFields'
import { sessionActions, useSession } from '../session/store'
import { CHOICE_LOAD_LEAD_SEC } from '../session/controller'
import { useLibrary } from '../state/library'
import { useNav } from '../state/nav'
import { attempt, errorMessage, toast } from '../state/toasts'
import { LogPanel } from './LogPanel'
import { deckLoadingWords, defaultPlaylistId, likelyPlayable, primeWords, summarisePlaylist } from './preflightModel'
import { formatBarBeat, formatElapsed } from './timelineMath'

/** Below this many playable records a set starts repeating within minutes, so more records are offered beside Start. */
const FEW_PLAYABLE = 8

/** Beats as bars of 4/4, the unit a DJ counts a lead-in with. */
const barsOfBeats = (beats: number): string => {
  const bars = beats / 4
  return Number.isInteger(bars) ? String(bars) : bars.toFixed(2)
}

/** README 9a: the tempo is chosen before playback and the session sticks to it. */
function TempoField({ disabled, bpms, autoAdopt }: { disabled: boolean; bpms: readonly number[]; autoAdopt: boolean }) {
  const targetBpm = useLibrary((s) => s.settings.targetBpm)
  const maxStretchPercent = useLibrary((s) => s.settings.maxStretchPercent)
  const limitsOfTempo = SETTING_LIMITS.targetBpm
  const suggestion = suggestTargetBpm(bpms, maxStretchPercent / 100, targetBpm, limitsOfTempo)
  const [text, setText] = useState(String(targetBpm))
  useEffect(() => setText(String(targetBpm)), [targetBpm])
  const limits = SETTING_LIMITS.targetBpm
  // Before the first set the tempo is still the factory 126, which nobody chose: take the playlist's own suggestion
  // instead of making the human notice "Use 128". Once a set has been played, or the tempo was set, it stands.
  const [adopted, setAdopted] = useState<number | null>(null)
  useEffect(() => {
    if (!autoAdopt || disabled || adopted !== null || !suggestion || suggestion.bpm === targetBpm) return
    setAdopted(suggestion.bpm)
    void attempt('Could not set the target tempo', () => window.selector.settings.set({ targetBpm: suggestion.bpm }))
  }, [autoAdopt, disabled, adopted, suggestion, targetBpm])

  const commit = (value: number | null): void => {
    if (value === null) {
      setText(String(targetBpm))
      return
    }
    setText(String(value))
    if (value !== targetBpm) void attempt('Could not set the target tempo', () => window.selector.settings.set({ targetBpm: value }))
  }
  return (
    <div className="pf-tempo">
      <label className="field-label" htmlFor="pf-target-bpm">
        Target tempo
      </label>
      <div className="pf-tempo-row">
        <button type="button" className="btn btn-icon" disabled={disabled} onClick={() => commit(normalizeSetting('targetBpm', targetBpm - 1))} aria-label="One BPM slower">
          −
        </button>
        <input
          id="pf-target-bpm"
          className="input num pf-tempo-input"
          inputMode="decimal"
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => commit(parseSettingInput('targetBpm', text))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit(parseSettingInput('targetBpm', text))
          }}
          data-testid="perform-target-bpm"
        />
        <button type="button" className="btn btn-icon" disabled={disabled} onClick={() => commit(normalizeSetting('targetBpm', targetBpm + 1))} aria-label="One BPM faster">
          +
        </button>
        <span className="pf-tempo-unit">BPM</span>
      </div>
      {adopted !== null && adopted === targetBpm && suggestion && (
        <span className="field-hint" data-testid="perform-tempo-adopted">
          Set to <span className="num">{adopted}</span> BPM, the tempo that fits this playlist best: it brings{' '}
          <span className="num">
            {suggestion.fits} of {suggestion.total}
          </span>{' '}
          records within ±<span className="num">{maxStretchPercent}%</span>.
        </span>
      )}
      {suggestion && suggestion.bpm !== targetBpm && (
        <div className="pf-tempo-suggest" data-testid="perform-tempo-suggestion">
          <span>
            Suggested for this playlist: <strong className="num">{suggestion.bpm}</strong> BPM, which brings{' '}
            <span className="num">
              {suggestion.fits} of {suggestion.total}
            </span>{' '}
            within ±<span className="num">{maxStretchPercent}%</span> (furthest stretch <span className="num">{(suggestion.largestStretch * 100).toFixed(1)}%</span>).
          </span>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => commit(suggestion.bpm)} data-testid="perform-tempo-use-suggestion">
            Use {suggestion.bpm}
          </button>
        </div>
      )}
      <span className="field-hint">
        Every record is time-stretched to this tempo without changing its pitch, and the session sticks to it ({limits.min}–{limits.max}). Records more than ±{maxStretchPercent}% away are left out of
        the automatic picks (Settings).
      </span>
    </div>
  )
}

function Preparing() {
  const detail = useSession((s) => s.statusDetail)
  const progress = useSession((s) => s.startProgress)
  const decks = useSession((s) => s.decks)
  const targetBpm = useSession((s) => s.targetBpm)
  const records = useLibrary((s) => s.library.records)
  return (
    <div className="pf-preparing" role="status" data-testid="perform-preparing">
      <span className="spinner" />
      <h2>Loading the first records</h2>
      <p className="muted">{detail ?? 'Loading…'}</p>
      <div className="progress pf-preparing-bar">
        <span style={{ width: `${Math.round(progress * 100)}%` }} />
      </div>
      <ul className="pf-preparing-decks">
        {Object.values(decks).map((deck) => (
          <li key={deck.playId}>
            <span className="truncate grow pf-preparing-title">{records.find((r) => r.id === deck.recordId)?.title ?? 'A record'}</span>
            <span className="faint">{deckLoadingWords(deck.status, deck.progress, targetBpm)}</span>
            <div className="progress">
              <span style={{ width: `${Math.round((deck.status === 'preparing' ? deck.progress : 1) * 100)}%` }} />
            </div>
          </li>
        ))}
      </ul>
      <button type="button" className="btn" onClick={() => sessionActions.stop()}>
        Cancel
      </button>
    </div>
  )
}

/** Shown while nothing plays: choose the playlist and the tempo, see what is playable and why the rest is not, start. */
export function Preflight() {
  const status = useSession((s) => s.status)
  const lastError = useSession((s) => s.lastError)
  const lastSession = useSession((s) => s.session)
  const primed = useSession((s) => s.primed)
  const library = useLibrary((s) => s.library)
  const settings = useLibrary((s) => s.settings)
  const navPlaylistId = useNav((s) => s.playlistId)
  const go = useNav((s) => s.go)
  useAnalysis((s) => s.revision)

  const [chosen, setChosen] = useState<PlaylistId | null>(null)
  const [loadedFor, setLoadedFor] = useState<PlaylistId | null>(null)
  const [starting, setStarting] = useState(false)
  // The job is shared with Library and Prepare, so one started there shows its progress here too.
  const demoRunning = useDemoJob((s) => s.running)
  const demoProgress = useDemoJob((s) => s.progress)
  const demo = demoRunning ? (demoProgress ?? 'starting') : null

  const coarse = useMemo(() => library.playlists.map((playlist) => summarisePlaylist(playlist, library.records, getAnalysisCached, false, library.audioStatus)), [library])
  const selectedId = chosen && library.playlists.some((p) => p.id === chosen) ? chosen : defaultPlaylistId(coarse, navPlaylistId, settings.lastPlaylistId)
  const selected = library.playlists.find((p) => p.id === selectedId)

  // Whether a prepared record is really playable depends on its analysis: bring the chosen playlist's into memory.
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    void loadAnalyses(selected.recordIds)
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) setLoadedFor(selected.id)
      })
    return () => {
      cancelled = true
    }
  }, [selected])

  const loaded = selected !== undefined && loadedFor === selected.id
  const summary = selected ? summarisePlaylist(selected, library.records, getAnalysisCached, loaded, library.audioStatus) : null
  const openInPrepare = usePrepare((s) => s.recordId)
  const [quickAsk, setQuickAsk] = useState(false)
  // The footer repeats "Accept suggestions" only once the box that explains it has scrolled out of view.
  const [quickBox, setQuickBox] = useState<HTMLDivElement | null>(null)
  const [quickBoxInView, setQuickBoxInView] = useState(false)
  useEffect(() => {
    if (!quickBox) {
      setQuickBoxInView(false)
      return
    }
    const observer = new IntersectionObserver(([entry]) => setQuickBoxInView(entry?.isIntersecting ?? false))
    observer.observe(quickBox)
    return () => observer.disconnect()
  }, [quickBox])
  const [quickProgress, setQuickProgress] = useState<{ done: number; total: number } | null>(null)
  const selectedRecords = useMemo((): SelectorRecord[] => {
    if (!selected) return []
    const byId = new Map(library.records.map((r) => [r.id, r]))
    return [...new Set(selected.recordIds)].map((id) => byId.get(id)).filter((r): r is SelectorRecord => r !== undefined)
  }, [selected, library.records])
  const quickPlan = loaded ? planQuickAccept(selectedRecords, getAnalysisCached, openInPrepare) : null
  // Tempos the set would be played from: the records' own grids, else what was detected for the ones not prepared yet.
  const tempos = selectedRecords
    .map((record) => record.prep.grid?.bpm ?? getAnalysisCached(record.id)?.suggestedGrid?.bpm)
    .filter((bpm): bpm is number => bpm !== undefined && bpm > 0)
  const offTempo = selectedRecords.flatMap((record) => {
    if (!record.prep.confirmed || !record.prep.grid) return []
    const reason = tempoExclusion(record.prep.grid.bpm, settings.targetBpm, settings.maxStretchPercent / 100)
    return reason ? [{ record, reason }] : []
  })
  const anyPlayable = coarse.some((s) => likelyPlayable(s) > 0)
  const playable = summary ? likelyPlayable(summary) : 0

  // The output is opened as soon as this panel shows, and let go again if the human leaves without starting.
  useEffect(() => {
    sessionActions.warm()
    return () => sessionActions.standDown()
  }, [])

  // As soon as there is something to play, the first two records of the session are loaded: by the time Start is
  // pressed the wait for decoding and stretching (about a second for long files) is already over.
  // Not while suggestions are being accepted one by one: the first record accepted would be the only one to draw from.
  // When the playable records change, prime is asked again; it draws the opener again only if they really did.
  const canPrime = selectedId !== null && loaded && playable > 0 && !quickProgress && (status === 'idle' || status === 'stopped' || status === 'error')
  useEffect(() => {
    if (canPrime && selectedId) void sessionActions.prime(selectedId)
  }, [canPrime, selectedId, settings.targetBpm, playable])

  const primedHere = primed && primed.playlistId === selectedId ? primed : null

  const start = async (): Promise<void> => {
    if (!selected || starting) return
    setStarting(true)
    try {
      // A failed start is reported by the session store (`lastError`), which this screen shows.
      await sessionActions.start(selected.id)
    } catch (error) {
      toast.error(`The session could not start: ${errorMessage(error)}`)
    } finally {
      setStarting(false)
    }
  }

  const runQuick = async (): Promise<void> => {
    if (!quickPlan || quickProgress) return
    setQuickAsk(false)
    setQuickProgress({ done: 0, total: quickPlan.ready.length })
    try {
      const result = await acceptQuick(quickPlan.ready, (done, total) => setQuickProgress({ done, total }))
      const left = result.refused.length
      if (result.accepted.length > 0) {
        toast.success(
          `${result.accepted.length} ${result.accepted.length === 1 ? 'record is' : 'records are'} ready to play, marked "not heard".${left > 0 ? ` ${left} left for you to prepare: the reasons are listed.` : ''}`,
        )
      } else if (left > 0) toast.error(`No record could be prepared from its suggestions: ${result.refused[0].reason}.`)
    } catch (error) {
      toast.error(`Accepting the suggestions stopped: ${errorMessage(error)}`)
    } finally {
      setQuickProgress(null)
    }
  }

  const addDemo = async (): Promise<void> => {
    const playlistId = await addDemoRecords()
    if (playlistId) setChosen(playlistId)
  }

  if (status === 'preparing') {
    return (
      <div className="screen pf-pre" data-testid="perform-screen" data-state="preparing">
        <Preparing />
      </div>
    )
  }

  // The last entry is "Session stopped.", stamped by the planner with the playhead at that moment.
  const lastBeat = lastSession.log.length > 0 ? lastSession.log[lastSession.log.length - 1].masterBeat : 0
  return (
    <div className="screen pf-pre" data-testid="perform-screen" data-state={status}>
      <header className="screen-header">
        <div className="grow">
          <h1>Perform</h1>
          <p className="muted">Choose a playlist and a tempo. XJ Selector picks, stretches, aligns and blends the records; you play on top of it.</p>
        </div>
      </header>
      <div className="pf-pre-body">
        <section className="pf-pre-lists" aria-label="Playlists">
          <h3 className="pf-h">Playlist</h3>
          {library.playlists.length === 0 && <p className="pf-note">There are no playlists yet. Import your music in the Library, or try the demo crate.</p>}
          <ul className="pf-pre-playlists">
            {coarse.map((item) => {
              const count = item.playlist.id === selectedId && summary ? likelyPlayable(summary) : likelyPlayable(item)
              return (
                <li key={item.playlist.id}>
                  <button type="button" className={`pf-pre-playlist${item.playlist.id === selectedId ? ' is-selected' : ''}`} aria-pressed={item.playlist.id === selectedId} onClick={() => setChosen(item.playlist.id)} data-testid="perform-playlist">
                    <ProviderIcon provider={item.playlist.provider} />
                    <span className="truncate grow">{item.playlist.name}</span>
                    <span className={`pill num ${count > 0 ? 'pill-prepared' : ''}`} title={`${count} of ${item.total} records can be played`}>
                      {count} / {item.total} playable
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {!anyPlayable && (
            <div className="pf-pre-demo">
              <p className="pf-note">
                Nothing here can be played yet: a record needs to be prepared (grid checked, Prime Drop marked, confirmed), or its suggestions accepted. To hear XJ Selector right away, try the demo crate: six synthesized records, already prepared.
              </p>
            </div>
          )}
          <button type="button" className={`btn ${anyPlayable ? '' : 'btn-primary'}`} onClick={() => void addDemo()} disabled={demo !== null} data-testid="perform-add-demo">
            {demo === null ? 'Try the demo crate' : 'Creating the Demo Crate…'}
          </button>
          {demo !== null && (
            <div className="pf-pre-demo-progress" role="status">
              <div className="progress">
                <span style={{ width: `${demo === 'starting' ? 2 : Math.round(demo.fraction * 100)}%` }} />
              </div>
              <span className="faint num">{demo === 'starting' ? 'starting…' : `${demo.index + 1}/${demo.total} · ${demo.title} · ${DEMO_STAGE[demo.stage]}`}</span>
            </div>
          )}
        </section>

        <section className="pf-pre-detail" aria-label="Session">
          {(status === 'error' || lastError) && status !== 'stopped' && lastError && (
            <p className="pf-note pf-note-danger" role="alert" data-testid="perform-error">
              {lastError}
            </p>
          )}
          {selected && summary ? (
            <>
              <h2 className="truncate" title={selected.name}>
                {selected.name}
              </h2>
              <div className="pf-pre-counts" data-testid="perform-counts">
                <div>
                  <strong className="num">{playable}</strong>
                  <span>ready to play{!loaded && summary.unchecked > 0 ? ' (checking…)' : ''}</span>
                </div>
                <div>
                  <strong className="num">{summary.total - playable}</strong>
                  <span>still to prepare</span>
                </div>
                <div>
                  <strong className="num">{summary.total}</strong>
                  <span>{summary.total === 1 ? 'record' : 'records'} in the playlist</span>
                </div>
              </div>
              {quickPlan && (quickPlan.ready.length > 0 || quickProgress) && (
                <div className="pf-quick" data-testid="perform-quick" ref={setQuickBox}>
                  <p>
                    <strong className="num">{quickPlan.ready.length}</strong> {quickPlan.ready.length === 1 ? 'record that is' : 'records that are'} not prepared yet{' '}
                    {quickPlan.ready.length === 1 ? 'has' : 'have'} clear suggestions: a steady grid and a Drop that stands out. Accept them to play now and check each by ear later in Prepare.
                    {quickPlan.refused.length + quickPlan.waiting.length > 0 && (
                      <span className="faint">
                        {' '}
                        {quickPlan.refused.length + quickPlan.waiting.length} other{quickPlan.refused.length + quickPlan.waiting.length === 1 ? '' : 's'} need{quickPlan.refused.length + quickPlan.waiting.length === 1 ? 's' : ''} you
                        (reasons below).
                      </span>
                    )}
                  </p>
                  {quickProgress ? (
                    <div className="pf-pre-loading" role="status">
                      <span className="faint num">
                        Preparing {Math.min(quickProgress.done + 1, quickProgress.total)} of {quickProgress.total}…
                      </span>
                      <div className="progress">
                        <span style={{ width: `${Math.round((quickProgress.done / Math.max(1, quickProgress.total)) * 100)}%` }} />
                      </div>
                    </div>
                  ) : (
                    <button type="button" className="btn btn-primary btn-sm" disabled={starting || status === 'playing'} onClick={() => setQuickAsk(true)} data-testid="perform-quick-accept">
                      Accept suggestions for {quickPlan.ready.length} {quickPlan.ready.length === 1 ? 'record' : 'records'}
                    </button>
                  )}
                </div>
              )}
              {quickAsk && quickPlan && (
                <ConfirmDialog
                  title={`Accept suggestions for ${quickPlan.ready.length} ${quickPlan.ready.length === 1 ? 'record' : 'records'}?`}
                  message={
                    <>
                      <p>
                        Each gets its detected beat grid, the suggested Drops and Breaks, and the most likely Drop as its Prime Drop, exactly as Prepare would suggest them. They play like any
                        prepared record and are marked <strong>not heard</strong> until you open one in Prepare and confirm it.
                      </p>
                      <p className="faint">Records whose tempo wavers, whose tag disagrees with the detected tempo, or whose drop is unclear are left for you.</p>
                    </>
                  }
                  confirmLabel="Accept suggestions"
                  onConfirm={() => void runQuick()}
                  onClose={() => setQuickAsk(false)}
                />
              )}

              {playable === 1 && <p className="pf-note pf-note-warn">Only one record is playable: it would be mixed into itself. Prepare more records for a real set.</p>}
              {playable === 2 && <p className="pf-note pf-note-warn">Two records will alternate. Prepare a third and XJ Selector starts choosing.</p>}
              <div className="pf-pre-setup">
                <TempoField disabled={starting} bpms={tempos} autoAdopt={loaded && !settings.lastPlaylistId && settings.targetBpm === DEFAULT_SETTINGS.targetBpm} />
                <OutputPicker compact />
              </div>
              {/* Sticky at the foot of the card: the guide says "press Start", so Start is on screen at every window size. */}
              <div className="pf-pre-actions" data-testid="perform-actions">
                <button type="button" className="btn btn-primary pf-start" onClick={() => void start()} disabled={playable === 0 || starting} data-testid="perform-start" data-tutorial="perform-start">
                  {starting ? 'Starting…' : 'Start'}
                </button>
                {playable === 0 && <span className="pf-note">Nothing in this playlist can be played yet.</span>}
                {playable > 0 && primedHere && (
                  <div className="pf-pre-loading" role="status" data-testid="perform-primed" data-settled={primedHere.settled ? 'true' : 'false'}>
                    <span className={primedHere.settled && primedHere.ready === primedHere.total ? 'pf-pre-loading-ready' : 'faint'}>{primeWords(primedHere)}</span>
                    {primedHere.firstRecordId && (
                      <span className="pf-pre-opener">
                        <span className="faint">Opens with</span>{' '}
                        <span className="truncate" data-testid="perform-opener">
                          {library.records.find((r) => r.id === primedHere.firstRecordId)?.title ?? 'a record'}
                        </span>
                        {playable > 1 && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={starting}
                            title="Draw another opening record (still at random, from your checked records nearest the tempo)"
                            onClick={() => selected && void sessionActions.rerollOpener(selected.id)}
                            data-testid="perform-reroll-opener"
                          >
                            Another opener
                          </button>
                        )}
                      </span>
                    )}
                    {!primedHere.settled && (
                      <div className="progress">
                        <span style={{ width: `${Math.round(primedHere.progress * 100)}%` }} />
                      </div>
                    )}
                  </div>
                )}
                {/* A short crate repeats itself within minutes: the one-click way to more records stays beside Start. */}
                {quickPlan && quickPlan.ready.length > 0 && playable < FEW_PLAYABLE && !quickProgress && !quickBoxInView && (
                  <button type="button" className="btn btn-sm pf-pre-actions-quick" disabled={starting} onClick={() => setQuickAsk(true)} data-testid="perform-quick-accept-footer">
                    + Accept suggestions for {quickPlan.ready.length} more
                  </button>
                )}
              </div>
              <details className="pf-pre-advanced" data-testid="perform-advanced">
                <summary>How the next record is chosen</summary>
                <ul>
                  <li>
                    <strong>No repeats for a while.</strong> The most recently played <span className="num">{Math.round(settings.recentExclusionRatio * 100)}%</span> of the playlist is never picked next.
                  </li>
                  <li>
                    <strong>Lock-in.</strong> You can swap the next record until <span className="num">{barsOfBeats(settings.lockLeadBeats)}</span> {settings.lockLeadBeats === 4 ? 'bar' : 'bars'} (<span className="num">{settings.lockLeadBeats}</span> beats)
                    before its mix starts, less the <span className="num">{CHOICE_LOAD_LEAD_SEC}</span> s a new choice needs to load; after that only the fades can be changed.
                  </li>
                  <li>
                    <strong>Prepared but not ready?</strong> <span className="num">{summary.prepared}</span> of <span className="num">{summary.total}</span> are confirmed; a confirmed record also needs
                    its analysis, which runs by itself after a change.
                  </li>
                </ul>
                <p className="faint">Both numbers can be changed in Settings.</p>
              </details>

              {status === 'stopped' && lastSession.log.length > 0 && (
                <details className="pf-pre-last" open data-testid="perform-last-session">
                  <summary>
                    Last session: stopped at bar <span className="num">{formatBarBeat(Math.max(0, lastBeat), 4)}</span> (<span className="num">{formatElapsed(lastBeat, lastSession.targetBpm)}</span>) after{' '}
                    {/* The plan keeps only its last few plays; the history counts every record that was replaced on the deck, plus the one playing at the stop. */}
                    <span className="num">{lastSession.history.length + 1}</span> {lastSession.history.length === 0 ? 'record' : 'records'} at <span className="num">{lastSession.targetBpm}</span> BPM
                  </summary>
                  <LogPanel />
                </details>
              )}

              {offTempo.length > 0 && (
                <>
                  <h3 className="pf-h" title="README 9a: every record is stretched to the session tempo; past the limit in Settings the machine does not pick it">
                    Too far from {settings.targetBpm} BPM <span className="num">{offTempo.length}</span>
                  </h3>
                  <ul className="pf-excluded" data-testid="perform-off-tempo">
                    {offTempo.map(({ record, reason }) => (
                      <li key={record.id}>
                        <span className="truncate">{record.title}</span>
                        <span className="pf-search-reason">{reason} You can still pick it by hand.</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {summary.unplayable.length > 0 && (
                <>
                  <h3 className="pf-h">
                    Not playable <span className="num">{summary.unplayable.length}</span>
                  </h3>
                  <ul className="pf-excluded pf-pre-unplayable">
                    {summary.unplayable.map(({ record, reason: playReason }) => {
                      // For a record not prepared yet, why it could not simply be accepted says what to look at first.
                      const why = quickPlan?.refused.find((r) => r.record.id === record.id)?.reason
                      const reason = why ? `${playReason} — ${why}` : playReason
                      return (
                      <li key={record.id}>
                        <span className="truncate" title={`${record.title} — ${record.artists.join(', ') || 'Unknown artist'}`}>
                          {record.title} <span className="faint">— {record.artists.join(', ') || 'Unknown artist'}</span>
                        </span>
                        <span className="pf-search-reason">{reason}</span>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => go(record.audio ? 'prepare' : 'library', { recordId: record.id, playlistId: selected.id })}>
                          {record.audio ? 'Prepare' : 'Find audio'}
                        </button>
                      </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </>
          ) : (
            <div className="empty">
              <h2>No playlist to play</h2>
              <p>Add the demo records, or build a playlist in the Library and prepare its records.</p>
            </div>
          )}
        </section>

      </div>
    </div>
  )
}
