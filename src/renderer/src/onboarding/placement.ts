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

function candidate(side: Side, anchor: Box, size: { w: number; h: number }, viewport: { w: number; h: number }): Placement {
  const m = VIEWPORT_MARGIN
  const cx = anchor.x + anchor.w / 2
  const cy = anchor.y + anchor.h / 2
  if (side === 'top' || side === 'bottom') {
    // Centred on the anchor, slid sideways to stay inside the window; the arrow keeps pointing at the anchor.
    const x = clamp(cx - size.w / 2, m, viewport.w - m - size.w)
    const y = side === 'bottom' ? anchor.y + anchor.h + CALLOUT_GAP : anchor.y - CALLOUT_GAP - size.h
    return { side, x, y, arrow: clamp(cx - x, 12, size.w - 12) }
  }
  const y = clamp(cy - size.h / 2, m, viewport.h - m - size.h)
  const x = side === 'right' ? anchor.x + anchor.w + CALLOUT_GAP : anchor.x - CALLOUT_GAP - size.w
  return { side, x, y, arrow: clamp(cy - y, 12, size.h - 12) }
}

function fits(placement: Placement, size: { w: number; h: number }, anchor: Box, viewport: { w: number; h: number }): boolean {
  const m = VIEWPORT_MARGIN
  const box = { x: placement.x, y: placement.y, w: size.w, h: size.h }
  const inside = box.x >= m - 0.5 && box.y >= m - 0.5 && box.x + box.w <= viewport.w - m + 0.5 && box.y + box.h <= viewport.h - m + 0.5
  return inside && !intersects(box, inflate(anchor, ANCHOR_CLEARANCE))
}

/**
 * The preferred side, then the opposite one, then the two perpendicular ones; null if none fits.
 * `keepClear` are other controls the human is likely to reach for next (the other tutorial targets on
 * screen): a side that covers none of them wins over one that covers some, so a tip never sits on the
 * button the next step asks for when there is room elsewhere.
 */
export function placeCallout(
  anchor: Box,
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  preferred: Side,
  keepClear: readonly Box[] = [],
): Placement | null {
  const order: Side[] = [preferred, OPPOSITE[preferred], ...PERPENDICULAR[preferred]]
  let fallback: Placement | null = null
  for (const side of order) {
    const placement = candidate(side, anchor, size, viewport)
    if (!fits(placement, size, anchor, viewport)) continue
    const box = { x: placement.x, y: placement.y, w: size.w, h: size.h }
    if (!keepClear.some((other) => intersects(box, other))) return placement
    fallback ??= placement
  }
  return fallback
}
