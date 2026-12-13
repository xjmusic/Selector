import { useEffect, useRef, useState } from 'react'
import { beatToSec } from '@core/grid'
import type { Marker, MarkerId, Preparation, SectionRole } from '@shared/types'
import type { Commands } from './actions'
import { formatBarBeat, formatTime } from './gridMath'
import { Glyph } from './icons'
import { DEFAULT_METER, acceptMarker, deleteMarker, setMarkerLabel, toggleMarkerKind } from './prepEdit'
import { editPrep, selectMarker } from './session'

interface MarkersPanelProps {
  prep: Preparation
  roles: ReadonlyMap<MarkerId, SectionRole>
  selectedMarkerId: MarkerId | null
  /** Labels the validator rejected (off the end, duplicate beat…), by id. */
  flagged: ReadonlySet<MarkerId>
  commands: Commands
  /** Labels still flagged as suggestions. */
  suggestedCount: number
  /** What the last suggestion said about itself (little contrast, a break it had to place by rule…). */
  suggestionNotes: readonly string[]
  /** False while there is no analysis of the grid in use to suggest from. */
  canSuggest: boolean
  /** Why not, for the button's tooltip. */
  suggestWait: string | null
  onSuggest(): void
  onClear(): void
}

/** The vocabulary in one line, for someone who knows cue points and not these words yet. */
const LEGEND = 'Break: a part with less going on, where another record can mix in or out (a breakdown, or in hip-hop often a verse with the drums still in). Drop: a main section, such as the hook. Prime Drop: your favourite one, like a cue at the drop; it always plays alone.'

const ROLE_PILL: Partial<Record<SectionRole, { className: string; text: string; title: string }>> = {
  'prime-drop': { className: 'pill pill-prime', text: 'Prime Drop', title: 'Your favourite part of the record: always played solo, nothing is mixed over it' },
  'preprime-break': { className: 'pill prep-pill-derived', text: 'Preprime', title: 'The break before the Prime Drop: where this record is mixed in. Derived, never set by hand.' },
  'postprime-break': { className: 'pill prep-pill-derived', text: 'Postprime', title: 'The break after the Prime Drop: where the next record is mixed in. Derived, never set by hand.' },
}

function LabelInput({ marker }: { marker: Marker }) {
  const [text, setText] = useState(marker.label ?? '')
  useEffect(() => setText(marker.label ?? ''), [marker.label])
  const commit = (): void => editPrep((prep) => setMarkerLabel(prep, marker.id, text))
  return (
    <input
      className="input prep-label-input"
      value={text}
      placeholder="name"
      maxLength={60}
      aria-label="Marker name"
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setText(marker.label ?? '')
          event.currentTarget.blur()
        }
      }}
    />
  )
}

/** The Drops and Breaks as a table, mirroring the flags on the canvas (README 8c, 8d). */
export function MarkersPanel({ prep, roles, selectedMarkerId, flagged, commands, suggestedCount, suggestionNotes, canSuggest, suggestWait, onSuggest, onClear }: MarkersPanelProps) {
  const meter = prep.meter ?? DEFAULT_METER
  const grid = prep.grid
  const selectedRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedMarkerId])

  const drops = prep.markers.filter((m) => m.kind === 'drop').length
  return (
    <section className="prep-panel prep-markers-panel" aria-label="Markers" data-tutorial="prepare-markers">
      <header className="prep-panel-head">
        <h3 title={LEGEND}>Markers</h3>
        <span className="num faint prep-markers-count">
          {drops} drop{drops === 1 ? '' : 's'} · {prep.markers.length - drops} break{prep.markers.length - drops === 1 ? '' : 's'}
        </span>
        <span className="grow" />
        <button
          type="button"
          className="btn btn-sm"
          disabled={!canSuggest}
          onClick={onSuggest}
          data-testid="prepare-suggest"
          title={suggestWait ?? 'Suggest Drops and Breaks from the analysis. Markers you have set or changed yourself are kept.'}
        >
          {suggestedCount > 0 ? 'Suggest again' : 'Suggest'}
        </button>
        <button type="button" className="btn btn-sm prep-add-drop" onClick={() => commands.addLabel('drop')} title="Mark the beat under the playhead as a Drop (D)">
          + Drop <span className="kbd">D</span>
        </button>
        <button type="button" className="btn btn-sm prep-add-break" onClick={() => commands.addLabel('break')} title="Mark the beat under the playhead as a Break (B)">
          + Break <span className="kbd">B</span>
        </button>
      </header>
      {suggestedCount > 0 && (
        <div className="prep-suggest-bar" role="status" data-testid="prepare-suggest-bar">
          <span className="prep-suggested-mark" aria-hidden="true" />
          <span className="grow truncate" title={['Suggested markers are a draft: drag, relabel or delete them. They become yours when you touch them, or all at once when you confirm the record.', ...suggestionNotes].join(' ')}>
            <strong>{suggestedCount} suggested</strong> — a draft to check by ear.{suggestionNotes.length > 0 ? ` ${suggestionNotes[0]}` : ''}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClear} data-testid="prepare-clear-suggestions" title="Remove the markers that are still only suggested. Yours stay.">
            Clear suggestions
          </button>
        </div>
      )}
      <div className="prep-panel-body prep-panel-flush">
        {prep.markers.length === 0 ? (
          <div className="prep-panel-empty">
            <p>No markers yet.</p>
            <p className="faint">{LEGEND}</p>
            <p className="faint">
              Play to the part you would play this record for and press <span className="kbd">P</span>: that is all it takes. Or mark by hand: <span className="kbd">D</span> on the
              first beat of each main section, <span className="kbd">B</span> on the first beat of each break.
            </p>
          </div>
        ) : (
          <table className="table prep-markers-table" data-testid="prepare-markers">
            <colgroup>
              <col className="prep-col-bar" />
              <col className="prep-col-beat" />
              <col className="prep-col-time" />
              <col className="prep-col-kind" />
              <col className="prep-col-role" />
              <col className="prep-col-name" />
              <col className="prep-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th className="cell-num">Bar</th>
                <th className="cell-num prep-col-beat">Beat</th>
                <th className="cell-num">Time</th>
                <th>Kind</th>
                <th>Role</th>
                <th className="prep-col-name">Name</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {prep.markers.map((marker) => {
                const role = roles.get(marker.id) ?? marker.kind
                const pill = ROLE_PILL[role]
                const selected = marker.id === selectedMarkerId
                const isPrime = prep.primeDropMarkerId === marker.id
                return (
                  <tr
                    key={marker.id}
                    ref={selected ? selectedRow : undefined}
                    className={`${selected ? 'is-selected' : ''} ${flagged.has(marker.id) ? 'is-flagged' : ''} ${marker.suggested ? 'is-suggested' : ''}`}
                    data-suggested={marker.suggested ? 'true' : undefined}
                    onClick={() => commands.jumpToMarker(marker.id)}
                  >
                    <td className="cell-num">{formatBarBeat(meter, marker.beat)}</td>
                    <td className="cell-num faint prep-col-beat">{marker.beat}</td>
                    <td className="cell-num faint">{grid ? formatTime(beatToSec(grid, marker.beat)) : '—'}</td>
                    <td>
                      <button
                        type="button"
                        className={`pill prep-kind pill-${marker.kind}`}
                        title="Switch between Drop and Break"
                        onClick={(event) => {
                          event.stopPropagation()
                          selectMarker(marker.id)
                          editPrep((current) => toggleMarkerKind(current, marker.id))
                        }}
                      >
                        {marker.kind === 'drop' ? 'Drop' : 'Break'}
                      </button>
                    </td>
                    <td>
                      {pill ? (
                        <span className={pill.className} title={marker.suggested ? `${pill.title} This one is still a suggestion: check it by ear.` : pill.title}>
                          {pill.text}
                          {marker.suggested ? '?' : ''}
                        </span>
                      ) : marker.suggested ? (
                        <span className="pill prep-pill-suggested" title="Suggested by XJ Selector, not checked by you yet. Touch it (drag, relabel, keep) and it is yours.">
                          suggested
                        </span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td className="prep-col-name">
                      <LabelInput marker={marker} />
                    </td>
                    <td className="prep-row-actions">
                      {marker.suggested && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm btn-icon"
                          title="Keep this suggestion as it is"
                          aria-label="Keep this suggestion"
                          onClick={(event) => {
                            event.stopPropagation()
                            editPrep((current) => acceptMarker(current, marker.id))
                          }}
                        >
                          <Glyph name="check" size={14} />
                        </button>
                      )}
                      {marker.kind === 'drop' && (
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm btn-icon ${isPrime ? 'prep-prime-on' : ''}`}
                          title={isPrime ? 'This is the Prime Drop' : 'This is my favourite part: make it the Prime Drop (P)'}
                          aria-pressed={isPrime}
                          onClick={(event) => {
                            event.stopPropagation()
                            commands.makePrime(marker.id)
                          }}
                        >
                          <Glyph name={isPrime ? 'starFilled' : 'star'} size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-icon"
                        title="Delete this marker (Del)"
                        onClick={(event) => {
                          event.stopPropagation()
                          editPrep((current) => deleteMarker(current, marker.id))
                        }}
                      >
                        <Glyph name="trash" size={14} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
