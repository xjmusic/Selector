import { formatBars } from '@core/format'
import { barNumberOf, beatToSec } from '@core/grid'
import { keyName } from '@core/harmony'
import { STEADY_GRID_CONFIDENCE } from '@shared/grid'
import { BANDS, type Band, type Preparation, type RecordAnalysis, type RecordStructure, type Section } from '@shared/types'
import type { Commands } from './actions'
import { ROLE_LABEL } from './draw'
import { Glyph } from './icons'
import { DEFAULT_METER } from './prepEdit'

interface VerdictPanelProps {
  prep: Preparation
  structure: RecordStructure
  /** The cached analysis, whatever grid it was made for (key, loudness and crossovers do not depend on the grid). */
  analysis: RecordAnalysis | null
  /** False while the cached analysis was computed against an older grid: per-section energy is then withheld. */
  analysisCurrent: boolean
  commands: Commands
}

const ROLE_CLASS: Record<Section['role'], string> = {
  intro: 'prep-role-intro',
  drop: 'prep-role-drop',
  break: 'prep-role-break',
  'preprime-break': 'prep-role-preprime',
  'prime-drop': 'prep-role-prime',
  'postprime-break': 'prep-role-postprime',
}

const BAND_NAME: Record<Band, string> = { low: 'Low', mid: 'Mid', high: 'High' }

function EnergyBars({ energy }: { energy: Record<Band, number> | undefined }) {
  if (!energy) return <span className="faint">—</span>
  return (
    <span className="prep-energy" role="img" aria-label={BANDS.map((band) => `${BAND_NAME[band]} ${Math.round(energy[band] * 100)}%`).join(', ')}>
      {BANDS.map((band) => (
        <span key={band} className={`prep-energy-bar prep-band-${band}`} title={`${BAND_NAME[band]} ${Math.round(energy[band] * 100)}%`}>
          <span style={{ width: `${Math.round(Math.min(1, energy[band]) * 100)}%` }} />
        </span>
      ))}
    </span>
  )
}

function Runway({ title, beats, prep, tone, hint }: { title: string; beats: number; prep: Preparation; tone: string; hint: string }) {
  const meter = prep.meter ?? DEFAULT_METER
  const seconds = prep.grid ? (beats * 60) / prep.grid.bpm : undefined
  return (
    <div className={`prep-runway ${tone}`} title={hint}>
      <span className="prep-runway-title">{title}</span>
      <span className="prep-runway-value num">{formatBars(beats / meter.beatsPerBar)}</span>
      <span className="num faint">{seconds !== undefined ? `${seconds.toFixed(1)} s` : '—'}</span>
    </div>
  )
}

/** Everything the app concludes from the human's labels (README 8d, 8e), live. */
export function VerdictPanel({ prep, structure, analysis, analysisCurrent, commands }: VerdictPanelProps) {
  const meter = prep.meter ?? DEFAULT_METER
  const grid = prep.grid
  const errors = structure.issues.filter((issue) => issue.severity === 'error')
  const warnings = structure.issues.filter((issue) => issue.severity === 'warning')
  const prime = structure.prime
  const detected = analysis?.suggestedGrid

  return (
    <section className="prep-panel prep-verdict-panel" aria-label="Check">
      <header className="prep-panel-head">
        <h3 title="What XJ Selector makes of your grid and markers: whether the record can be confirmed, and how it will mix">Check</h3>
        {structure.valid ? (
          <span className="pill pill-ok" data-testid="prepare-verdict" data-tutorial="prepare-verdict" title="A Prime Drop with a Break before and after it, all on the grid: nothing stands in the way of Confirm">
            <Glyph name="check" size={12} /> ready to confirm
          </span>
        ) : (
          <span className="pill pill-danger" data-testid="prepare-verdict" data-tutorial="prepare-verdict">
            {errors.length} to fix
          </span>
        )}
        {warnings.length > 0 && (
          <span className="pill pill-warn">
            {warnings.length} to check
          </span>
        )}
      </header>
      <div className="prep-panel-body prep-verdict">
        {structure.issues.length > 0 && (
          <ul className="prep-issues">
            {[...errors, ...warnings].map((issue, index) => (
              <li key={`${issue.code}-${issue.markerId ?? ''}-${index}`}>
                <button
                  type="button"
                  className={`prep-issue prep-issue-${issue.severity}`}
                  disabled={!issue.markerId}
                  onClick={() => issue.markerId && commands.jumpToMarker(issue.markerId)}
                  title={issue.markerId ? 'Jump to this marker' : undefined}
                >
                  <Glyph name="alert" size={13} />
                  <span>{issue.message}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <h4 className="prep-subhead" title="How this record enters and leaves a mix. A runway is the stretch of the record over which two records are blended.">
          How it mixes
        </h4>
        {prime ? (
          <div className="prep-runways">
            <Runway
              title="Mix-in"
              beats={prime.mixInBeats}
              prep={prep}
              tone="prep-runway-in"
              hint="Mix-in runway (Preprime Break → Prime Drop): the room this record has to come in while the previous one is mixed out. Like the distance from your mix-in cue to the drop."
            />
            <Runway title="Plays solo" beats={prime.primeBeats} prep={prep} tone="prep-runway-prime" hint="Prime Drop → Postprime Break: your favourite part. Nothing is ever mixed over it." />
            <Runway
              title="Mix-out"
              beats={prime.mixOutBeats}
              prep={prep}
              tone="prep-runway-out"
              hint="Mix-out runway (Postprime Break → end of the audio): the room the next record has to come in over this one."
            />
          </div>
        ) : (
          <p className="faint prep-verdict-note">
            Appears once you have marked your favourite part (the Prime Drop) and it has a Break before and after it. Those two become the Preprime and Postprime Breaks:
            where this record is mixed in, and where the next one takes over.
          </p>
        )}

        <h4 className="prep-subhead">
          Sections
          {analysis && !analysisCurrent && <span className="faint prep-subhead-note"> · energy returns when the analysis has caught up with the grid</span>}
        </h4>
        {structure.sections.length > 0 ? (
          <table className="table prep-sections-table">
            <colgroup>
              <col />
              <col className="prep-col-from" />
              <col className="prep-col-length" />
              <col className="prep-col-phrases" />
              <col className="prep-col-energy" />
            </colgroup>
            <thead>
              <tr>
                <th>Section</th>
                <th className="cell-num">Bar</th>
                <th className="cell-num">Length</th>
                <th>Phrases</th>
                <th>Energy</th>
              </tr>
            </thead>
            <tbody>
              {structure.sections.map((section, index) => {
                const isTail = index === structure.sections.length - 1
                return (
                  <tr key={section.index} onClick={() => grid && commands.jumpTo(beatToSec(grid, section.startBeat))}>
                    <td>
                      <span className={`prep-role ${ROLE_CLASS[section.role]}`}>{ROLE_LABEL[section.role]}</span>
                    </td>
                    <td className="cell-num">{barNumberOf(meter, section.startBeat)}</td>
                    <td className="cell-num">{formatBars(section.bars)}</td>
                    <td>
                      {section.role === 'intro' || isTail ? (
                        <span className="faint" title="Runs to the edge of the file, so it is not judged as a phrase">
                          open
                        </span>
                      ) : section.phraseAligned && section.barAligned ? (
                        <span className="prep-ok">4-bar ✓</span>
                      ) : (
                        <span className="prep-warn" title={section.barAligned ? 'Not a whole number of 4-bar phrases' : 'Does not start on a bar line'}>
                          {section.barAligned ? 'odd length' : 'off the bar'}
                        </span>
                      )}
                    </td>
                    <td>
                      <EnergyBars energy={section.energy} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <p className="faint prep-verdict-note">No sections yet: they are the stretches between your markers.</p>
        )}

        <h4 className="prep-subhead">Insights</h4>
        {structure.insights.length > 0 ? (
          <ul className="prep-insights">
            {structure.insights.map((insight, index) => (
              <li key={index}>{insight}</li>
            ))}
          </ul>
        ) : (
          <p className="faint prep-verdict-note">Nothing to say yet.</p>
        )}

        <h4 className="prep-subhead">Analysis</h4>
        {analysis ? (
          <dl className="prep-facts">
            <dt>Key</dt>
            <dd>
              <span className="pill pill-accent num">{analysis.key.camelot}</span> {keyName(analysis.key)}{' '}
              <span className="faint num">· {Math.round(analysis.key.confidence * 100)}% sure</span>
            </dd>
            <dt>Isolator</dt>
            <dd className="prep-crossover">
              <span className="pill pill-low">Low</span>
              <span className="num">{Math.round(analysis.bands.lowMidHz)} Hz</span>
              <span className="pill pill-mid">Mid</span>
              <span className="num">{Math.round(analysis.bands.midHighHz)} Hz</span>
              <span className="pill pill-high">High</span>
            </dd>
            <dt>Energy split</dt>
            <dd>
              <span className="prep-share" role="img" aria-label="Share of energy per band">
                {BANDS.map((band) => (
                  <span
                    key={band}
                    className={`prep-share-part prep-band-${band}`}
                    style={{ flexGrow: Math.max(0.02, analysis.bands.energyShare[band]) }}
                    title={`${BAND_NAME[band]} ${Math.round(analysis.bands.energyShare[band] * 100)}%`}
                  />
                ))}
              </span>
              <span className="num faint prep-share-text">
                {BANDS.map((band) => `${Math.round(analysis.bands.energyShare[band] * 100)}%`).join(' · ')}
              </span>
            </dd>
            <dt>Loudness</dt>
            <dd className="num">
              {analysis.loudness.lufs !== undefined ? `${analysis.loudness.lufs.toFixed(1)} LUFS · ` : ''}
              {analysis.loudness.rmsDb.toFixed(1)} dB RMS · peak {analysis.loudness.peakDb.toFixed(1)} dB
            </dd>
            <dt>Play gain</dt>
            <dd className="num">
              {analysis.loudness.gainDb >= 0 ? '+' : ''}
              {analysis.loudness.gainDb.toFixed(1)} dB
            </dd>
            <dt>Tempo</dt>
            <dd className="num">
              {grid ? `${grid.bpm.toFixed(2)} chosen` : 'none chosen'}
              {detected ? ` · ${detected.bpm.toFixed(2)} detected (${detected.confidence >= STEADY_GRID_CONFIDENCE ? 'steady' : 'check by ear'})` : ''}
            </dd>
          </dl>
        ) : (
          <p className="faint prep-verdict-note">Key, loudness and the isolator's crossover frequencies appear when the analysis has run.</p>
        )}
      </div>
    </section>
  )
}
