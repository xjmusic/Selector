import { app, nativeImage, type BrowserWindow, type NativeImage } from 'electron'
// `?asset` makes electron-vite copy the file into out/main/chunks and resolve it against __dirname, so the same
// path works from source (pnpm dev / start / smoke) and inside the packaged app.asar (Electron reads images from
// the archive). All three are generated from build/brand/xj-symbol.png by scripts/make-icon.mjs.
import icoPath from '../../build/icon.ico?asset'
import squarePngPath from '../../build/icon-square.png?asset'
import macTilePngPath from '../../build/icon.png?asset'
import { APP_USER_MODEL_ID, appIconFile, type AppIconFiles } from './appIconFile'

const FILES: AppIconFiles = { ico: icoPath, squarePng: squarePngPath, macTilePng: macTilePngPath }

let cached: NativeImage | null = null

/** The XJ icon for a window title bar, taskbar and alt-tab on this platform (an empty image if the file is missing). */
export function appWindowIcon(): NativeImage {
  cached ??= nativeImage.createFromPath(appIconFile(process.platform, FILES))
  return cached
}

/**
 * Process-wide icon setup, called before the first window. The packaged app's executable already
 * carries the icon (exe resource, .icns, .desktop entry); this covers what the executable cannot:
 * running from source, where the executable is Electron's own, and window icons on Linux.
 */
export function installAppIcon(): void {
  if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID)
  // The packaged bundle's .icns is already the dock icon; from source the dock would show Electron's.
  if (process.platform === 'darwin' && !app.isPackaged) {
    void app.whenReady().then(() => app.dock?.setIcon(nativeImage.createFromPath(appIconFile('darwin', FILES))))
  }
  // Every window gets the icon, including ones the app does not construct itself (pages' window.open popups in
  // the Beatport window), so a window added later cannot fall back to Electron's.
  app.on('browser-window-created', (_event, win: BrowserWindow) => {
    if (process.platform !== 'darwin') win.setIcon(appWindowIcon())
  })
}
