import { describe, expect, it } from 'vitest'
import { assignDeckSlots, keyboardDecks, shownDecks, slotName, type DeckRoles } from './deckSlots'

const roles = (outgoingPlayId: string | null, currentPlayId: string | null, upcomingPlayId: string | null): DeckRoles => ({ outgoingPlayId, currentPlayId, upcomingPlayId })

describe('shownDecks', () => {
  it('shows the current and the upcoming record between transitions', () => {
    expect(shownDecks(roles(null, 'p1', 'p2'), 2)).toEqual([
      { playId: 'p1', role: 'current', other: 'p2' },
      { playId: 'p2', role: 'upcoming', other: 'p1' },
    ])
  })

  it('shows what can be heard first: during a transition the next record waits for a strip', () => {
    expect(shownDecks(roles('p1', 'p2', 'p3'), 2).map((d) => [d.playId, d.role])).toEqual([
      ['p1', 'outgoing'],
      ['p2', 'current'],
    ])
    expect(shownDecks(roles('p1', 'p2', 'p3'), 3).map((d) => d.playId)).toEqual(['p1', 'p2', 'p3'])
  })

  it('never shows one play twice, and copes with nothing loaded', () => {
    expect(shownDecks(roles('p1', 'p1', 'p2'), 3).map((d) => d.playId)).toEqual(['p1', 'p2'])
    expect(shownDecks(roles(null, null, null), 2)).toEqual([])
    expect(shownDecks(roles(null, 'p1', 'p2'), 0)).toEqual([])
  })
})

describe('assignDeckSlots', () => {
  /** Runs a session through its phases and returns the strip of every play at every step. */
  function run(slotCount: number, steps: DeckRoles[]): (string | null)[][] {
    let slots: (string | null)[] = []
    return steps.map((step) => {
      slots = assignDeckSlots(slots, shownDecks(step, slotCount).map((d) => d.playId), slotCount)
      return slots
    })
  }

  it('fills the strips from the left at the start', () => {
    expect(assignDeckSlots([], ['p1', 'p2'], 2)).toEqual(['p1', 'p2'])
    expect(assignDeckSlots([], ['p1'], 2)).toEqual(['p1', null])
    expect(assignDeckSlots([], [], 2)).toEqual([null, null])
  })

  it('keeps every play in its strip for its whole life while the records alternate between A and B', () => {
    const history = run(2, [
      roles(null, 'p1', null), // the first record alone
      roles(null, 'p1', 'p2'), // its successor is chosen
      roles('p1', 'p2', 'p3'), // transition 1: p1 out, p2 now (p3 waits)
      roles(null, 'p2', 'p3'), // p1 is gone
      roles('p2', 'p3', 'p4'), // transition 2
      roles(null, 'p3', 'p4'),
      roles('p3', 'p4', 'p5'), // transition 3
      roles(null, 'p4', 'p5'),
    ])
    expect(history).toEqual([
      ['p1', null],
      ['p1', 'p2'],
      ['p1', 'p2'],
      ['p3', 'p2'],
      ['p3', 'p2'],
      ['p3', 'p4'],
      ['p3', 'p4'],
      ['p5', 'p4'],
    ])
    // No play ever changes strip.
    const seen = new Map<string, number>()
    for (const slots of history) {
      slots.forEach((playId, index) => {
        if (playId === null) return
        if (seen.has(playId)) expect(index).toBe(seen.get(playId))
        seen.set(playId, index)
      })
    }
    expect([...seen.values()]).toEqual([0, 1, 0, 1, 0])
  })

  it('gives a rerolled next record the strip of the one it replaces, and leaves the playing deck alone', () => {
    const before = assignDeckSlots([], ['p1', 'p2'], 2)
    expect(assignDeckSlots(before, ['p1', 'p2b'], 2)).toEqual(['p1', 'p2b'])
    const later = assignDeckSlots(['p3', 'p2'], ['p2', 'p3b'], 2)
    expect(later).toEqual(['p3b', 'p2'])
  })

  it('keeps plays in place with three strips too', () => {
    const history = run(3, [roles(null, 'p1', 'p2'), roles('p1', 'p2', 'p3'), roles(null, 'p2', 'p3'), roles('p2', 'p3', 'p4'), roles(null, 'p3', 'p4')])
    expect(history).toEqual([
      ['p1', 'p2', null],
      ['p1', 'p2', 'p3'],
      [null, 'p2', 'p3'],
      ['p4', 'p2', 'p3'],
      ['p4', null, 'p3'],
    ])
  })

  it('is idempotent, so a repeated render changes nothing', () => {
    const once = assignDeckSlots(['p3', 'p2'], ['p2', 'p3'], 2)
    expect(assignDeckSlots(once, ['p2', 'p3'], 2)).toEqual(once)
  })

  it('re-homes a play when the window loses its third strip, and never shows more plays than strips', () => {
    expect(assignDeckSlots([null, 'p2', 'p3'], ['p2', 'p3'], 2)).toEqual(['p3', 'p2'])
    expect(assignDeckSlots([], ['p1', 'p2', 'p3'], 2)).toEqual(['p1', 'p2'])
    // A corrupt previous state (one play in two strips) heals itself.
    expect(assignDeckSlots(['p1', 'p1'], ['p1', 'p2'], 2)).toEqual(['p1', 'p2'])
  })

  it('names the strips', () => {
    expect([0, 1, 2].map(slotName)).toEqual(['A', 'B', 'C'])
  })
})

describe('keyboardDecks', () => {
  const pair = { outgoingPlayId: 'out', currentPlayId: 'now', upcomingPlayId: null }
  it('plays the outgoing record until the low swap, since its bass is the one heard', () => {
    expect(keyboardDecks(pair, 100, 99.5)).toEqual({ main: 'out', other: 'now' })
    expect(keyboardDecks(pair, 100, 100)).toEqual({ main: 'now', other: 'out' })
  })
  it('plays the current record when nothing is mixing out', () => {
    expect(keyboardDecks({ outgoingPlayId: null, currentPlayId: 'now', upcomingPlayId: 'next' }, null, 10)).toEqual({ main: 'now', other: 'next' })
  })
})
