import { describe, expect, it } from 'vitest'
import {
  EDGE_MARGIN_PX,
  MIN_SEC_PER_PX,
  centerOn,
  clampView,
  fitView,
  follow,
  gridLod,
  panBy,
  reveal,
  secOfX,
  showRange,
  visibleBeats,
  xOfSec,
  zoomAt,
} from './view'

const W = 1000
const D = 420

describe('view transforms', () => {
  it('maps seconds to pixels and back', () => {
    const view = { startSec: 10, secPerPx: 0.02 }
    expect(xOfSec(view, 12)).toBeCloseTo(100, 9)
    expect(secOfX(view, 100)).toBeCloseTo(12, 9)
  })
  it('fits the whole record with a margin', () => {
    const view = fitView(W, D)
    expect(xOfSec(view, 0)).toBeCloseTo(EDGE_MARGIN_PX, 6)
    expect(xOfSec(view, D)).toBeCloseTo(W - EDGE_MARGIN_PX, 6)
  })
  it('zooms around the pointer', () => {
    const view = fitView(W, D)
    const anchor = secOfX(view, 700)
    const zoomed = zoomAt(view, 700, 8, W, D)
    expect(zoomed.secPerPx).toBeCloseTo(view.secPerPx / 8, 9)
    expect(secOfX(zoomed, 700)).toBeCloseTo(anchor, 6)
  })
  it('cannot zoom out past the whole record or in past the sample level', () => {
    const fit = fitView(W, D)
    expect(zoomAt(fit, 500, 0.01, W, D).secPerPx).toBeCloseTo(fit.secPerPx, 9)
    let view = fit
    for (let i = 0; i < 40; i++) view = zoomAt(view, 500, 2, W, D)
    expect(view.secPerPx).toBe(MIN_SEC_PER_PX)
  })
  it('keeps the view on the record when panning', () => {
    const view = clampView({ startSec: 100, secPerPx: 0.01 }, W, D)
    expect(panBy(view, 200, W, D).startSec).toBeCloseTo(102, 9)
    expect(panBy(view, -1e9, W, D).startSec).toBeCloseTo(-EDGE_MARGIN_PX * 0.01, 9)
    const end = panBy(view, 1e9, W, D)
    expect(xOfSec(end, D)).toBeCloseTo(W - EDGE_MARGIN_PX, 6)
    expect(clampView({ startSec: Number.NaN, secPerPx: 0.01 }, W, D).startSec).toBe(0)
  })
  it('centres, reveals and shows ranges', () => {
    const view = { startSec: 100, secPerPx: 0.01 }
    expect(xOfSec(centerOn(view, 200, W, D), 200)).toBeCloseTo(500, 6)
    expect(reveal(view, 105, W, D)).toBe(view)
    expect(xOfSec(reveal(view, 300, W, D), 300)).toBeCloseTo(250, 6)
    const range = showRange(390, 420, W, D)
    expect(xOfSec(range, 390)).toBeGreaterThanOrEqual(0)
    expect(xOfSec(range, 420)).toBeLessThanOrEqual(W)
    expect(xOfSec(range, 420) - xOfSec(range, 390)).toBeGreaterThan(W * 0.8)
  })
  it('turns the page when the playhead runs off the right edge', () => {
    const view = { startSec: 100, secPerPx: 0.01 }
    expect(follow(view, 104, W, D)).toBe(view)
    const turned = follow(view, 109.5, W, D)
    expect(xOfSec(turned, 109.5)).toBeCloseTo(80, 6)
    expect(xOfSec(follow(view, 50, W, D), 50)).toBeCloseTo(80, 6)
  })
})

describe('grid level of detail', () => {
  it('draws every beat only when beats are far enough apart', () => {
    expect(gridLod(30, 4)).toEqual({ beats: true, barEvery: 1, labelEvery: 1 })
    expect(gridLod(8, 4)).toEqual({ beats: true, barEvery: 1, labelEvery: 2 })
    expect(gridLod(4, 4).beats).toBe(false)
  })
  it('thins bar lines and numbers by powers of two', () => {
    // 420 s at 126 BPM in 1000 px: 1.13 px per beat, 4.5 px per bar.
    const lod = gridLod(1000 / 882, 4)
    expect(lod.beats).toBe(false)
    expect(lod.barEvery).toBe(2)
    expect(lod.labelEvery).toBe(16)
    expect(gridLod(0.01, 4).barEvery).toBeGreaterThan(64)
  })
  it('lists only beats that exist and are in view', () => {
    const grid = { bpm: 120, firstBeatSec: 0.1 }
    expect(visibleBeats({ startSec: 10, secPerPx: 0.01 }, W, grid, 0)).toEqual({ first: 20, last: 39 })
    expect(visibleBeats({ startSec: -1, secPerPx: 0.01 }, W, grid, 0).first).toBe(0)
    expect(visibleBeats({ startSec: 10, secPerPx: 0.01 }, W, grid, 30).last).toBe(30)
  })
})
