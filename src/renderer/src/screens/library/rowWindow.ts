/**
 * Which rows of a fixed-row-height list to render for a scroll position: the
 * ones in view plus a margin, so a fast wheel or a Page Down lands on rows
 * that are already there. Pure, so the arithmetic is tested without a DOM.
 */
export interface RowWindow {
  /** Index of the first row to render. */
  start: number
  /** One past the last row to render. */
  end: number
}

export const OVERSCAN_ROWS = 12

export function windowOf(count: number, rowHeight: number, scrollTop: number, viewportHeight: number, overscan = OVERSCAN_ROWS): RowWindow {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 }
  // Before the first measurement the viewport is 0 high: render a screenful rather than nothing.
  const visible = Math.ceil((viewportHeight > 0 ? viewportHeight : 900) / rowHeight)
  const first = Math.min(Math.max(0, Math.floor(Math.max(0, scrollTop) / rowHeight)), Math.max(0, count - 1))
  const start = Math.max(0, first - overscan)
  const end = Math.min(count, first + visible + overscan)
  return { start, end }
}
