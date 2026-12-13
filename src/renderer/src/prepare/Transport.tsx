import { useEffect, useRef, useState, type RefObject } from 'react'
import { secToBeat } from '@core/grid'
import type { Commands, Facts } from './actions'
import { formatTime, playheadLabel } from './gridMath'
import { Glyph } from './icons'
import { setSnapToBar } from './session'
import type { Workbench } from './workbench'

interface TransportProps {
  bench: Workbench
  facts: RefObject<Facts>
  commands: Commands
  snapToBar: boolean
  /** False until the audio is decoded; the cursor works before that, playback does not. */
  canPlay: boolean
}

/** Bar.beat and time under the playhead, written straight to the DOM each frame instead of re-rendering React. */
function PositionReadout({ bench, facts }: { bench: Workbench; facts: RefObject<Facts> }) {
  const barBeat = useRef<HTMLSpanElement>(null)
  const time = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    return bench.onPaint(() => {
      const sec = bench.audition.audiblePosition()
      const { grid, meter, durationSec } = facts.current
      // The epsilon keeps a playhead parked exactly on a beat from reading as the beat before it.
      const position = grid ? playheadLabel(meter, Math.floor(secToBeat(grid, sec) + 1e-6)) : '–.–'
      if (barBeat.current && barBeat.current.textContent !== position) barBeat.current.textContent = position
      const clock = `${formatTime(sec)} / ${formatTime(durationSec)}`
      if (time.current && time.current.textContent !== clock) time.current.textContent = clock
    })
  }, [bench, facts])
  return (
    <div className="prep-position" title="Bar.beat and time under the playhead">
      <span ref={barBeat} className="num prep-position-bar" data-testid="prepare-position">
        –.–
      </span>
      <span ref={time} className="num faint prep-position-time" />
    </div>
  )
}

export function Transport({ bench, facts, commands, snapToBar, canPlay }: TransportProps) {
  const [, setTick] = useState(0)
  useEffect(() => bench.audition.subscribe(() => setTick((n) => n + 1)), [bench])
  const { playing, clickOn, clickVolume, blocked } = bench.audition

  return (
    <div className="prep-transport" role="toolbar" aria-label="Transport">
      <button
        type="button"
        className={`btn btn-icon prep-play ${playing ? 'is-playing' : ''}`}
        disabled={!canPlay || blocked !== null}
        onClick={() => bench.audition.toggle()}
        title={blocked ?? (canPlay ? 'Play / pause the original audio (Space)' : 'Decoding the audio…')}
        aria-label={playing ? 'Pause' : 'Play'}
        data-testid="prepare-play"
        data-tutorial="prepare-play"
      >
        <Glyph name={playing ? 'pause' : 'play'} size={16} />
      </button>
      <PositionReadout bench={bench} facts={facts} />

      <div className="prep-transport-group">
        <button
          type="button"
          className={`btn btn-sm prep-toggle ${clickOn ? 'is-on' : ''}`}
          aria-pressed={clickOn}
          onClick={() => bench.audition.setClick(!clickOn)}
          title="Click on every grid beat, accented on bar lines (C)"
          data-tutorial="prepare-click"
        >
          <Glyph name="metronome" size={14} /> Click
        </button>
        <input
          className="range prep-click-volume"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={clickVolume}
          disabled={!clickOn}
          onChange={(event) => bench.audition.setClickVolume(Number(event.target.value))}
          aria-label="Click volume"
          title="Click volume"
        />
      </div>

      <button type="button" className="btn btn-sm" onClick={commands.jumpToLastBars} title="Jump to the last 16 bars to hear whether the grid has drifted (L)">
        <Glyph name="toEnd" size={14} /> Last 16 bars
      </button>

      {blocked !== null ? (
        // Persistent, not a toast: it explains why Play and Space do nothing for as long as that is so.
        <span className="grow truncate prep-audition-blocked" role="status" title={blocked} data-testid="prepare-audition-blocked">
          {blocked}
        </span>
      ) : (
        <span className="grow" />
      )}

      <div className="prep-transport-group" title="What new and dragged markers snap to (S). Hold Shift while dragging for the other one.">
        <span className="faint prep-transport-caption">Snap</span>
        <div className="prep-seg" role="group" aria-label="Snap markers to">
          <button type="button" className={`btn btn-sm prep-toggle ${snapToBar ? '' : 'is-on'}`} aria-pressed={!snapToBar} onClick={() => setSnapToBar(false)}>
            Beat
          </button>
          <button type="button" className={`btn btn-sm prep-toggle ${snapToBar ? 'is-on' : ''}`} aria-pressed={snapToBar} onClick={() => setSnapToBar(true)}>
            Bar
          </button>
        </div>
      </div>

      <div className="prep-seg" role="group" aria-label="Zoom">
        <button type="button" className="btn btn-sm btn-icon" onClick={() => bench.zoomAtPlayhead(1 / 1.6)} title="Zoom out (−)" aria-label="Zoom out">
          <Glyph name="zoomOut" size={14} />
        </button>
        <button type="button" className="btn btn-sm btn-icon" onClick={() => bench.zoomAtPlayhead(1.6)} title="Zoom in (+)" aria-label="Zoom in">
          <Glyph name="zoomIn" size={14} />
        </button>
        <button type="button" className="btn btn-sm btn-icon" onClick={() => bench.fit()} title="Show the whole record (0)" aria-label="Show the whole record">
          <Glyph name="fit" size={14} />
        </button>
      </div>
    </div>
  )
}
