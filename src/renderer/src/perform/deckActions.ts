/** Deck gestures shared by the on-screen pads and the keyboard, so both do exactly the same thing. */
import type { PlayId } from '@shared/types'
import { sessionActions, useSession } from '../session/store'
import type { DeckAction } from './shortcuts'

/**
 * Echo out: the engine rings the repeats at its own level whatever the echo
 * knob says, so the knob is left alone. Releasing the pad then puts the deck
 * back exactly as it was (README 10: the baseline is untouched by a gesture).
 */
export function engageEchoOut(playId: PlayId): void {
  sessionActions.setEchoOut(playId, true)
}

/**
 * Starts a deck gesture. Returns the function that ends it for momentary
 * gestures (already bound to this deck, so releasing is right even if the
 * deck's role has changed meanwhile), or null for a toggle or a missing deck.
 */
export function performDeckAction(playId: PlayId, action: DeckAction): (() => void) | null {
  switch (action.kind) {
    case 'kill': {
      const on = useSession.getState().decks[playId]?.controls.kill[action.band] ?? false
      sessionActions.setKill(playId, action.band, !on)
      return null
    }
    case 'pitch':
      return sessionActions.pitchDip(playId, action.rate) ? () => void sessionActions.pitchDip(playId, null) : null
    case 'brake':
      return sessionActions.brake(playId, true) ? () => void sessionActions.brake(playId, false) : null
    case 'echoOut':
      engageEchoOut(playId)
      return () => void sessionActions.setEchoOut(playId, false)
    case 'roll':
      return sessionActions.loopRoll(playId, action.beats) ? () => void sessionActions.loopRoll(playId, null) : null
  }
}
