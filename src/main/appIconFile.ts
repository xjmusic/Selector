import { BUILD_EDITION, appIdOf } from '@shared/edition'

/**
 * The app's ID on Windows (AppUserModelID), the same as the `appId` of the edition's electron-builder
 * config (electron-builder.yml for the full edition, build/edition-demo.yml for the demo): the installer
 * stamps it on the Start menu and desktop shortcuts, and Windows groups taskbar buttons, finds the
 * pinned shortcut's icon and attributes notifications by it. Without it a running window does not
 * match its own pinned shortcut, and from source the taskbar shows electron.exe's icon. The two
 * editions install side by side, so each has its own.
 */
export const APP_USER_MODEL_ID = appIdOf(BUILD_EDITION)

/** Where the generated icon files ended up in the build (see src/main/appIcon.ts). */
export interface AppIconFiles {
  /** build/icon.ico: every Windows size, resampled from the artwork. */
  ico: string
  /** build/icon-square.png: edge to edge, as Windows and Linux draw icons. */
  squarePng: string
  /** build/icon.png: inset on Apple's icon grid, as the macOS dock expects. */
  macTilePng: string
}

/**
 * The icon file for a platform. Windows gets the .ico because it holds a separately resampled
 * image for each size the shell asks for (16 px title bar, 24–32 px taskbar, 48 px alt-tab);
 * from one large PNG Windows would shrink it itself. The dock on macOS wants the inset tile, or
 * the icon would look larger than every other app's.
 */
export function appIconFile(platform: NodeJS.Platform, files: AppIconFiles): string {
  if (platform === 'win32') return files.ico
  if (platform === 'darwin') return files.macTilePng
  return files.squarePng
}
