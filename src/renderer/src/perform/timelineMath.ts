/**
 * Geometry of the Perform timeline (README 10): time flows right to left past
 * a fixed playhead, so every position on screen is a function of the master
 * beat under the playhead and the zoom. Pure, so it is unit-tested and shared
 * by drawing, hit-testing and the smoke check.
 */
import type { PlayId } from '@shared/types'

export const MIN_BEATS_VISIBLE = 16
export const MAX_BEATS_VISIBLE = 256
export const DEFAULT_BEATS_VISIBLE = 96
/** Share of the width left of the playhead: the past needs less room than the future. */
export const PLAYHEAD_FRACTION = 0.38

export interface TimelineView {
  /** CSS pixels. */
  width: number
  beatsVisible: number
  /** Master beat under the playhead. */
  nowBeat: number
}

export const pxPerBeat = (view: TimelineView): number => view.width / view.beatsVisible
export const playheadX = (view: TimelineView): number => view.width * PLAYHEAD_FRACTION

export function xOfBeat(view: TimelineView, masterBeat: number): number {
  return playheadX(view) + (masterBeat - view.nowBeat) * pxPerBeat(view)
}

export function beatOfX(view: TimelineView, x: number): number {
  return view.nowBeat + (x - playheadX(view)) / pxPerBeat(view)
}

export function visibleBeatRange(view: TimelineView): { from: number; to: number } {
  return { from: beatOfX(view, 0), to: beatOfX(view, view.width) }
}

export function clampBeatsVisible(beats: number): number {
  if (!Number.isFinite(beats)) return DEFAULT_BEATS_VISIBLE
  return Math.min(MAX_BEATS_VISIBLE, Math.max(MIN_BEATS_VISIBLE, beats))
}

/** Wheel zoom: exponential, so one notch is the same relative step at every zoom. Wheel down (positive) zooms out. */
export function zoomByWheel(beatsVisible: number, deltaY: number): number {
  return clampBeatsVisible(beatsVisible * Math.exp(Math.max(-400, Math.min(400, deltaY)) * 0.0015))
}

/** Keyboard / button zoom in fixed steps of a factor of √2. */
export function zoomStep(beatsVisible: number, direction: 1 | -1): number {
  return clampBeatsVisible(beatsVisible * (direction > 0 ? Math.SQRT1_2 : Math.SQRT2))
}

/** Beat snapping of dragged handles: whole beats, or eighths of a beat with the fine modifier. */
export const SNAP_BEATS = 1
export const FINE_SNAP_BEATS = 0.125

export function snapBeat(beat: number, fine: boolean): number {
  const step = fine ? FINE_SNAP_BEATS : SNAP_BEATS
  return Math.round(beat / step) * step
}

export interface RulerLod {
  /** Bars between labelled ruler lines (a power of two). */
  labelEveryBars: number
  /** Bars between unlabelled bar ticks; 0 when even bars are too dense. */
  tickEveryBars: number
  showBeats: boolean
}

/** Ruler density for a zoom: labels never closer than `minLabelPx`. */
export function rulerLod(pixelsPerBeat: number, beatsPerBar: number, minLabelPx = 56): RulerLod {
  const barPx = pixelsPerBeat * beatsPerBar
  let labelEveryBars = 1
  while (labelEveryBars * barPx < minLabelPx && labelEveryBars < 1024) labelEveryBars *= 2
  let tickEveryBars = 1
  while (tickEveryBars * barPx < 6 && tickEveryBars < labelEveryBars) tickEveryBars *= 2
  return { labelEveryBars, tickEveryBars, showBeats: pixelsPerBeat >= 7 }
}

export interface BarBeat {
  /** 1-based. */
  bar: number
  /** 1-based beat within the bar. */
  beat: number
}

/** Master bar/beat of a master beat; master bars count from master beat 0. */
export function masterBarBeat(masterBeat: number, beatsPerBar: number): BarBeat {
  const whole = Math.floor(masterBeat + 1e-9)
  const bar = Math.floor(whole / beatsPerBar)
  return { bar: bar + 1, beat: whole - bar * beatsPerBar + 1 }
}

export function formatBarBeat(masterBeat: number, beatsPerBar: number): string {
  const { bar, beat } = masterBarBeat(masterBeat, beatsPerBar)
  return `${bar}.${beat}`
}

/** "m:ss" (or "h:mm:ss") of a master beat at the session tempo; negative beats (the lead-in) show as 0:00. */
export function formatElapsed(masterBeat: number, bpm: number): string {
  const sec = bpm > 0 ? Math.max(0, Math.floor((masterBeat * 60) / bpm)) : 0
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const ss = s.toString().padStart(2, '0')
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Band3<T> {
  low: T
  mid: T
  high: T
}

/** Vertical arrangement of the timeline: ruler, deck lane A, the three automation lanes, the similarity strip, deck lane B. */
export interface TimelineLayout {
  ruler: { y: number; h: number }
  lanes: [{ y: number; h: number }, { y: number; h: number }]
  auto: Band3<{ y: number; h: number }>
  similarity: { y: number; h: number }
  /** Top and bottom of the automation block (lanes + strip). */
  autoBlock: { y: number; h: number }
}

export const RULER_H = 30
const SIMILARITY_H = 15
const GAP = 4

/**
 * Splits the canvas height. The automation lanes get roughly a third of what
 * is left under the ruler, within limits that keep ramps readable when the
 * window is small and stop them dwarfing the waveforms when it is large.
 */
export function layoutTimeline(height: number): TimelineLayout {
  const body = Math.max(0, height - RULER_H)
  const autoH = Math.round(Math.min(44, Math.max(18, body * 0.105)))
  const blockH = autoH * 3 + 2 + SIMILARITY_H + 2
  const laneH = Math.max(24, Math.floor((body - blockH - GAP * 4) / 2))
  const laneA = RULER_H + GAP
  const blockY = laneA + laneH + GAP
  const high = blockY
  const mid = high + autoH + 1
  const low = mid + autoH + 1
  const similarity = low + autoH + 2
  const laneB = blockY + blockH + GAP
  return {
    ruler: { y: 0, h: RULER_H },
    lanes: [
      { y: laneA, h: laneH },
      { y: laneB, h: laneH },
    ],
    auto: { high: { y: high, h: autoH }, mid: { y: mid, h: autoH }, low: { y: low, h: autoH } },
    similarity: { y: similarity, h: SIMILARITY_H },
    autoBlock: { y: blockY, h: blockH },
  }
}

export type LaneIndex = 0 | 1

/**
 * Deck lanes alternate like two turntables: a play only ever overlaps the one
 * before and the one after it, so two lanes are enough for any session. Lanes
 * already assigned are kept (a play must not jump lanes while it is on
 * screen) unless that would put two consecutive plays on the same lane.
 */
export function assignLanes(playIds: readonly PlayId[], previous: ReadonlyMap<PlayId, LaneIndex>): Map<PlayId, LaneIndex> {
  const lanes = new Map<PlayId, LaneIndex>()
  let last: LaneIndex | undefined
  for (const id of playIds) {
    const kept = previous.get(id)
    const lane: LaneIndex = kept !== undefined && kept !== last ? kept : last === undefined ? (kept ?? 0) : last === 0 ? 1 : 0
    lanes.set(id, lane)
    last = lane
  }
  return lanes
}

/** A session that has played for less than this is stopped without asking. */
export const STOP_CONFIRM_AFTER_SEC = 10

/**
 * Whether Stop should ask first: only once a session has really been playing,
 * when stopping by accident would cost a set and its log.
 */
export function stopNeedsConfirmation(masterBeat: number, bpm: number): boolean {
  if (!(bpm > 0) || !Number.isFinite(masterBeat)) return false
  return (masterBeat * 60) / bpm > STOP_CONFIRM_AFTER_SEC
}

/**
 * The record beat the deck's close-up strip shows. A deck whose play has not
 * begun is cued: the needle waits on the first beat that will be heard,
 * instead of running through the part of the record before it, which never
 * sounds (it showed as a flat band of whatever that part happened to hold).
 * While an effect is held the read head is wherever the hand put it.
 */
export function stripBeat(startRecordBeat: number, positionRecordBeat: number, effectHeld: boolean): number {
  return effectHeld ? positionRecordBeat : Math.max(startRecordBeat, positionRecordBeat)
}
