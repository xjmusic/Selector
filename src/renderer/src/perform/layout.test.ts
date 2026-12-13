import { describe, expect, it } from 'vitest'
import { STRIP_MIN_WIDTH, narrowDecksWidth, performLayout, stripWidth, wideDecksWidth } from './layout'

/** The navigation rail beside the screen (--rail-w). */
const RAIL = 76
const atWindow = (windowWidth: number) => performLayout(windowWidth - RAIL)

/** Width each strip actually gets in the layout chosen for a screen width. */
function chosenStripWidth(screenWidth: number): number {
  const layout = performLayout(screenWidth)
  return stripWidth(layout.wide ? wideDecksWidth(screenWidth) : narrowDecksWidth(screenWidth), layout.maxDecks)
}

describe('performLayout', () => {
  it('never shows a full-size strip narrower than its knob row needs', () => {
    for (let width = 900; width <= 4000; width += 7) {
      const layout = performLayout(width)
      if (!layout.compact) expect(chosenStripWidth(width), `screen width ${width}`).toBeGreaterThanOrEqual(STRIP_MIN_WIDTH)
    }
  })

  it('keeps two columns through the window sizes where three columns squeezed the strips', () => {
    // 1536 px is a maximised 1920×1080 display at 125 % scaling.
    for (const windowWidth of [1500, 1515, 1536, 1600, 1650]) {
      expect(atWindow(windowWidth), `window ${windowWidth}`).toEqual({ wide: false, maxDecks: 2, compact: false })
    }
  })

  it('goes three-column once two strips fit beside the decision and the log', () => {
    expect(atWindow(1760).wide).toBe(true)
    expect(atWindow(1920)).toEqual({ wide: true, maxDecks: 2, compact: false })
  })

  it('shows a third strip only where three fit', () => {
    expect(atWindow(2100).maxDecks).toBe(2)
    expect(atWindow(2560)).toEqual({ wide: true, maxDecks: 3, compact: false })
  })

  it('uses the compact strip at the minimum window and full size from where it fits', () => {
    expect(atWindow(1100)).toEqual({ wide: false, maxDecks: 2, compact: true })
    expect(atWindow(1240).compact).toBe(false)
    expect(atWindow(1440).compact).toBe(false)
  })

  it('is monotonic: a wider screen never goes back to a tighter arrangement', () => {
    let previous = performLayout(900)
    for (let width = 901; width <= 3200; width++) {
      const layout = performLayout(width)
      expect(!previous.wide || layout.wide, `wide at ${width}`).toBe(true)
      expect(layout.maxDecks >= previous.maxDecks, `decks at ${width}`).toBe(true)
      expect(previous.compact || !layout.compact, `compact at ${width}`).toBe(true)
      previous = layout
    }
  })
})

describe('column widths', () => {
  it('follow the grid templates of perform.css', () => {
    // Two columns: 16 px padding and one 8 px gap leave 1000; the side column takes 0.56 of 1.56 shares.
    expect(narrowDecksWidth(1024)).toBeCloseTo(1000 / 1.56, 5)
    // The side column never goes below 336 px.
    expect(narrowDecksWidth(924)).toBe(900 - 336)
    // Three columns: 16 px padding and two gaps leave 1550; the decks take 1.35 of 3.1 shares.
    expect(wideDecksWidth(1582)).toBeCloseTo((1550 * 1.35) / 3.1, 5)
    // Below 1240 px of column space the decision (400) and log (300) minimums bind.
    expect(wideDecksWidth(1032)).toBe(1000 - 700)
  })
})
