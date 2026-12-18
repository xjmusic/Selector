import { useMemo, useState } from 'react'
import { SELECTION_WEIGHTS } from '@core/selection'
import { playabilityOf, recordStatus } from '@core/structure'
import type { CandidateScore, PlaylistId, RecordId, SelectionMode, SelectorRecord } from '@shared/types'
import { getAnalysisCached, useAnalysis } from '../audio/analysisService'
import { SHORT_CHOICE_SEC, choiceWindowSec } from '../session/plan'
import { sessionActions, useSession } from '../session/store'
import { matchesText, useLibrary } from '../state/library'
import { isTypeAheadKey } from '../components/keyTarget'
import { attempt, toast } from '../state/toasts'
import { ConfirmDialog } from '../components/Modal'
import { acceptQuick, planQuickAccept } from '../prepare/quickAccept'
import { usePrepare } from '../prepare/session'
import { formatStretch, stretchPercent } from './mixModel'

/** A hand pick stretched further than this (as a share) is asked about first: it sounds like an effect, not a mix. */
export const CONFIRM_STRETCH = 0.15

const MODE_LABEL: Record<SelectionMode, string> = {
  'first-random': 'First record · random',
  auto: 'Automatic',
  reroll: 'Reroll',
  manual: 'Manual override',
  'playlist-switch': 'Playlist switch',
}

type Component = keyof typeof SELECTION_WEIGHTS

const COMPONENTS: { key: Component; label: string; title: string }[] = [
  { key: 'harmonic', label: 'Harm', title: 'Harmonic compatibility: Camelot distance and chroma correlation' },
  { key: 'lowPattern', label: 'Low', title: 'Similarity of the low-frequency patterns in the overlap window' },
  { key: 'energy', label: 'Energy', title: 'Continuity of energy from the outgoing record into this one' },
  { key: 'fit', label: 'Fit', title: 'How well the mix-out runway fits this record’s mix-in runway' },
  { key: 'freshness', label: 'Fresh', title: 'Rotation: 1 = not played this session' },
]

function ScoreCell({ value, component }: { value: number; component: Component | 'total' }) {
  return (
    <td className={`pf-score pf-score-${component}`}>
      <span className="pf-score-bar">
        <span style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
      </span>
      <span className="num">{value.toFixed(2)}</span>
    </td>
  )
}

function recordLabel(record: SelectorRecord | undefined, recordId: RecordId): string {
  return record ? record.title : `Record ${recordId} (removed)`
}

export function DecisionPanel() {
  const upcomingPlayId = useSession((s) => s.upcomingPlayId)
  const currentPlayId = useSession((s) => s.currentPlayId)
  const plays = useSession((s) => s.session.plays)
  const transitions = useSession((s) => s.session.transitions)
  const lock = useSession((s) => s.lock)
  const sessionPlaylistId = useSession((s) => s.playlistId)
  const alert = useSession((s) => s.alert)
  const library = useLibrary((s) => s.library)
  useAnalysis((s) => s.revision)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<RecordId | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmPick, setConfirmPick] = useState<{ recordId: RecordId; stretch: number; bpm: number } | null>(null)
  const history = useSession((s) => s.session.history)
  const openInPrepare = usePrepare((s) => s.recordId)

  const upcoming = plays.find((p) => p.id === upcomingPlayId)
  const current = plays.find((p) => p.id === currentPlayId)
  const shown = upcoming ?? current
  const transition = upcoming ? transitions.find((t) => t.toPlayId === upcoming.id) : undefined
  const byId = useMemo(() => new Map(library.records.map((r) => [r.id, r])), [library.records])
  const locked = Boolean(lock?.locked)
  // A few seconds before the lock-in the choice closes already: another record could not be loaded in time (#16).
  const closed = Boolean(lock?.choiceClosed)
  const canChange = Boolean(upcoming) && !closed
  const targetBpm = useSession((s) => s.targetBpm)
  const intoCurrent = current ? transitions.find((t) => t.toPlayId === current.id) : undefined
  const choiceWindow = lock ? choiceWindowSec(lock.lockMasterBeat, intoCurrent?.endMasterBeat, targetBpm) : null
  const shortChoice = choiceWindow !== null && choiceWindow < SHORT_CHOICE_SEC
  const lockReason = !upcoming
    ? 'No next record is planned yet.'
    : locked
      ? `Locked in: its transition starts in ${lock?.beatsUntilStart ?? 0} beats, too close to change the record. The fades stay editable on the timeline.`
      : closed
        ? `It locks in within ${lock?.secondsUntilLock ?? 0} s, too soon to load another record before it, so the choice is final. The fades stay editable on the timeline.`
        : ''

  const pick = async (recordId: RecordId, confirmed = false): Promise<void> => {
    if (!canChange || busy) return
    const bpm = byId.get(recordId)?.prep.grid?.bpm
    const stretch = bpm && targetBpm > 0 ? targetBpm / bpm - 1 : 0
    if (!confirmed && bpm && Math.abs(stretch) > CONFIRM_STRETCH) {
      setConfirmPick({ recordId, stretch, bpm })
      return
    }
    setBusy(true)
    try {
      const result = await sessionActions.overrideNext(recordId)
      if (!result.ok) toast.error(result.reason)
      else setSearch('')
    } finally {
      setBusy(false)
    }
  }
  const reroll = (): void => {
    const result = sessionActions.reroll()
    // Nothing went wrong: there was simply nothing else to offer. Said as information, not as an error.
    if (!result.ok) toast.info(result.reason)
  }
  const switchPlaylist = async (playlistId: PlaylistId): Promise<void> => {
    if (playlistId === sessionPlaylistId) return
    setBusy(true)
    try {
      const result = await sessionActions.switchPlaylist(playlistId)
      if (!result.ok) toast.error(result.reason)
      else toast.success(`Now selecting from "${library.playlists.find((p) => p.id === playlistId)?.name ?? 'the new playlist'}".`)
    } finally {
      setBusy(false)
    }
  }

  const sessionPlaylist = library.playlists.find((p) => p.id === sessionPlaylistId)
  const switchNote = (() => {
    if (!sessionPlaylist) return null
    if (upcoming && upcoming.playlistId !== sessionPlaylistId) {
      return `Switch pending: the next record is locked in from "${library.playlists.find((p) => p.id === upcoming.playlistId)?.name ?? 'the previous playlist'}". "${sessionPlaylist.name}" applies from the selection after it.`
    }
    if (upcoming && current && upcoming.playlistId !== current.playlistId) {
      return `This transition crosses playlists: from "${library.playlists.find((p) => p.id === current.playlistId)?.name ?? 'the previous playlist'}" into "${sessionPlaylist.name}".`
    }
    return null
  })()

  const searchResults = useMemo(() => {
    const text = search.trim()
    if (!text || !sessionPlaylist) return []
    const ids = new Set(sessionPlaylist.recordIds)
    return library.records
      .filter((record) => ids.has(record.id) && matchesText(record, text))
      .slice(0, 12)
      .map((record) => {
        const playability = recordStatus(record) === 'prepared' ? playabilityOf(record, getAnalysisCached(record.id)) : playabilityOf(record, null)
        return { record, reason: playability.playable ? null : playability.reason }
      })
  }, [search, sessionPlaylist, library.records])

  const selection = shown?.selection
  const chosenRecord = shown ? byId.get(shown.recordId) : undefined
  // The chosen record is the only candidate: a reroll could only offer it again.
  const nothingElse = Boolean(upcoming && selection && selection.candidates.length <= 1)
  const rerollTitle = !canChange
    ? lockReason
    : nothingElse
      ? 'Nothing else to offer: every other playable record was played too recently or is too far from the tempo. Accept suggestions or prepare more records.'
      : 'Ask for a different next record (R)'
  // A record heard earlier in this set is coming round again: say so, and offer the quickest way to more records.
  const repeatsNext = Boolean(upcoming && current && upcoming.recordId !== current.recordId && history.includes(upcoming.recordId))
  const playlistRecords = useMemo(() => {
    if (!sessionPlaylist) return []
    const ids = new Set(sessionPlaylist.recordIds)
    return library.records.filter((record) => ids.has(record.id))
  }, [sessionPlaylist, library.records])
  const quickPlan = repeatsNext ? planQuickAccept(playlistRecords, getAnalysisCached, openInPrepare) : null
  const acceptMore = async (): Promise<void> => {
    if (!quickPlan || quickPlan.ready.length === 0 || busy) return
    setBusy(true)
    try {
      await attempt('Could not accept the suggestions', async () => {
        const result = await acceptQuick(quickPlan.ready)
        if (result.accepted.length > 0) toast.success(`${result.accepted.length} more ${result.accepted.length === 1 ? 'record is' : 'records are'} ready to play, marked "not heard". The next pick can use them.`)
        else if (result.refused.length > 0) toast.info(`No record could be prepared from its suggestions: ${result.refused[0].reason}.`)
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="pf-panel pf-decision" aria-label="Next record" data-testid="perform-decision">
      <header className="pf-panel-head">
        <span className="pf-eyebrow">{upcoming ? 'Next record' : 'Selection'}</span>
        {selection && <span className="pill pill-accent">{MODE_LABEL[selection.mode]}</span>}
        <span className="grow" />
        {upcoming && lock && shortChoice && (
          <span
            className="pill pill-warn"
            data-testid="perform-short-record"
            title={`Short record: from the moment it plays alone, the next record locks in after only ${Math.round(choiceWindow ?? 0)} s. Choose quickly, or prepare it with a longer stretch between its Prime Drop and Postprime Break.`}
          >
            short record
          </span>
        )}
        {upcoming && lock && (
          <span
            className={`pill num ${locked ? 'pill-warn' : ''}`}
            data-testid="perform-lock-chip"
            data-tutorial="perform-lock"
            title={`${locked ? `Locked: the transition starts in ${lock.beatsUntilStart} beats.` : `Locks in ${lock.beatsUntilLock} beats (${lock.secondsUntilLock} s).`} The choice of record can change until there is no longer enough time before it starts (README 10).`}
          >
            {locked ? `LOCKED · ${lock.beatsUntilStart} beats` : `locks in ${lock.secondsUntilLock}s`}
          </span>
        )}
      </header>

      <div className="pf-panel-scroll">
        {!upcoming && <p className="pf-note pf-note-warn">{alert?.code === 'no-next' ? alert.message : 'No next record is planned yet. Below is how the record playing now was chosen.'}</p>}

        {shown && (
          <div className="pf-chosen">
            <div className="grow">
              <div className="pf-chosen-title truncate">{recordLabel(chosenRecord, shown.recordId)}</div>
              <div className="pf-deck-sub truncate">
                {chosenRecord?.artists.join(', ') || 'Unknown artist'}
                {chosenRecord?.key ? ` · ${chosenRecord.key.camelot}` : ''}
                {chosenRecord?.prep.grid ? ` · ${chosenRecord.prep.grid.bpm.toFixed(1)} BPM` : ''}
              </div>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={reroll} disabled={!canChange || busy || nothingElse} title={rerollTitle} data-testid="perform-reroll" data-tutorial="perform-reroll">
              Reroll
            </button>
          </div>
        )}
        {repeatsNext && upcoming && (
          <div className="pf-note pf-note-warn pf-running-low" data-testid="perform-running-low">
            <span>
              <strong>Running low:</strong> “{recordLabel(byId.get(upcoming.recordId), upcoming.recordId)}” repeats next. It was already played in this set.
            </span>
            {quickPlan && quickPlan.ready.length > 0 && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void acceptMore()} data-testid="perform-running-low-accept">
                Accept suggestions for {quickPlan.ready.length} {quickPlan.ready.length === 1 ? 'record' : 'records'}
              </button>
            )}
          </div>
        )}
        {confirmPick && (
          <ConfirmDialog
            title={`Play “${recordLabel(byId.get(confirmPick.recordId), confirmPick.recordId)}” at ${formatStretch(stretchPercent(confirmPick.bpm, targetBpm))}?`}
            message={
              <p>
                It is <span className="num">{confirmPick.bpm.toFixed(confirmPick.bpm % 1 === 0 ? 0 : 1)}</span> BPM. Stretched to <span className="num">{targetBpm}</span> BPM it plays{' '}
                <span className="num">{Math.abs(confirmPick.stretch * 100).toFixed(1)}%</span> {confirmPick.stretch > 0 ? 'faster' : 'slower'}, which is heard as an effect, and its groove is unlikely to line up for the
                low swap.
              </p>
            }
            confirmLabel="Play it next anyway"
            onConfirm={() => {
              const recordId = confirmPick.recordId
              setConfirmPick(null)
              void pick(recordId, true)
            }}
            onClose={() => setConfirmPick(null)}
          />
        )}
        {upcoming && closed && <p className="pf-note pf-note-warn">{lockReason}</p>}

        <div className="pf-switch">
          <label className="pf-switch-label" htmlFor="pf-playlist-switch">
            Selecting from
          </label>
          <select
            id="pf-playlist-switch"
            className="select"
            value={sessionPlaylistId ?? ''}
            disabled={busy}
            onChange={(event) => {
              // Let go of the keyboard once the choice is made: a select that keeps the focus takes the
              // arrow keys, and the next thing the human presses is meant for the decks.
              event.currentTarget.blur()
              void switchPlaylist(event.target.value)
            }}
            onKeyDown={(event) => {
              // A closed select changes its value on a typed letter. Here that would redirect the
              // session to another playlist on a stray key; the list is chosen from with the arrows or the pointer.
              if (isTypeAheadKey(event)) event.preventDefault()
            }}
            title="README 11: direct playback to another playlist; the mix goes from a record of this playlist into one of the new one"
            data-testid="perform-playlist-switch"
          >
            {library.playlists.map((playlist) => {
              const prepared = playlist.recordIds.filter((id) => {
                const record = byId.get(id)
                return record !== undefined && recordStatus(record) === 'prepared'
              }).length
              return (
                <option key={playlist.id} value={playlist.id} disabled={prepared === 0 && playlist.id !== sessionPlaylistId}>
                  {playlist.name} ({prepared} prepared)
                </option>
              )
            })}
          </select>
        </div>
        {switchNote && <p className="pf-note">{switchNote}</p>}

        <div className="pf-search">
          <input
            className="input"
            type="search"
            placeholder={canChange ? 'Pick manually: search, then Enter…' : 'Manual pick unavailable'}
            value={search}
            disabled={!canChange}
            title={canChange ? undefined : lockReason}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              // Enter plays the first record that can be played, as in any search box with one obvious answer.
              if (event.key !== 'Enter') return
              const first = searchResults.find((result) => result.reason === null)
              if (!first) return
              event.preventDefault()
              void pick(first.record.id)
            }}
            data-testid="perform-search"
          />
        </div>
        {searchResults.length > 0 && (
          <ul className="pf-search-results">
            {searchResults.map(({ record, reason }) => (
              <li key={record.id}>
                <button type="button" disabled={reason !== null || !canChange || busy} onClick={() => void pick(record.id)} title={reason ?? 'Make this the next record'}>
                  <span className="truncate grow">
                    {record.title} <span className="faint">— {record.artists.join(', ')}</span>
                  </span>
                  <span className={reason ? 'pf-search-reason' : 'pf-search-go'}>{reason ?? 'play next'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {search.trim() !== '' && searchResults.length === 0 && <p className="pf-note">Nothing in this playlist matches “{search.trim()}”.</p>}

        {selection && (
          <>
            <h3 className="pf-h">Why</h3>
            <ul className="pf-rationale selectable">
              {selection.rationale.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>

            <h3 className="pf-h">
              Candidates <span className="num">{selection.candidates.length}</span>
              <span className="pf-h-hint">{canChange ? 'click a row to play it next' : ''}</span>
            </h3>
            <div className="pf-cand-wrap">
              <table className="pf-cand" data-testid="perform-candidates">
                <thead>
                  <tr>
                    <th>Record</th>
                    {COMPONENTS.map((component) => (
                      <th key={component.key} title={`${component.title}. Weight ${Math.round(SELECTION_WEIGHTS[component.key] * 100)}% of the total.`}>
                        {component.label}
                        <span className="num">{Math.round(SELECTION_WEIGHTS[component.key] * 100)}%</span>
                      </th>
                    ))}
                    <th title="Weighted total, 0..1">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {selection.candidates.map((candidate: CandidateScore, rank) => {
                    const record = byId.get(candidate.recordId)
                    const chosen = candidate.recordId === selection.chosen
                    const showNotes = chosen || expanded === candidate.recordId
                    return [
                      <tr
                        key={candidate.recordId}
                        className={`${chosen ? 'is-chosen' : ''}${canChange && !chosen ? ' is-pickable' : ''}`}
                        data-testid="perform-candidate"
                        title={chosen ? 'The chosen record' : canChange ? 'Click to play this record next' : lockReason}
                        onClick={() => (chosen ? undefined : void pick(candidate.recordId))}
                      >
                        <td className="pf-cand-name">
                          <button
                            type="button"
                            className="pf-cand-toggle"
                            aria-expanded={showNotes}
                            aria-label="Show the notes for this candidate"
                            onClick={(event) => {
                              event.stopPropagation()
                              setExpanded(expanded === candidate.recordId ? null : candidate.recordId)
                            }}
                          >
                            {rank + 1}
                          </button>
                          <span className="truncate">
                            {recordLabel(record, candidate.recordId)}
                            {record?.key && <span className="faint num"> {record.key.camelot}</span>}
                          </span>
                        </td>
                        {COMPONENTS.map((component) => (
                          <ScoreCell key={component.key} value={candidate[component.key]} component={component.key} />
                        ))}
                        <ScoreCell value={candidate.total} component="total" />
                      </tr>,
                      showNotes && candidate.notes.length > 0 && (
                        <tr key={`${candidate.recordId}-notes`} className={`pf-cand-notes${chosen ? ' is-chosen' : ''}`}>
                          <td colSpan={COMPONENTS.length + 2} className="selectable">
                            {candidate.notes.join(' ')}
                          </td>
                        </tr>
                      ),
                    ]
                  })}
                </tbody>
              </table>
            </div>

            <h3 className="pf-h" title="README 9c: the most recently played share of the collection is not eligible">
              Excluded as recently played <span className="num">{selection.excludedRecent.length}</span>
            </h3>
            {selection.excludedRecent.length > 0 ? (
              <ul className="pf-chips">
                {selection.excludedRecent.map((id) => (
                  <li key={id} className="pill">
                    {recordLabel(byId.get(id), id)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pf-note">Nothing was excluded for having been played recently.</p>
            )}

            {selection.excludedOther.length > 0 && (
              <>
                <h3 className="pf-h">
                  Not playable <span className="num">{selection.excludedOther.length}</span>
                </h3>
                <ul className="pf-excluded">
                  {selection.excludedOther.map(({ recordId, reason }) => (
                    <li key={recordId}>
                      <span className="truncate">{recordLabel(byId.get(recordId), recordId)}</span>
                      <span className="pf-search-reason">{reason}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}

        {transition && (
          <>
            <h3 className="pf-h">How the transition is choreographed</h3>
            <ul className="pf-rationale selectable">
              {transition.rationale.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}
