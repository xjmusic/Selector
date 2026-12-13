/**
 * When the audible grid check may sound.
 *
 * The audition plays the record's original audio, unstretched and with a
 * click, on its own AudioContext. Without a cue output it plays on the mix's
 * output, so while a session is live (or about to be) it stays silent: the
 * raw record and the metronome must never land on top of the mix. With a cue
 * output of its own (headphones on another sound card) it may play during a set.
 */
import type { SessionControllerStatus } from '../session/store'

export const AUDITION_BLOCKED_NOTICE =
  'A set is playing on this output, so listening here is off. To check records during a set, choose a cue output (headphones on another sound card) in Settings → Audio; or stop the set.'

/** The reason the audition may not play, or null when it may. `separateCue`: the audition has an output of its own. */
export function auditionBlock(status: SessionControllerStatus, separateCue = false): string | null {
  if (separateCue) return null
  return status === 'playing' || status === 'preparing' ? AUDITION_BLOCKED_NOTICE : null
}

/**
 * True while the button a drag started with is still down. A pointermove that
 * reports it released means the pointerup was lost (another window or a system
 * dialog took the pointer mid-drag), and the gesture must end there instead of
 * going on editing under a free-moving mouse. `buttons` is the bit mask of
 * `PointerEvent.buttons`; bit 0 is the primary button (and touch or pen contact).
 */
export function primaryButtonHeld(buttons: number): boolean {
  return (buttons & 1) !== 0
}
