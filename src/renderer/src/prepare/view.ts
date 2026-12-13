/**
 * The detail view's window onto the record: a start time and a zoom. Pure
 * transforms only; the canvas components own the pixels.
 */
import { secToBeat } from '@core/grid'
import type { BeatGrid } from '@shared/types'

export interface View {
  /** Record time at the left edge, seconds. */
  startSec: number
  secPerPx: number
}

/** Deepest zoom: about six samples per pixel at 48 kHz, enough to put a beat on the very front of a kick. */
export const MIN_SEC_PER_PX = 1 / 8000
/** The view may run this many pixels past either end, so the first and last beats are not glued to the edge. */
export const EDGE_MARGIN_PX = 24

export const xOfSec = (view: View, sec: number): number => (sec - view.startSec) / view.secPerPx
export const secOfX = (view: View, x: number): number => view.startSec + x * view.secPerPx

/** Zoom at which the whole record fits the width. */
export function fitSecPerPx(width: number, durationSec: number): number {
  if (!(width > 0) || !(durationSec > 0)) return 0.05
  return Math.max(MIN_SEC_PER_PX, durationSec / Math.max(1, width - 2 * EDGE_MARGIN_PX))
}

export function clampView(view: View, width: number, durationSec: number): View {
  const maxSecPerPx = fitSecPerPx(width, durationSec)
  const secPerPx = Math.min(maxSecPerPx, Math.max(MIN_SEC_PER_PX, view.secPerPx))
  const margin = EDGE_MARGIN_PX * secPerPx
  const minStart = -margin
  const maxStart = Math.max(minStart, durationSec + margin - width * secPerPx)
  const startSec = Math.min(maxStart, Math.max(minStart, Number.isFinite(view.startSec) ? view.startSec : 0))
  return { startSec, secPerPx }
}

export function fitView(width: number, durationSec: number): View {
  const secPerPx = fitSecPerPx(width, durationSec)
  return { startSec: -EDGE_MARGIN_PX * secPerPx, secPerPx }
}

/** Zooms by `factor` (> 1 zooms in) keeping the time under pixel `x` where it is. */
export function zoomAt(view: View, x: number, factor: number, width: number, durationSec: number): View {
  const anchor = secOfX(view, x)
  const limit = fitSecPerPx(width, durationSec)
  const secPerPx = Math.min(limit, Math.max(MIN_SEC_PER_PX, view.secPerPx / factor))
  return clampView({ startSec: anchor - x * secPerPx, secPerPx }, width, durationSec)
}

export function panBy(view: View, deltaPx: number, width: number, durationSec: number): View {
  return clampView({ startSec: view.startSec + deltaPx * view.secPerPx, secPerPx: view.secPerPx }, width, durationSec)
}

export function centerOn(view: View, sec: number, width: number, durationSec: number): View {
  return clampView({ startSec: sec - (width / 2) * view.secPerPx, secPerPx: view.secPerPx }, width, durationSec)
}

/** Shows [fromSec, toSec] with a little air on both sides. */
export function showRange(fromSec: number, toSec: number, width: number, durationSec: number): View {
  const span = Math.max(1e-3, toSec - fromSec)
  const secPerPx = span / Math.max(1, width * 0.9)
  return clampView({ startSec: fromSec - width * 0.05 * secPerPx, secPerPx }, width, durationSec)
}

/** Scrolls only if `sec` is outside the comfortable part of the view; then it lands a quarter in from the left. */
export function reveal(view: View, sec: number, width: number, durationSec: number): View {
  const x = xOfSec(view, sec)
  if (x >= width * 0.04 && x <= width * 0.96) return view
  return clampView({ startSec: sec - width * 0.25 * view.secPerPx, secPerPx: view.secPerPx }, width, durationSec)
}

/**
 * While playing, the view turns the page when the playhead reaches the right
 * edge (or was left behind), rather than scrolling continuously: a still
 * waveform is far easier to judge a grid against than a moving one.
 */
export function follow(view: View, sec: number, width: number, durationSec: number): View {
  const x = xOfSec(view, sec)
  if (x >= 0 && x <= width * 0.92) return view
  return clampView({ startSec: sec - width * 0.08 * view.secPerPx, secPerPx: view.secPerPx }, width, durationSec)
}

export interface GridLod {
  /** Draw every beat line (otherwise only bar lines). */
  beats: boolean
  /** Draw a bar line every this many bars (a power of two). */
  barEvery: number
  /** Number the bars every this many bars. */
  labelEvery: number
}

const MIN_BEAT_PX = 7
const MIN_BAR_LINE_PX = 9
const MIN_LABEL_PX = 46

/** How much of the grid to draw at a zoom level, so lines never merge into a grey wash. */
export function gridLod(pxPerBeat: number, beatsPerBar: number): GridLod {
  const barPx = pxPerBeat * Math.max(1, beatsPerBar)
  const stepFor = (minPx: number): number => {
    let step = 1
    while (barPx * step < minPx && step < 1 << 16) step *= 2
    return step
  }
  const barEvery = stepFor(MIN_BAR_LINE_PX)
  return { beats: pxPerBeat >= MIN_BEAT_PX, barEvery, labelEvery: Math.max(barEvery, stepFor(MIN_LABEL_PX)) }
}

/** Inclusive range of grid beats whose lines can be inside the view, limited to beats that exist. */
export function visibleBeats(view: View, width: number, grid: BeatGrid, beatCount: number): { first: number; last: number } {
  const first = Math.max(0, Math.ceil(secToBeat(grid, secOfX(view, 0))))
  const lastInView = Math.floor(secToBeat(grid, secOfX(view, width)))
  const last = beatCount > 0 ? Math.min(beatCount, lastInView) : lastInView
  return { first, last }
}
