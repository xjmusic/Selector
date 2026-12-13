/**
 * When the audible grid check may sound.
 *
 * The audition plays the record's original audio, unstretched and with a
 * click, on its own AudioContext straight to the default output. A running
 * session uses that same output and there is no separate cue device, so
 * while a session is live (or about to be) the audition stays silent: the
 * raw record and the metronome must never land on top of the mix.
 */
import type { SessionControllerStatus } from '../session/store'

export const AUDITION_BLOCKED_NOTICE = 'A session is playing on this output. Stop it to listen to the original audio here.'

/** The reason the audition may not play, or null when it may. */
export function auditionBlock(status: SessionControllerStatus): string | null {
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
