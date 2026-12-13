/**
 * Which deck strip shows which play. A play keeps the strip it was first
 * given for as long as it is on screen: its role changes (NEXT, then NOW,
 * then OUT) and its badge with it, but its knobs and pads stay under the
 * hand that is on them. The next record takes whichever strip is free, so
 * with two strips the records alternate between A and B like on a mixer.
 */
import type { PlayId } from '@shared/types'

export type DeckRole = 'current' | 'upcoming' | 'outgoing'

export interface ShownDeck {
  playId: PlayId
  role: DeckRole
  /** The deck this one is mixed with, for the harmonic relation. */
  other: PlayId | null
}

export interface DeckRoles {
  outgoingPlayId: PlayId | null
  currentPlayId: PlayId | null
  upcomingPlayId: PlayId | null
}

/**
 * The decks worth a strip, most important first, at most `max`: what can be
 * heard comes before what is only waiting, so while a transition runs on two
 * strips these are the outgoing and the current record.
 */
export function shownDecks({ outgoingPlayId, currentPlayId, upcomingPlayId }: DeckRoles, max: number): ShownDeck[] {
  const decks: ShownDeck[] = []
  if (outgoingPlayId) decks.push({ playId: outgoingPlayId, role: 'outgoing', other: currentPlayId })
  if (currentPlayId) decks.push({ playId: currentPlayId, role: 'current', other: outgoingPlayId ?? upcomingPlayId })
  if (upcomingPlayId) decks.push({ playId: upcomingPlayId, role: 'upcoming', other: currentPlayId })
  // One play can only be in one place, whatever the ids say during a hand-over.
  return decks.filter((deck, index) => decks.findIndex((d) => d.playId === deck.playId) === index).slice(0, Math.max(0, max))
}

/**
 * The strips after the set of shown plays changed. `previous[i]` is the play
 * that was in strip i (null: free). A play that is still shown stays where it
 * is; a play that is new takes the first free strip, in the order given.
 * `shown` must not hold more plays than there are strips; any beyond are left out.
 */
export function assignDeckSlots(previous: readonly (PlayId | null)[], shown: readonly PlayId[], slotCount: number): (PlayId | null)[] {
  const wanted = new Set(shown)
  const slots: (PlayId | null)[] = []
  const placed = new Set<PlayId>()
  for (let i = 0; i < slotCount; i++) {
    const playId = previous[i] ?? null
    // Kept only once, and only while it is still shown.
    const keep = playId !== null && wanted.has(playId) && !placed.has(playId)
    slots.push(keep ? playId : null)
    if (keep) placed.add(playId)
  }
  for (const playId of shown) {
    if (placed.has(playId)) continue
    const free = slots.indexOf(null)
    if (free < 0) break
    slots[free] = playId
    placed.add(playId)
  }
  return slots
}

/** 'A', 'B', 'C', … */
export const slotName = (index: number): string => String.fromCharCode(65 + index)

/**
 * Which deck the performance keys play. Without Shift they act on the record
 * that drives the floor, and that is the one whose bass is heard: during a
 * blend the outgoing record keeps it until the low swap, even though the
 * incoming one is already "now" on the timeline. A DJ who hits Q to kill the
 * lows means the lows they hear. Shift takes the other deck of the pair.
 * `lowSwapMasterBeat` is that of the transition into the current play, if any.
 */
export function keyboardDecks(roles: DeckRoles, lowSwapMasterBeat: number | null, nowMasterBeat: number): { main: PlayId | null; other: PlayId | null } {
  const { outgoingPlayId, currentPlayId, upcomingPlayId } = roles
  if (outgoingPlayId && currentPlayId && lowSwapMasterBeat !== null && nowMasterBeat < lowSwapMasterBeat) {
    return { main: outgoingPlayId, other: currentPlayId }
  }
  return { main: currentPlayId, other: outgoingPlayId ?? upcomingPlayId }
}
