import { describe, expect, it } from 'vitest'
import { ANCHOR_CLEARANCE, VIEWPORT_MARGIN, inflate, intersects, placeCallout, type Box } from './placement'

const viewport = { w: 1100, h: 700 }
const size = { w: 280, h: 60 }

function boxOf(placement: { x: number; y: number }): Box {
  return { x: placement.x, y: placement.y, w: size.w, h: size.h }
}

function assertSafe(anchor: Box, placement: { x: number; y: number } | null): void {
  expect(placement).not.toBeNull()
  const box = boxOf(placement as { x: number; y: number })
  expect(intersects(box, inflate(anchor, ANCHOR_CLEARANCE))).toBe(false)
  expect(box.x).toBeGreaterThanOrEqual(VIEWPORT_MARGIN)
  expect(box.y).toBeGreaterThanOrEqual(VIEWPORT_MARGIN)
  expect(box.x + box.w).toBeLessThanOrEqual(viewport.w - VIEWPORT_MARGIN)
  expect(box.y + box.h).toBeLessThanOrEqual(viewport.h - VIEWPORT_MARGIN)
}

describe('placeCallout', () => {
  it('uses the preferred side when it fits, centred on the anchor', () => {
    const anchor = { x: 500, y: 300, w: 100, h: 30 }
    const placement = placeCallout(anchor, size, viewport, 'bottom')
    expect(placement?.side).toBe('bottom')
    expect(placement?.x).toBe(550 - size.w / 2)
    assertSafe(anchor, placement)
  })

  it('flips to the opposite side at each edge of the window', () => {
    expect(placeCallout({ x: 500, y: 660, w: 100, h: 30 }, size, viewport, 'bottom')?.side).toBe('top')
    expect(placeCallout({ x: 500, y: 10, w: 100, h: 30 }, size, viewport, 'top')?.side).toBe('bottom')
    expect(placeCallout({ x: 1000, y: 300, w: 60, h: 30 }, size, viewport, 'right')?.side).toBe('left')
    expect(placeCallout({ x: 20, y: 300, w: 60, h: 30 }, size, viewport, 'left')?.side).toBe('right')
  })

  it('slides along the edge to stay inside the window, with the arrow still on the anchor', () => {
    const anchor = { x: 1040, y: 100, w: 50, h: 30 }
    const placement = placeCallout(anchor, size, viewport, 'bottom')
    assertSafe(anchor, placement)
    // The arrow is measured from the callout's left edge and points at the anchor's middle (within its inset).
    expect((placement?.x ?? 0) + (placement?.arrow ?? 0)).toBeGreaterThan(anchor.x)
  })

  it('tries the perpendicular sides when neither the preferred nor the opposite fits', () => {
    // A tall anchor in the middle: nothing above or below, room to the left and right.
    const anchor = { x: 500, y: 20, w: 80, h: 660 }
    const placement = placeCallout(anchor, size, viewport, 'top')
    expect(['left', 'right']).toContain(placement?.side)
    assertSafe(anchor, placement)
  })

  it('never covers the anchor, wherever the anchor is', () => {
    for (let x = 0; x < 1100; x += 97) {
      for (let y = 0; y < 700; y += 61) {
        const anchor = { x, y, w: 90, h: 28 }
        for (const side of ['top', 'bottom', 'left', 'right'] as const) {
          const placement = placeCallout(anchor, size, viewport, side)
          if (placement) expect(intersects(boxOf(placement), inflate(anchor, ANCHOR_CLEARANCE))).toBe(false)
        }
      }
    }
  })

  it('gives up (ring only) when the anchor nearly fills the window', () => {
    expect(placeCallout({ x: 20, y: 20, w: 1060, h: 660 }, size, viewport, 'bottom')).toBeNull()
  })
})

describe('placeCallout keeps clear of the other targets', () => {
  it('takes a side that covers none of them when there is one', () => {
    const anchor: Box = { x: 500, y: 300, w: 80, h: 30 }
    const size = { w: 200, h: 60 }
    const viewport = { w: 1100, h: 700 }
    const below = placeCallout(anchor, size, viewport, 'bottom')
    expect(below?.side).toBe('bottom')
    // A button right under the anchor: the tip goes above instead.
    const next: Box = { x: 480, y: 345, w: 120, h: 40 }
    expect(placeCallout(anchor, size, viewport, 'bottom', [next])?.side).toBe('top')
    // Covered on every side: the preferred one still, rather than no words at all.
    const everywhere: Box = { x: 0, y: 0, w: 1100, h: 700 }
    expect(placeCallout(anchor, size, viewport, 'bottom', [everywhere])?.side).toBe('bottom')
  })
})

describe('placeCallout keeps controls clear', () => {
  it('puts the tip where it covers no control when there is such a place (deck strip kills under the preferred side)', () => {
    // A deck's kill row is the anchor; directly above it are that deck's knobs, below it its pads, and the other deck's kills to the right.
    const anchor = { x: 120, y: 420, w: 220, h: 26 }
    const controls: Box[] = [
      { x: 120, y: 340, w: 220, h: 70 }, // knobs above
      { x: 120, y: 470, w: 220, h: 30 }, // pads below
      { x: 700, y: 420, w: 220, h: 26 }, // the other deck's kills
    ]
    const placement = placeCallout(anchor, size, viewport, 'top', controls)
    assertSafe(anchor, placement)
    const box = boxOf(placement as { x: number; y: number })
    for (const control of controls) expect(intersects(box, control)).toBe(false)
  })

  it('in Prepare at 1078×618, keeps the prime-step tip off the waveform marker lane', () => {
    const small = { w: 1078, h: 618 }
    // The step strip's action button is the anchor; the marker lane with its DROP? flags runs right below it.
    const anchor = { x: 760, y: 128, w: 190, h: 28 }
    const markerLane = { x: 0, y: 170, w: 1078, h: 26 }
    const overview = { x: 0, y: 200, w: 1078, h: 46 }
    const placement = placeCallout(anchor, size, small, 'bottom', [markerLane, overview])
    expect(placement).not.toBeNull()
    const box = boxOf(placement as { x: number; y: number })
    expect(intersects(box, markerLane)).toBe(false)
    expect(intersects(box, overview)).toBe(false)
  })

  it('when every place covers something, takes the one that covers least', () => {
    const anchor = { x: 500, y: 300, w: 100, h: 30 }
    const big: Box = { x: 0, y: 330, w: 1100, h: 370 }
    const small: Box = { x: 520, y: 200, w: 40, h: 40 }
    const placement = placeCallout(anchor, size, viewport, 'bottom', [big, small])
    expect(placement?.side).not.toBe('bottom')
  })
})
