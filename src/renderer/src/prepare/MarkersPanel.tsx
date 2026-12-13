import { useEffect, useRef, useState } from 'react'
import { beatToSec } from '@core/grid'
import type { Marker, MarkerId, Preparation, SectionRole } from '@shared/types'
import type { Commands } from './actions'
import { formatBarBeat, formatTime } from './gridMath'
import { Glyph } from './icons'
import { DEFAULT_METER, deleteMarker, setMarkerLabel, setPrimeDrop, toggleMarkerKind } from './prepEdit'
import { editPrep, selectMarker } from './session'

interface MarkersPanelProps {
  prep: Preparation
  roles: ReadonlyMap<MarkerId, SectionRole>
  selectedMarkerId: MarkerId | null
  /** Labels the validator rejected (off the end, duplicate beat…), by id. */
  flagged: ReadonlySet<MarkerId>
  commands: Commands
}

const ROLE_PILL: Partial<Record<SectionRole, { className: string; text: string; title: string }>> = {
  'prime-drop': { className: 'pill pill-prime', text: 'Prime Drop', title: 'The signature drop: always played solo' },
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
      placeholder="label"
      maxLength={60}
      aria-label="Label text"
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

/** The labels as a table, mirroring the flags on the canvas (README 8c, 8d). */
export function MarkersPanel({ prep, roles, selectedMarkerId, flagged, commands }: MarkersPanelProps) {
  const meter = prep.meter ?? DEFAULT_METER
  const grid = prep.grid
  const selectedRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedMarkerId])

  const drops = prep.markers.filter((m) => m.kind === 'drop').length
  return (
    <section className="prep-panel prep-markers-panel" aria-label="Labels">
      <header className="prep-panel-head">
        <h3>Labels</h3>
        <span className="num faint">
          {drops} drop{drops === 1 ? '' : 's'} · {prep.markers.length - drops} break{prep.markers.length - drops === 1 ? '' : 's'}
        </span>
        <span className="grow" />
        <button type="button" className="btn btn-sm prep-add-drop" onClick={() => commands.addLabel('drop')} title="Label the beat under the playhead as a Drop (D)">
          + Drop <span className="kbd">D</span>
        </button>
        <button type="button" className="btn btn-sm prep-add-break" onClick={() => commands.addLabel('break')} title="Label the beat under the playhead as a Break (B)">
          + Break <span className="kbd">B</span>
        </button>
      </header>
      <div className="prep-panel-body prep-panel-flush">
        {prep.markers.length === 0 ? (
          <div className="prep-panel-empty">
            <p>No labels yet.</p>
            <p className="faint">
              Play the record and press <span className="kbd">D</span> on the first beat of each main section and <span className="kbd">B</span> on the first beat of each
              break — about a dozen in all. Then select the signature drop and press <span className="kbd">P</span>.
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
              <col />
              <col className="prep-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th className="cell-num">Bar</th>
                <th className="cell-num prep-col-beat">Beat</th>
                <th className="cell-num">Time</th>
                <th>Kind</th>
                <th>Role</th>
                <th>Label</th>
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
                    className={`${selected ? 'is-selected' : ''} ${flagged.has(marker.id) ? 'is-flagged' : ''}`}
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
                        <span className={pill.className} title={pill.title}>
                          {pill.text}
                        </span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td>
                      <LabelInput marker={marker} />
                    </td>
                    <td className="prep-row-actions">
                      {marker.kind === 'drop' && (
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm btn-icon ${isPrime ? 'prep-prime-on' : ''}`}
                          title={isPrime ? 'This is the Prime Drop' : 'Set as Prime Drop (P)'}
                          aria-pressed={isPrime}
                          onClick={(event) => {
                            event.stopPropagation()
                            selectMarker(marker.id)
                            editPrep((current) => setPrimeDrop(current, marker.id))
                          }}
                        >
                          <Glyph name={isPrime ? 'starFilled' : 'star'} size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-icon"
                        title="Delete this label (Del)"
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
