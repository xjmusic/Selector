/**
 * What the human just did to a running session, announced for anyone who
 * wants to know without the session code knowing who that is (the tutorial
 * listens; session code never imports it). Emitted only after a command the
 * session accepted.
 *
 * - 'live-touch': a live control on a deck (EQ, kill, filter, echo, fader, pitch, brake, scratch, loop roll).
 * - 'plan-edit': a change to the plan (reroll, choosing the next record, a dragged fade, switching playlist).
 */
export type SessionSignal = 'live-touch' | 'plan-edit'

type Listener = (signal: SessionSignal) => void
const listeners = new Set<Listener>()

export function emitSessionSignal(signal: SessionSignal): void {
  for (const listener of [...listeners]) listener(signal)
}

/** Returns the unsubscribe function. */
export function onSessionSignal(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
