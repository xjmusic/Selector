/**
 * Which arrangement of the live Perform surface fits the width it has.
 *
 * The decision used to be three window-width media queries that knew nothing
 * of what a deck strip needs, and between them left a band of window sizes
 * (about 1500 to 1700 px) where the three-column layout squeezed the strips
 * narrower than at the minimum window and cut the LEVEL fader off. Here the
 * arrangement follows from the strip: a layout is only chosen if every strip
 * it shows is wide enough for its row of knobs.
 *
 * The numbers mirror perform.css (.pf-bottom, .pf-wide .pf-bottom, .pf-deck,
 * .pf-knobs); the Perform smoke check measures the real strips at several
 * widths so the two cannot drift apart unnoticed.
 */

/** Padding of .pf-bottom on each side, and the gap between its columns and between strips. */
const PAD = 8
const GAP = 8
/** Two columns: `minmax(0, 1fr) minmax(336px, 0.56fr)`. */
const NARROW = { decksFr: 1, sideFr: 0.56, sideMin: 336 }
/** Three columns: `minmax(0, 1.35fr) minmax(400px, 1fr) minmax(300px, 0.75fr)`. */
const WIDE = { decksFr: 1.35, decisionFr: 1, decisionMin: 400, logFr: 0.75, logMin: 300 }

/**
 * Width a strip needs at full size: its knob row (five 44 px dials with their
 * meters and the fader, 307 px measured), the strip's padding and border
 * (26 px), and room for the strip's own vertical scrollbar (10 px), which
 * appears when the window is short and must not push the fader out.
 */
export const STRIP_MIN_WIDTH = 344

export interface PerformLayout {
  /** Decks, decision and log side by side; otherwise decision and log share one tabbed column. */
  wide: boolean
  /** How many deck strips are shown at once. */
  maxDecks: 2 | 3
  /** Smaller dials and tighter strips, for when even the two-column layout cannot give a strip its full width. */
  compact: boolean
}

/** Width of the decks column in the two-column layout. */
export function narrowDecksWidth(screenWidth: number): number {
  const available = screenWidth - 2 * PAD - GAP
  const side = Math.max(NARROW.sideMin, (available * NARROW.sideFr) / (NARROW.decksFr + NARROW.sideFr))
  return Math.max(0, available - side)
}

/** Width of the decks column in the three-column layout. */
export function wideDecksWidth(screenWidth: number): number {
  const available = screenWidth - 2 * PAD - 2 * GAP
  const fr = available / (WIDE.decksFr + WIDE.decisionFr + WIDE.logFr)
  // Both minimums start to bind at the same width (400 / 1 = 300 / 0.75); below it the decks get what they leave.
  if (WIDE.decisionFr * fr < WIDE.decisionMin || WIDE.logFr * fr < WIDE.logMin) return Math.max(0, available - WIDE.decisionMin - WIDE.logMin)
  return WIDE.decksFr * fr
}

/** Width of each of `count` strips sharing a decks column. */
export function stripWidth(decksWidth: number, count: number): number {
  return (decksWidth - (count - 1) * GAP) / count
}

export function performLayout(screenWidth: number): PerformLayout {
  const wideDecks = wideDecksWidth(screenWidth)
  if (stripWidth(wideDecks, 2) >= STRIP_MIN_WIDTH) {
    return { wide: true, maxDecks: stripWidth(wideDecks, 3) >= STRIP_MIN_WIDTH ? 3 : 2, compact: false }
  }
  return { wide: false, maxDecks: 2, compact: stripWidth(narrowDecksWidth(screenWidth), 2) < STRIP_MIN_WIDTH }
}
