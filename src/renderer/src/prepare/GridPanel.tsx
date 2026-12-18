import { useEffect, useRef, useState } from 'react'
import { MAX_BPM, MIN_BPM } from '@core/grid'
import { STEADY_GRID_CONFIDENCE } from '@shared/grid'
import type { BeatGrid, Preparation, RecordAnalysis, RecordId } from '@shared/types'
import { phaseFor } from '../audio/analysisService'
import { toast } from '../state/toasts'
import type { Commands } from './actions'
import { nudgeBpm, roundBpm, sameGrid, shiftGrid } from './gridMath'
import { DEFAULT_METER, RETIME_ABOVE, nearestPhase, scaleTempo, setGrid, setMeter, setTempo } from './prepEdit'
import { editPrep, usePrepare } from './session'
import { EMPTY_TAPS, TAP_MIN_COUNT, tap, tapBpm, type TapState } from './tapTempo'

interface GridPanelProps {
  prep: Preparation
  /** The record's cached analysis, current or not: its detected grid does not depend on the chosen one. */
  analysis: RecordAnalysis | null
  commands: Commands
  /** Incremented by the screen's keyboard handler when T is pressed. */
  tapSignal: number
  recordId: RecordId
  /** The tempo in the file's tags when it disagrees with the grid (`tagBpmHintOf`): offered as a one-click correction. */
  tagBpm?: number
  /** That tempo is the one of Serato's beat grid in the file, not of a plain BPM tag. */
  tagIsSerato?: boolean
}

/** Holding a nudge button or key makes one undo step, not twenty. */
const NUDGE = { windowMs: 900 }

const BEATS_PER_BAR = [2, 3, 4, 5, 6, 7, 8, 9, 12]
const BEAT_UNITS = [2, 4, 8, 16]

function detectedGridOf(analysis: RecordAnalysis | null): BeatGrid | null {
  const suggestion = analysis?.suggestedGrid
  return suggestion ? { bpm: roundBpm(suggestion.bpm), firstBeatSec: suggestion.firstBeatSec } : null
}

export function GridPanel({ prep, analysis, commands, tapSignal, recordId, tagBpm, tagIsSerato }: GridPanelProps) {
  const grid = prep.grid
  const meter = prep.meter ?? DEFAULT_METER
  const [bpmText, setBpmText] = useState(grid ? grid.bpm.toFixed(2) : '')
  const [taps, setTaps] = useState<TapState>(EMPTY_TAPS)
  const tapsRef = useRef(taps)
  const detected = detectedGridOf(analysis)

  useEffect(() => {
    setBpmText(grid ? grid.bpm.toFixed(2) : '')
  }, [grid?.bpm])

  const applyBpm = (bpm: number, key: string, windowMs = NUDGE.windowMs): void => {
    editPrep((current) => setGrid(current, { bpm, firstBeatSec: current.grid?.firstBeatSec ?? 0 }), { key, windowMs })
  }

  /**
   * A corrected tempo (more than RETIME_ABOVE away): the labels stay on their audio, and the beats are found
   * again at the new tempo so the click lands on the kick, not on wherever the old phase happened to be.
   */
  const correctTempo = (bpm: number, key: string): void => {
    editPrep((current) => setTempo(current, { bpm, firstBeatSec: current.grid?.firstBeatSec ?? 0 }), { key, windowMs: 0 })
    phaseFor(recordId, bpm).then(
      (found) => {
        const now = usePrepare.getState()
        const present = now.history.present.grid
        // The human may have moved on (another record, another tempo) while the beats were being found.
        if (now.recordId !== recordId || !present || present.bpm !== bpm || !(found.confidence > 0)) return
        const firstBeatSec = nearestPhase(found.firstBeatSec, present.firstBeatSec, bpm)
        editPrep((current) => setGrid(current, { bpm, firstBeatSec }), { key, windowMs: 10_000 })
      },
      (error: unknown) => toast.error(`The beats could not be found at ${bpm} BPM: ${error instanceof Error ? error.message : String(error)}. Nudge the grid onto the kick by hand.`),
    )
  }

  const commitBpmText = (): void => {
    const value = Number(bpmText.replace(',', '.'))
    if (!Number.isFinite(value) || value < MIN_BPM || value > MAX_BPM) {
      setBpmText(grid ? grid.bpm.toFixed(2) : '')
      return
    }
    // Typing more decimals than the field shows is allowed: 124.005 is a legitimate tempo for a long record.
    const bpm = Math.round(value * 1e4) / 1e4
    if (grid && Math.abs(bpm / grid.bpm - 1) > RETIME_ABOVE) correctTempo(bpm, 'bpm-typed')
    else applyBpm(bpm, 'bpm-typed', 0)
  }

  const onTap = (): void => {
    const next = tap(tapsRef.current, performance.now())
    tapsRef.current = next
    setTaps(next)
    const bpm = tapBpm(next)
    if (bpm !== null) applyBpm(bpm, 'tap', 2500)
  }
  const tapHandler = useRef(onTap)
  tapHandler.current = onTap
  useEffect(() => {
    if (tapSignal > 0) tapHandler.current()
  }, [tapSignal])

  const nudge = (delta: number): void => {
    if (grid) editPrep((current) => (current.grid ? setGrid(current, nudgeBpm(current.grid, delta)) : current), { key: 'bpm-nudge', ...NUDGE })
  }
  const shift = (ms: number): void => {
    editPrep((current) => (current.grid ? setGrid(current, shiftGrid(current.grid, ms / 1000)) : current), { key: 'grid-shift', ...NUDGE })
  }
  const tapped = tapBpm(taps)
  const usingDetected = detected !== null && sameGrid(grid, detected)
  // Confidence is how well the tempo holds across the record; said in words, because "83% sure" reads as a guess.
  const confidence = analysis?.suggestedGrid?.confidence ?? 0
  const steady = confidence >= STEADY_GRID_CONFIDENCE
  const held = Math.round(confidence * 100)

  return (
    <section className="prep-panel prep-grid-panel" aria-label="Grid and meter" data-tutorial="prepare-grid">
      <header className="prep-panel-head">
        <h3>Beat grid</h3>
        {grid &&
          usingDetected &&
          !prep.confirmed &&
          (steady ? (
            <span
              className="pill pill-ok"
              data-testid="prepare-grid-trust"
              title={`The detected tempo holds from the first beat to the last (${held}% of the record's rhythmic stretches sit on this grid). Give it a listen with the click, then move on.`}
            >
              Steady tempo · locked
            </span>
          ) : (
            <span
              className="pill pill-warn"
              data-testid="prepare-grid-trust"
              title={`The detected tempo does not hold everywhere (${held}% of the record's rhythmic stretches sit on this grid): the tempo may drift, or the BPM may be slightly off. Listen with the click, to the end of the record.`}
            >
              Check this grid
            </span>
          ))}
      </header>
      <div className="prep-panel-body prep-tools">
        <div className="prep-tool-row">
          <label className="prep-tool-label" htmlFor="prep-bpm">
            BPM
          </label>
          <input
            id="prep-bpm"
            className="input num prep-bpm"
            inputMode="decimal"
            value={bpmText}
            placeholder="—"
            data-testid="prepare-bpm"
            onChange={(event) => setBpmText(event.target.value)}
            onBlur={commitBpmText}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                setBpmText(grid ? grid.bpm.toFixed(2) : '')
                event.currentTarget.blur()
              }
            }}
          />
          <div className="prep-seg">
            <button type="button" className="btn btn-sm" disabled={!grid} onClick={() => editPrep((current) => scaleTempo(current, 0.5))} title="Halve the tempo (markers stay on their audio)">
              ÷2
            </button>
            <button type="button" className="btn btn-sm" disabled={!grid} onClick={() => editPrep((current) => scaleTempo(current, 2))} title="Double the tempo (markers stay on their audio)">
              ×2
            </button>
          </div>
          <button type="button" className="btn btn-sm prep-tap" onClick={onTap} title="Tap along with the beat (T)">
            Tap{taps.times.length > 0 && taps.times.length < TAP_MIN_COUNT ? ` ${taps.times.length}` : tapped !== null ? ` ${tapped.toFixed(1)}` : ''}
          </button>
        </div>
        <div className="prep-tool-row">
          <span className="prep-tool-label">Nudge</span>
          <div className="prep-seg">
            {[-0.1, -0.01, 0.01, 0.1].map((delta) => (
              <button key={delta} type="button" className="btn btn-sm num" disabled={!grid} onClick={() => nudge(delta)} title={`${delta > 0 ? 'Raise' : 'Lower'} the tempo by ${Math.abs(delta)} BPM`}>
                {delta > 0 ? '+' : '−'}
                {Math.abs(delta)}
              </button>
            ))}
          </div>
        </div>
        <div className="prep-tool-row">
          <span className="prep-tool-label">First beat</span>
          <span className="num prep-tool-value" data-testid="prepare-first-beat">
            {grid ? `${(grid.firstBeatSec * 1000).toFixed(1)} ms` : '—'}
          </span>
          <div className="prep-seg">
            {[-10, -1, 1, 10].map((ms) => (
              <button key={ms} type="button" className="btn btn-sm num" disabled={!grid} onClick={() => shift(ms)} title={`Move the whole grid ${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}`}>
                {ms > 0 ? '+' : '−'}
                {Math.abs(ms)}
              </button>
            ))}
          </div>
        </div>
        <div className="prep-tool-row">
          <span className="prep-tool-label">Playhead</span>
          <button type="button" className="btn btn-sm" disabled={!grid} onClick={commands.alignBeatHere} title="Shift the grid so the nearest beat line sits on the playhead">
            Beat here
          </button>
          <button type="button" className="btn btn-sm" disabled={!grid} onClick={commands.setFirstBeatHere} title="Make the playhead beat 0 of the record (markers keep their place in the audio)">
            First beat here
          </button>
        </div>
        <div className="prep-tool-row prep-detected">
          <span className="prep-tool-label">Detected</span>
          {detected && analysis?.suggestedGrid ? (
            <>
              <span className="num prep-tool-value">
                {detected.bpm.toFixed(2)} <span className={steady ? 'prep-ok' : 'prep-warn'}>· {steady ? 'steady' : 'check by ear'}</span>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={usingDetected}
                onClick={() => editPrep((current) => setGrid(current, detected))}
                title="Use the detected grid: replace the tempo and first beat with what the analysis found"
                aria-label="Use detected grid"
              >
                {usingDetected ? 'In use' : 'Use'}
              </button>
            </>
          ) : (
            <span className="faint">available once the record is analysed</span>
          )}
        </div>

        {tagBpm !== undefined && tagBpm >= MIN_BPM && tagBpm <= MAX_BPM && (
          <div className="prep-tool-row prep-detected" data-testid="prepare-tag-bpm">
            <span className="prep-tool-label">{tagIsSerato ? 'Serato' : 'File tag'}</span>
            <span className="num prep-tool-value">
              {Number.isInteger(tagBpm) ? tagBpm : tagBpm.toFixed(2)} <span className="prep-warn">· differs</span>
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => correctTempo(roundBpm(tagBpm), 'bpm-tag')}
              title={`Use the tempo ${tagIsSerato ? "of Serato's beat grid in this file" : "written in the file's tags"}: the labels keep their place in the audio and the beats are found again at that tempo`}
              data-testid="prepare-use-tag-bpm"
            >
              Use {tagIsSerato ? 'Serato' : 'tag'} BPM ({Number.isInteger(tagBpm) ? tagBpm : tagBpm.toFixed(2)})
            </button>
          </div>
        )}

        <div className="prep-tool-divider" />

        <div className="prep-tool-row">
          <span className="prep-tool-label">Meter</span>
          <select
            className="select num prep-meter-select"
            aria-label="Beats per bar"
            value={meter.beatsPerBar}
            onChange={(event) => editPrep((current) => setMeter(current, { beatsPerBar: Number(event.target.value) }))}
          >
            {(BEATS_PER_BAR.includes(meter.beatsPerBar) ? BEATS_PER_BAR : [...BEATS_PER_BAR, meter.beatsPerBar].sort((a, b) => a - b)).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span className="faint">/</span>
          <select
            className="select num prep-meter-select"
            aria-label="Beat unit"
            value={meter.beatUnit}
            onChange={(event) => editPrep((current) => setMeter(current, { beatUnit: Number(event.target.value) }))}
          >
            {(BEAT_UNITS.includes(meter.beatUnit) ? BEAT_UNITS : [...BEAT_UNITS, meter.beatUnit].sort((a, b) => a - b)).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-sm" disabled={!grid} onClick={commands.setDownbeatHere} title="The beat under the playhead becomes the first beat of a bar (Shift+D)">
            Downbeat here
          </button>
        </div>
        <p className="prep-tool-hint faint">
          Bars start on beat <span className="num">{meter.downbeatOffset}</span>. Drag the ruler to slide the grid; <span className="kbd">Alt</span>-drag a far beat to stretch
          the tempo.
        </p>
      </div>
    </section>
  )
}
