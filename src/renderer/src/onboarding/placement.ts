/**
 * Where a coach mark's callout goes. Pure geometry, unit-tested: the one rule
 * that matters is that a callout never covers the control it points at, so a
 * side is only taken if the callout fits inside the window there and stays
 * clear of the (inflated) anchor. If no side qualifies the answer is null and
 * only the ring is drawn; the guide bar carries the words.
 */
import type { Side } from './model'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Something the callout should not cover; `weight` scales how much covering it costs (default 1). */
export type Obstacle = Box & { weight?: number }

export interface Placement {
  side: Side
  /** Top-left of the callout. */
  x: number
  y: number
  /** Where the arrow meets the callout's edge, along that edge (px from the callout's left or top). */
  arrow: number
}

/** Gap between the anchor and the callout; the arrow fills it. */
export const CALLOUT_GAP = 12
/** The callout keeps this far from the window's edges. */
export const VIEWPORT_MARGIN = 8
/** And this far from the anchor, whatever the side. */
export const ANCHOR_CLEARANCE = 10

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }
const PERPENDICULAR: Record<Side, [Side, Side]> = { top: ['right', 'left'], bottom: ['right', 'left'], left: ['bottom', 'top'], right: ['bottom', 'top'] }

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

export function inflate(box: Box, by: number): Box {
  return { x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 }
}

/** How far along its edge the callout may slide from centred, as alternatives that may clear more controls. */
type Slide = 'centre' | 'before' | 'after'
const SLIDES: readonly Slide[] = ['centre', 'before', 'after']
/** Where the arrow sits from the callout's end when it is slid to one side of the anchor. */
const SLID_ARROW = 28

function candidate(side: Side, anchor: Box, size: { w: number; h: number }, viewport: { w: number; h: number }, slide: Slide = 'centre'): Placement {
  const m = VIEWPORT_MARGIN
  const cx = anchor.x + anchor.w / 2
  const cy = anchor.y + anchor.h / 2
  if (side === 'top' || side === 'bottom') {
    // Centred on the anchor (or slid to its left or right), kept inside the window; the arrow keeps pointing at the anchor.
    const wanted = slide === 'centre' ? cx - size.w / 2 : slide === 'before' ? cx - size.w + SLID_ARROW : cx - SLID_ARROW
    const x = clamp(wanted, m, viewport.w - m - size.w)
    const y = side === 'bottom' ? anchor.y + anchor.h + CALLOUT_GAP : anchor.y - CALLOUT_GAP - size.h
    return { side, x, y, arrow: clamp(cx - x, 12, size.w - 12) }
  }
  const wanted = slide === 'centre' ? cy - size.h / 2 : slide === 'before' ? cy - size.h + SLID_ARROW : cy - SLID_ARROW
  const y = clamp(wanted, m, viewport.h - m - size.h)
  const x = side === 'right' ? anchor.x + anchor.w + CALLOUT_GAP : anchor.x - CALLOUT_GAP - size.w
  return { side, x, y, arrow: clamp(cy - y, 12, size.h - 12) }
}

/** Area two boxes share. */
export function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function fits(placement: Placement, size: { w: number; h: number }, anchor: Box, viewport: { w: number; h: number }): boolean {
  const m = VIEWPORT_MARGIN
  const box = { x: placement.x, y: placement.y, w: size.w, h: size.h }
  const inside = box.x >= m - 0.5 && box.y >= m - 0.5 && box.x + box.w <= viewport.w - m + 0.5 && box.y + box.h <= viewport.h - m + 0.5
  return inside && !intersects(box, inflate(anchor, ANCHOR_CLEARANCE))
}

/**
 * The preferred side, then the opposite one, then the two perpendicular ones, each centred on the anchor or
 * slid along it; null if none fits. `keepClear` are the controls on screen (buttons, knobs, fields, the
 * waveform's marker lane): the placement that covers the least of them wins, and among equals the earlier
 * one, so a tip sits on the preferred side unless that would put it on something the human may click.
 */
export function placeCallout(
  anchor: Box,
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  preferred: Side,
  keepClear: readonly Obstacle[] = [],
): Placement | null {
  const order: Side[] = [preferred, OPPOSITE[preferred], ...PERPENDICULAR[preferred]]
  let best: Placement | null = null
  let bestCost = Infinity
  for (const side of order) {
    for (const slide of SLIDES) {
      const placement = candidate(side, anchor, size, viewport, slide)
      if (!fits(placement, size, anchor, viewport)) continue
      const box = { x: placement.x, y: placement.y, w: size.w, h: size.h }
      const cost = keepClear.reduce((sum, other) => sum + overlapArea(box, other) * (other.weight ?? 1), 0)
      if (cost === 0) return placement
      if (cost < bestCost) {
        best = placement
        bestCost = cost
      }
    }
  }
  return best
}
