/**
 * Whether the app window can be seen at all, for the renderer (issue #16 step 10d).
 *
 * The window runs with background throttling off: a DJ's clock and audio scheduling must keep running while another
 * window has focus. The price is that the page is never told it is hidden: `document.visibilityState` stays
 * "visible" in a hidden or minimised window, so the Perform screen's animation-frame loop (perform/frame.ts) kept
 * painting the timeline, the meters and the deck read-outs into a window that is never presented. Chromium keeps every
 * such frame's paint-timing and long-animation-frame records until the frame's presentation time arrives, which for
 * a window that is not drawn is never: measured in the hidden app window, the renderer grew by about 25 MB an hour
 * that way. The main process knows when the window is shown, hidden, minimised and restored, and says so.
 *
 * Electron-free (structural types), so it is tested under node.
 */

/** The part of BrowserWindow used here. */
export interface ShowableWindow {
  isVisible(): boolean
  isMinimized(): boolean
  on(event: 'show' | 'hide' | 'minimize' | 'restore', listener: () => void): unknown
}

/** Shown and not minimised. (A window covered by others is still "shown": Electron does not report occlusion.) */
export const windowShown = (win: Pick<ShowableWindow, 'isVisible' | 'isMinimized'>): boolean => win.isVisible() && !win.isMinimized()

/** Calls `onChange` with the new value each time the window goes from shown to not shown or back. */
export function watchWindowShown(win: ShowableWindow, onChange: (shown: boolean) => void): void {
  let last = windowShown(win)
  const update = (shown: boolean): void => {
    if (shown === last) return
    last = shown
    onChange(shown)
  }
  // Hidden and minimised are taken from the event itself: on some platforms the window's state follows a moment later.
  win.on('hide', () => update(false))
  win.on('minimize', () => update(false))
  win.on('show', () => update(windowShown(win)))
  win.on('restore', () => update(windowShown(win)))
}
