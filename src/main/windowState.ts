/**
 * The window's size and position, remembered between launches.
 *
 * Kept in its own small file in userData rather than in settings.json: it is
 * written on every move and resize, belongs to this machine's monitors rather
 * than to the user's preferences, and losing it costs nothing.
 */
import { readFileSync, writeFileSync } from 'node:fs'

export interface WindowState {
  /** Top-left corner of the un-maximised window; absent = let the OS place it. */
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** How much of the window must lie on a monitor for its position to be kept: enough to see and grab its title bar. */
const MIN_VISIBLE = { width: 160, height: 80 }

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Reads a stored state; anything malformed is treated as no state at all. */
export function parseWindowState(raw: unknown): WindowState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { x, y, width, height, maximized } = raw as Record<string, unknown>
  if (!isCount(width) || !isCount(height) || width < 1 || height < 1) return null
  const state: WindowState = { width: Math.round(width), height: Math.round(height), maximized: maximized === true }
  if (isCount(x) && isCount(y)) {
    state.x = Math.round(x)
    state.y = Math.round(y)
  }
  return state
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  }
}

/**
 * Bounds to open the window with, given the monitors that are connected now.
 * A window last seen on a monitor that is gone (a laptop taken off its dock)
 * would otherwise open off-screen, which looks like an app that does not
 * start. Its position is kept only if enough of it lands on some monitor's
 * work area; otherwise it is left to the OS, and it is never larger than the
 * monitor it opens on nor smaller than the app's minimum.
 */
export function fitWindowState(
  state: WindowState | null,
  workAreas: readonly Rect[],
  limits: { minWidth: number; minHeight: number; defaultWidth: number; defaultHeight: number },
): { x?: number; y?: number; width: number; height: number; maximized: boolean } {
  const wanted = state ?? { width: limits.defaultWidth, height: limits.defaultHeight, maximized: false }
  const placed = wanted.x !== undefined && wanted.y !== undefined ? { x: wanted.x, y: wanted.y, width: wanted.width, height: wanted.height } : null
  const home = placed
    ? workAreas.find((area) => {
        const seen = overlap(placed, area)
        // The title bar is at the top: the window's top edge has to be on the monitor as well.
        return seen.width >= Math.min(MIN_VISIBLE.width, placed.width) && seen.height >= Math.min(MIN_VISIBLE.height, placed.height) && placed.y >= area.y - 8
      })
    : undefined
  const area = home ?? workAreas[0]
  const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(Math.max(min, max), value))
  const width = clamp(wanted.width, limits.minWidth, area ? area.width : wanted.width)
  const height = clamp(wanted.height, limits.minHeight, area ? area.height : wanted.height)
  if (!placed || !home) return { width, height, maximized: wanted.maximized }
  return { x: placed.x, y: placed.y, width, height, maximized: wanted.maximized }
}

export function readWindowState(filePath: string): WindowState | null {
  try {
    return parseWindowState(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return null
  }
}

/** Synchronous on purpose: the last write happens while the window is closing, and must be on disk before the process ends. */
export function writeWindowState(filePath: string, state: WindowState): void {
  try {
    writeFileSync(filePath, JSON.stringify(state))
  } catch {
    // Read-only profile or a full disk: the window opens at its default size next time.
  }
}
