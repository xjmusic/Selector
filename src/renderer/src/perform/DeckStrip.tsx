import { stripBeat } from './timelineMath'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { formatClock } from '@core/format'
import { isUsableGrid } from '@core/grid'
import { keyName } from '@core/harmony'
import { isUsableMeter } from '@core/structure'
import { playEndMasterBeat, playStartMasterBeat, recordBeatOf } from '@core/timeline'
import { BANDS } from '@shared/types'
import type { Band, Meter, PlayId } from '@shared/types'
import { deckLive, sessionActions, sessionNow, usePlayContext, useSession, type PlayContext } from '../session/store'
import { useLibrary } from '../state/library'
import { attempt } from '../state/toasts'
import { Fader, Knob, Momentary } from './controls'
import { engageEchoOut, performDeckAction } from './deckActions'
import { readPalette, type Palette } from './drawTimeline'
import { onFrame } from './frame'
import { ECHO_RANGE, EQ_RANGE, FADER_RANGE, FILTER_RANGE, eqLabel, filterLabel, formatDb, meterFraction, percentLabel } from './knobMath'
import { ROLE_LABEL, beatsLeft, deckPosition, formatHz, formatStretch, harmonicRelation, isHardStretch, stretchPercent } from './mixModel'
import { markerFacts, markerLabels, recordFacts, sectionLabel, withLabel } from './recordFacts'
import { PITCH_DIP_RATE, PITCH_PUSH_RATE, ROLL_BEATS, ROLL_LABELS } from './shortcuts'
import { columnMapping, peakOf } from './waveCols'

import type { DeckRole } from './deckSlots'

export type { DeckRole }

const ROLE_CHIP: Record<DeckRole, string> = { current: 'NOW', upcoming: 'NEXT', outgoing: 'OUT' }
const BAND_NAME: Record<Band, string> = { low: 'LOW', mid: 'MID', high: 'HIGH' }
const BAND_COLOR: Record<Band, string> = { low: 'var(--band-low)', mid: 'var(--band-mid)', high: 'var(--band-high)' }
const FALLBACK_METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }
/** Beats shown across the scratch strip. */
const STRIP_BEATS = 8

let palette: Palette | null = null

interface DeckStripProps {
  playId: PlayId
  role: DeckRole
  /** The deck this one is mixed with, for the harmonic relation. */
  otherPlayId: PlayId | null
  /** Name of the strip ('A', 'B', …) the play keeps for its whole life. */
  slot: string
  /** The performance keys (Q W E, A S D F, 1–6) act on this deck without Shift. */
  keys?: boolean
}

export function DeckStrip({ playId, role, otherPlayId, slot, keys = false }: DeckStripProps) {
  const context = usePlayContext(playId)
  const other = usePlayContext(otherPlayId)
  const deck = useSession((s) => s.decks[playId])
  const targetBpm = useSession((s) => s.targetBpm)
  const playlists = useLibrary((s) => s.library.playlists)
  const playlistName = playlists.find((p) => p.id === context?.play.playlistId)?.name
  const [open, setOpen] = useState(false)

  const contextRef = useRef<PlayContext | null>(context)
  contextRef.current = context
  const whereRef = useRef<HTMLSpanElement>(null)
  const nextRef = useRef<HTMLSpanElement>(null)
  const mixRef = useRef<HTMLSpanElement>(null)
  const meterRefs = useRef<Record<Band, HTMLSpanElement | null>>({ low: null, mid: null, high: null })
  const autoRefs = useRef<Record<Band, HTMLSpanElement | null>>({ low: null, mid: null, high: null })
  const stripRef = useRef<HTMLCanvasElement>(null)
  const fxRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let lastText = 0
    const setText = (element: HTMLElement | null, text: string): void => {
      if (element && element.textContent !== text) element.textContent = text
    }
    return onFrame((time) => {
      const ctx = contextRef.current
      const live = deckLive(playId, { meters: true })
      for (const band of BANDS) {
        const meter = meterRefs.current[band]
        if (meter) meter.style.transform = `scaleY(${live?.audible ? meterFraction(live.meters[band]).toFixed(3) : 0})`
        const auto = autoRefs.current[band]
        if (auto) auto.style.transform = `scaleY(${(live?.autoGain[band] ?? (role === 'upcoming' ? 0 : 1)).toFixed(3)})`
      }
      const readHead = live?.status === 'scheduled' ? live.positionRecordBeat : ctx ? recordBeatOf(ctx.play, sessionNow()) : 0
      drawStrip(stripRef.current, ctx, ctx ? stripBeat(ctx.play.startRecordBeat, readHead, live !== undefined && live.effect !== 'none') : readHead)
      if (time - lastText < 90 || !ctx) return
      lastText = time
      const now = sessionNow()
      const play = ctx.play
      const start = playStartMasterBeat(play)
      setText(fxRef.current, live && live.effect !== 'none' ? live.effect.toUpperCase() : '')
      if (now < start) {
        setText(whereRef.current, `Enters on its Preprime Break in ${beatsLeft(start - now)} beats`)
        setText(nextRef.current, `Prime Drop ${beatsLeft(start - now + play.prime.mixInBeats)} beats away`)
        setText(mixRef.current, `${formatClock(((start - now) * 60) / Math.max(1, targetBpm))} to go`)
        return
      }
      const recordBeat = live?.status === 'scheduled' ? live.nominalRecordBeat : recordBeatOf(play, now)
      const meter = ctx.record && isUsableMeter(ctx.record.prep.meter) ? ctx.record.prep.meter : FALLBACK_METER
      const position = deckPosition(ctx.structure?.sections ?? [], meter, play, recordBeat)
      // The human's own name for the section ("vocal drop") goes with its role, as on the timeline flags.
      const labels = markerLabels(ctx.record?.prep.markers)
      const sectionName = position.section ? withLabel(ROLE_LABEL[position.section.role], sectionLabel(position.section, labels)) : 'Record'
      setText(whereRef.current, `${sectionName}${position.section?.role === 'prime-drop' ? ' ★ solo' : ''} · ${position.barInSection}.${position.beatInBar}`)
      setText(nextRef.current, position.nextMarker ? `${ROLE_LABEL[position.nextMarker.role]} in ${beatsLeft(position.nextMarker.beats)}` : 'no label ahead')
      const end = playEndMasterBeat(play)
      if (position.beatsToPrime !== undefined) setText(mixRef.current, `Prime Drop in ${beatsLeft(position.beatsToPrime)}`)
      else if (position.primeBeatsLeft !== undefined) setText(mixRef.current, `next record enters in ${beatsLeft(position.primeBeatsLeft)}`)
      else setText(mixRef.current, `out in ${beatsLeft(end - now)}`)
    })
  }, [playId, role, targetBpm])

  if (!context) return null
  const { play, record, analysis, structure } = context
  const controls = deck?.controls
  const disabled = !deck || deck.status === 'failed' || deck.status === 'ended'
  const grid = record && isUsableGrid(record.prep.grid) ? record.prep.grid : undefined
  const meter = record && isUsableMeter(record.prep.meter) ? record.prep.meter : undefined
  const stretch = grid ? stretchPercent(grid.bpm, targetBpm) : 0
  const relation = harmonicRelation(analysis?.key.camelot, other?.analysis?.key.camelot)
  const warnings = structure?.issues.filter((issue) => issue.severity === 'warning') ?? []

  return (
    <article
      className={`pf-deck pf-deck-${role}`}
      data-testid={`perform-deck-${role}`}
      data-slot={slot}
      data-play-id={playId}
      aria-label={`Deck ${slot}: ${record?.title ?? 'record'}`}
    >
      <header className="pf-deck-head">
        <span className="faint num" title={`Deck ${slot}: this record stays on this strip until it has played out`}>
          {slot}
        </span>
        <span className={`pf-role pf-role-${role}`}>{ROLE_CHIP[role]}</span>
        {keys && (
          <span className="pill pf-keys-chip" title="The keyboard (Q W E kills, A S D F, 1–6 rolls) plays this deck: the one whose bass you hear. Hold Shift for the other deck." data-testid="perform-keys-deck">
            KEYS
          </span>
        )}
        <div className="grow">
          <div className="pf-deck-title truncate" title={record?.title}>
            {record?.title ?? 'Record removed from the library'}
          </div>
          <div className="pf-deck-sub truncate">
            {record?.artists.join(', ') || 'Unknown artist'}
            {record?.album ? ` · ${record.album}` : ''}
            {playlistName ? ` · ${playlistName}` : ''}
          </div>
        </div>
        {record?.prep.confirmed && record.prep.quick && (
          <span className="pill pill-warn" title="Prepared from the suggested Drops and Breaks without being opened. Check it by ear in Prepare when there is a moment." data-testid="perform-deck-quick">
            not heard
          </span>
        )}
        <span className="pf-fx num" ref={fxRef} />
        {deck?.status === 'preparing' && (
          <span className="pill pill-warn num" title="Decoding and time-stretching to the session tempo">
            preparing {Math.round(deck.progress * 100)}%
          </span>
        )}
        {deck?.status === 'ready' && <span className="pill num">ready</span>}
        {deck?.status === 'failed' && (
          <span className="pill pill-danger" title={deck.error}>
            failed
          </span>
        )}
        {deck?.late && (
          <span className="pill pill-warn num" title="The deck was not ready in time and joined in phase part-way through">
            late +{deck.lateBeats.toFixed(1)}
          </span>
        )}
      </header>

      <dl className="pf-facts">
        <div
          title={
            grid && isHardStretch(stretch)
              ? `Stretched ${formatStretch(stretch)} to reach ${targetBpm} BPM: far enough to colour the sound. The machine only picks records within the stretch limit in Settings; this one was picked by hand or the limit is wide.`
              : 'Original tempo → session tempo, and the pitch-preserving time-stretch that gets it there (README 9a)'
          }
        >
          <dt>Tempo</dt>
          <dd className="num">
            {grid ? grid.bpm.toFixed(2) : '–'} → {targetBpm}{' '}
            <em className={grid && isHardStretch(stretch) ? 'pf-stretch-hard' : undefined} data-testid="perform-deck-stretch">
              {grid ? formatStretch(stretch) : ''}
            </em>
          </dd>
        </div>
        <div title={analysis ? `Key confidence ${Math.round(analysis.key.confidence * 100)}%` : undefined}>
          <dt>Key</dt>
          <dd>
            <span className="num">{analysis?.key.camelot ?? '–'}</span> {analysis ? keyName(analysis.key) : ''}
            {relation && (
              <span className={`pill pill-${relation.tone} pf-relation`} title={`Against the ${role === 'current' ? 'other' : 'playing'} deck (${other?.analysis?.key.camelot})`}>
                {relation.text}
              </span>
            )}
          </dd>
        </div>
        <div className="pf-fact-minor">
          <dt>Meter</dt>
          <dd className="num">{meter ? `${meter.beatsPerBar}/${meter.beatUnit}` : '–'}</dd>
        </div>
        <div className="pf-fact-minor" title="Loudness trim applied so every record plays at the same perceived level">
          <dt>Trim</dt>
          <dd className="num">{analysis ? `${formatDb(analysis.loudness.gainDb)} dB` : '–'}</dd>
        </div>
        <div className="pf-fact-minor" title="Crossover frequencies of this record's 3-band isolator, calibrated from its spectrum (README 9g)">
          <dt>Bands</dt>
          <dd className="num">
            <span className="pf-band-low">L</span> {analysis ? formatHz(analysis.bands.lowMidHz) : '–'} <span className="pf-band-mid">M</span> {analysis ? formatHz(analysis.bands.midHighHz) : '–'}{' '}
            <span className="pf-band-high">H</span>
          </dd>
        </div>
      </dl>

      <div className="pf-position num" aria-live="off">
        <span className="pf-position-where" ref={whereRef} />
        <span className="pf-position-next" ref={nextRef} />
        <span className="pf-position-mix" ref={mixRef} />
      </div>

      <ScratchStrip playId={playId} canvasRef={stripRef} disabled={disabled} />

      <div className="pf-knobs">
        {BANDS.map((band) => (
          <div className="pf-eq" key={band}>
            <Knob
              label={BAND_NAME[band]}
              value={controls?.eq[band] ?? 1}
              range={EQ_RANGE}
              color={BAND_COLOR[band]}
              format={eqLabel}
              disabled={disabled}
              onChange={(value) => sessionActions.setEq(playId, band, value)}
              testId={`perform-eq-${role}-${band}`}
            />
            <div className="pf-meter" title={`${BAND_NAME[band]}: live level (bar) and automation gain (line)`}>
              <span className="pf-meter-level" style={{ background: BAND_COLOR[band] }} ref={(element) => void (meterRefs.current[band] = element)} />
              <span className="pf-meter-auto" ref={(element) => void (autoRefs.current[band] = element)} />
            </div>
            <button
              type="button"
              className={`pf-kill pf-kill-${band}${controls?.kill[band] ? ' is-active' : ''}`}
              aria-pressed={Boolean(controls?.kill[band])}
              disabled={disabled}
              title={`Kill ${BAND_NAME[band]}`}
              data-testid={`perform-kill-${role}-${band}`}
              // The tutorial's "hit a kill" points at the kills of the record playing now.
              data-tutorial={role === 'current' ? 'perform-kill' : undefined}
              // A kill cuts the instant it goes down, like a hardware or Serato kill: on press, not on release.
              // Keyboard Enter/Space still arrive as a click with no pointer (detail 0).
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                void performDeckAction(playId, { kind: 'kill', band })
              }}
              onClick={(event) => {
                if (event.detail === 0) void performDeckAction(playId, { kind: 'kill', band })
              }}
            >
              KILL
            </button>
          </div>
        ))}
        <div className="pf-knob-col">
          <Knob label="FILTER" value={controls?.filter ?? 0} range={FILTER_RANGE} color="var(--accent)" format={filterLabel} disabled={disabled} onChange={(value) => sessionActions.setFilter(playId, value)} testId={`perform-filter-${role}`} />
        </div>
        <div className="pf-knob-col">
          <Knob label="ECHO" value={controls?.echo ?? 0} range={ECHO_RANGE} color="var(--accent)" format={percentLabel} disabled={disabled} onChange={(value) => sessionActions.setEcho(playId, value)} testId={`perform-echo-${role}`} />
        </div>
        <Fader label="LEVEL" value={controls?.fader ?? 1} range={FADER_RANGE} format={percentLabel} disabled={disabled} onChange={(value) => sessionActions.setFader(playId, value)} testId={`perform-fader-${role}`} />
      </div>

      <div className="pf-pads">
        <Momentary
          active={controls?.pitch !== null && controls?.pitch !== undefined && controls.pitch < 1}
          disabled={disabled}
          title="Pitch dip while held; slips back in phase on release"
          onPress={() => sessionActions.pitchDip(playId, PITCH_DIP_RATE)}
          onRelease={() => sessionActions.pitchDip(playId, null)}
          testId={`perform-dip-${role}`}
        >
          ▼ DIP
        </Momentary>
        <Momentary
          active={controls?.pitch !== null && controls?.pitch !== undefined && controls.pitch > 1}
          disabled={disabled}
          title="Pitch push while held; slips back in phase on release"
          onPress={() => sessionActions.pitchDip(playId, PITCH_PUSH_RATE)}
          onRelease={() => sessionActions.pitchDip(playId, null)}
        >
          ▲ PUSH
        </Momentary>
        <Momentary active={controls?.brake} disabled={disabled} title="Brake while held; back in phase on release" onPress={() => sessionActions.brake(playId, true)} onRelease={() => sessionActions.brake(playId, false)}>
          BRAKE
        </Momentary>
        <Momentary
          active={controls?.echoOut}
          disabled={disabled}
          title="Echo out while held: the record is cut and its echoes ring on"
          onPress={() => engageEchoOut(playId)}
          onRelease={() => sessionActions.setEchoOut(playId, false)}
        >
          ECHO OUT
        </Momentary>
      </div>
      <div className="pf-pads">
        <span className="pf-pads-sep" aria-hidden="true">
          ROLL
        </span>
        {ROLL_BEATS.map((beats, index) => (
          <Momentary
            key={beats}
            className="pf-pad-roll"
            active={controls?.loopRoll === beats}
            disabled={disabled}
            title={`Loop roll ${ROLL_LABELS[index]} beat${beats > 1 ? 's' : ''} while held`}
            onPress={() => sessionActions.loopRoll(playId, beats)}
            onRelease={() => sessionActions.loopRoll(playId, null)}
          >
            {ROLL_LABELS[index]}
          </Momentary>
        ))}
      </div>

      <button type="button" className="pf-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> Structure insights &amp; full metadata
        {warnings.length > 0 && <span className="pill pill-warn">{warnings.length}</span>}
      </button>
      {open && (
        <div className="pf-deck-more selectable">
          <dl className="pf-facts pf-facts-wide">
            <div>
              <dt>Mix-in runway</dt>
              <dd className="num">{play.prime.mixInBeats} beats</dd>
            </div>
            <div>
              <dt>Prime Drop (solo)</dt>
              <dd className="num">{play.prime.primeBeats} beats</dd>
            </div>
            <div>
              <dt>Mix-out runway</dt>
              <dd className="num">{play.prime.mixOutBeats} beats</dd>
            </div>
            <div>
              <dt>Plays record beats</dt>
              <dd className="num">
                {play.startRecordBeat} – {play.endRecordBeat}
              </dd>
            </div>
            <div>
              <dt>Meter · trim</dt>
              <dd className="num">
                {meter ? `${meter.beatsPerBar}/${meter.beatUnit}` : '–'} · {analysis ? `${formatDb(analysis.loudness.gainDb)} dB` : '–'}
              </dd>
            </div>
            <div>
              <dt>Loudness</dt>
              <dd className="num">{analysis ? `${analysis.loudness.lufs !== undefined ? `${analysis.loudness.lufs.toFixed(1)} LUFS · ` : ''}RMS ${analysis.loudness.rmsDb.toFixed(1)} dB · peak ${analysis.loudness.peakDb.toFixed(1)} dB` : '–'}</dd>
            </div>
            <div>
              <dt>Crossovers</dt>
              <dd className="num">{analysis ? `low/mid ${formatHz(analysis.bands.lowMidHz)} · mid/high ${formatHz(analysis.bands.midHighHz)}` : '–'}</dd>
            </div>
            <div>
              <dt>Band energy</dt>
              <dd className="num">{analysis ? BANDS.map((band) => `${BAND_NAME[band][0]} ${Math.round(analysis.bands.energyShare[band] * 100)}%`).join(' · ') : '–'}</dd>
            </div>
            <div>
              <dt>Audio</dt>
              <dd className="num">
                {record?.audio ? `${record.audio.format.toUpperCase()} · ${record.audio.sampleRate ? `${(record.audio.sampleRate / 1000).toFixed(1)} kHz · ` : ''}${analysis ? formatClock(analysis.durationSec) : ''}` : '–'}
              </dd>
            </div>
            <div>
              <dt>Grid</dt>
              <dd className="num">{grid ? `${analysis?.beatCount ?? '?'} beats · first beat at ${grid.firstBeatSec.toFixed(3)} s` : '–'}</dd>
            </div>
            <div>
              <dt>Selected</dt>
              <dd>{play.selection.mode}</dd>
            </div>
            {record?.prep.notes && (
              <div>
                <dt>Notes</dt>
                <dd>{record.prep.notes}</dd>
              </div>
            )}
            {record &&
              recordFacts(record, (id) => playlists.find((p) => p.id === id)?.name).map((fact, index) => (
                <div key={`${fact.term}-${index}`} data-fact={fact.term}>
                  <dt>{fact.term}</dt>
                  <dd className="pf-fact-value">
                    {fact.value}
                    {fact.url !== undefined && <ExternalLink url={fact.url} />}
                  </dd>
                </div>
              ))}
          </dl>
          {record && record.prep.markers.length > 0 && (
            <table className="pf-markers" data-testid="perform-deck-markers">
              <caption>Labels set in Prepare</caption>
              <thead>
                <tr>
                  <th scope="col">Beat</th>
                  <th scope="col">Bar</th>
                  <th scope="col">Role</th>
                  <th scope="col">Label</th>
                </tr>
              </thead>
              <tbody>
                {markerFacts(record, structure?.sections ?? []).map((marker) => (
                  <tr key={marker.id}>
                    <td className="num">{marker.beat}</td>
                    <td className="num">{marker.bar ?? '–'}</td>
                    <td>{marker.role}</td>
                    <td>{marker.label ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ul className="pf-insights">
            {warnings.map((issue) => (
              <li key={issue.code + (issue.markerId ?? '')} className="pf-insight-warn">
                {issue.message}
              </li>
            ))}
            {(structure?.insights ?? []).map((line, index) => (
              <li key={index}>{line}</li>
            ))}
            {!structure && <li>The record is no longer in the library.</li>}
          </ul>
        </div>
      )}
    </article>
  )
}

/**
 * A source or shop address is opened in the system browser by the main process (http(s) only);
 * an anchor would navigate the app's own window away from the running session.
 */
function ExternalLink({ url }: { url: string }) {
  return (
    <button type="button" className="pf-fact-link" title={url} onClick={() => void attempt('Could not open the browser', () => window.selector.app.openExternal(url))}>
      open ↗
    </button>
  )
}

/** The record under the needle, ±4 beats, drawn every frame. */
function drawStrip(canvas: HTMLCanvasElement | null, context: PlayContext | null, recordBeat: number): void {
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  const dpr = window.devicePixelRatio || 1
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 2 || height < 2) return
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
  }
  const colors = (palette ??= readPalette())
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = colors.surface1
  ctx.fillRect(0, 0, width, height)
  const grid = context?.record?.prep.grid
  const waveform = context?.waveform
  const ppb = width / STRIP_BEATS
  const centre = width / 2
  if (context && waveform && isUsableGrid(grid)) {
    // Record beats directly: the strip follows the read head, including while it is scratched away from the clock.
    const mapping = columnMapping({ anchorMasterBeat: 0, prime: { ...context.play.prime, preprimeBreakBeat: 0 } }, grid, waveform.pointsPerSecond)
    const colsPerPx = mapping.colsPerBeat / ppb
    const mid = height / 2
    for (const band of BANDS) {
      ctx.fillStyle = colors.band[band]
      ctx.globalAlpha = 0.85
      const data = waveform[band]
      for (let x = 0; x < width; x += 2) {
        const col = Math.floor(mapping.colOfBeat(recordBeat + (x - centre) / ppb))
        const amp = (peakOf(data, col, col + Math.max(1, Math.ceil(colsPerPx * 2))) / 255) ** 0.8 * (mid - 2)
        if (amp > 0.5) ctx.fillRect(x, mid - amp, 1.4, amp * 2)
      }
    }
    ctx.globalAlpha = 0.35
    ctx.fillStyle = colors.text1
    const first = Math.ceil(recordBeat - STRIP_BEATS / 2)
    for (let beat = first; beat <= recordBeat + STRIP_BEATS / 2; beat++) ctx.fillRect(Math.round(centre + (beat - recordBeat) * ppb), height - 4, 1, 4)
  }
  ctx.globalAlpha = 1
  ctx.fillStyle = colors.playhead
  ctx.fillRect(Math.round(centre) - 1, 0, 2, height)
}

function ScratchStrip({ playId, canvasRef, disabled }: { playId: PlayId; canvasRef: React.RefObject<HTMLCanvasElement | null>; disabled: boolean }) {
  const drag = useRef<{ x: number } | null>(null)
  const end = (): void => {
    if (!drag.current) return
    drag.current = null
    sessionActions.scratchEnd(playId)
  }
  // The deck may end, or the screen change, with the record still held: let it slip back.
  useEffect(
    () => () => {
      if (drag.current) sessionActions.scratchEnd(playId)
    },
    [playId],
  )
  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (disabled || event.button !== 0) return
    event.preventDefault()
    if (!sessionActions.scratchStart(playId)) return
    drag.current = { x: event.clientX }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Without capture the scratch ends when the pointer leaves the strip.
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (!drag.current) return
    const dx = event.clientX - drag.current.x
    drag.current.x = event.clientX
    // The hand holds the record: dragging it to the right pulls earlier audio under the needle.
    if (dx !== 0) sessionActions.scratchMove(playId, (-dx / Math.max(1, event.currentTarget.clientWidth)) * STRIP_BEATS)
  }
  return (
    <canvas
      ref={canvasRef}
      className={`pf-scratch${disabled ? ' is-disabled' : ''}`}
      title="Scratch: drag the record under the needle. It slips back into phase when released."
      data-testid="perform-scratch"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onPointerLeave={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) end()
      }}
    />
  )
}
