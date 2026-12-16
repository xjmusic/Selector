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
  isDestroyed(): boolean
  on(event: 'show' | 'hide' | 'minimize' | 'restore' | 'focus' | 'maximize' | 'unmaximize', listener: () => void): unknown
}

/** Shown and not minimised. (A window covered by others is still "shown": Electron does not report occlusion.) */
export const windowShown = (win: Pick<ShowableWindow, 'isVisible' | 'isMinimized'>): boolean => win.isVisible() && !win.isMinimized()

/**
 * How long after a show/hide/minimise/restore event the window's state is read again. The events can arrive before
 * the window's own state has caught up (see below); a wrong "not shown" left standing would leave the DJ looking at
 * an app that renders nothing, so the state is always confirmed once it has settled.
 */
export const RECHECK_MS = 250

/** Calls `onChange` with the new value each time the window goes from shown to not shown or back. */
export function watchWindowShown(win: ShowableWindow, onChange: (shown: boolean) => void, recheckMs = RECHECK_MS): void {
  let last = windowShown(win)
  let timer: ReturnType<typeof setTimeout> | undefined
  const update = (shown: boolean): void => {
    if (shown === last) return
    last = shown
    onChange(shown)
  }
  const fromState = (): void => {
    if (!win.isDestroyed()) update(windowShown(win))
  }
  const recheckSoon = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      fromState()
    }, recheckMs)
  }
  // Hidden and minimised are taken from the event itself: on some platforms the window's state follows a moment later.
  // The same lag on 'restore' (isMinimized() still true) would otherwise leave a restored window blank, hence the
  // re-check after every one of these events.
  win.on('hide', () => {
    update(false)
    recheckSoon()
  })
  win.on('minimize', () => {
    update(false)
    recheckSoon()
  })
  win.on('show', () => {
    fromState()
    recheckSoon()
  })
  win.on('restore', () => {
    fromState()
    recheckSoon()
  })
  // Not every way back from minimised reports 'restore' on every platform (a maximised window brought back from the
  // taskbar, a window manager that skips it); a window that takes focus or changes its maximised state is read again.
  win.on('focus', fromState)
  win.on('maximize', fromState)
  win.on('unmaximize', fromState)
}
