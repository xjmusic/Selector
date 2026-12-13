/**
 * Geometry of the detail canvas: which strip a pointer is in and which label
 * flag it is over. Shared by the drawing code and the pointer handlers so what
 * is drawn and what can be grabbed never drift apart.
 */
import type { MarkerId } from '@shared/types'

/** Bar numbers; dragging here moves the grid. */
export const RULER_H = 22
export const FLAG_H = 17
export const FLAG_GAP = 2
export const FLAG_LANES = 2
/** The strip holding the label flags, below the ruler. */
export const FLAGS_H = FLAG_LANES * (FLAG_H + FLAG_GAP) + FLAG_GAP
export const WAVE_TOP = RULER_H + FLAGS_H
export const FLAG_PAD_X = 6
/** How close to a label's line counts as grabbing it. */
export const LINE_GRAB_PX = 4

export type Zone = 'ruler' | 'flags' | 'wave'

export function zoneOf(y: number): Zone {
  if (y < RULER_H) return 'ruler'
  if (y < WAVE_TOP) return 'flags'
  return 'wave'
}

export interface FlagInput {
  id: MarkerId
  /** Pixel x of the label's beat line. */
  x: number
  /** Width of the flag's text, pixels. */
  textWidth: number
}

export interface FlagBox {
  id: MarkerId
  /** The beat line. */
  x: number
  left: number
  right: number
  top: number
  bottom: number
  lane: number
}

/**
 * Places flags to the right of their lines, moving a flag down a lane when it
 * would cover the previous one. With more labels than room, later flags overlap
 * in the last lane; the lines themselves always stay grabbable.
 */
export function layoutFlags(flags: readonly FlagInput[]): FlagBox[] {
  const laneEnds: number[] = new Array<number>(FLAG_LANES).fill(-Infinity)
  const ordered = [...flags].sort((a, b) => a.x - b.x)
  return ordered.map((flag) => {
    let lane = laneEnds.findIndex((end) => flag.x >= end + 2)
    if (lane < 0) lane = FLAG_LANES - 1
    const right = flag.x + flag.textWidth + 2 * FLAG_PAD_X
    laneEnds[lane] = right
    const top = RULER_H + FLAG_GAP + lane * (FLAG_H + FLAG_GAP)
    return { id: flag.id, x: flag.x, left: flag.x, right, top, bottom: top + FLAG_H, lane }
  })
}

/** The label under the pointer: its flag, or its line anywhere in the flag strip. Later (upper) flags win ties. */
export function hitFlag(boxes: readonly FlagBox[], x: number, y: number): FlagBox | undefined {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const box = boxes[i]
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return box
  }
  if (zoneOf(y) !== 'flags') return undefined
  let best: FlagBox | undefined
  let bestDistance = LINE_GRAB_PX + 1e-9
  for (const box of boxes) {
    const distance = Math.abs(box.x - x)
    if (distance <= bestDistance) {
      best = box
      bestDistance = distance
    }
  }
  return best
}
