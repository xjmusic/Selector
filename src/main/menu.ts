import { Menu, app, shell, type MenuItemConstructorOptions } from 'electron'

export const PRODUCT_NAME = 'XJ Selector'
const HOMEPAGE = 'https://github.com/xjmusic/Selector'

/**
 * Deliberately small: the standard roles the OS expects (clipboard shortcuts
 * only work on macOS if an Edit menu exists), plus the one thing every music
 * program is expected to have under File: adding music (Ctrl/Cmd+O), and
 * under Help the ways back to the welcome and the tutorial.
 */
export interface AppMenuActions {
  revealLibrary(): void
  /** File → Add Files… / Add Folder…: the renderer shows the picker and runs the import, as its own buttons do. */
  importFiles(): void
  importFolder(): void
  /** Settings… (Ctrl/Cmd+,): the renderer opens its Settings screen. */
  openSettings(): void
  /** Help → Show Welcome: the renderer shows the two welcome pages again. */
  showWelcome(): void
  /** Help → Show Tutorial Tips (a checkbox): `visible` is its new state. */
  setTipsVisible(visible: boolean): void
  /** Help → Resume Tutorial (the tutorial follows what has been done, so it picks up there). */
  restartTutorial(): void
  /** Help → Diagnostics…: the renderer shows what the app holds in memory right now (read-only). */
  showDiagnostics(): void
}

/** Id of the Help menu's "Show Tutorial Tips" checkbox, so the main process can keep its tick in step. */
export const TUTORIAL_TIPS_ITEM = 'tutorial-tips'

export interface AppMenuState {
  /** Whether the tutorial tips are showing, for the tick of "Show Tutorial Tips". */
  tipsVisible: boolean
}

export function installAppMenu(actions: AppMenuActions, state: AppMenuState = { tipsVisible: true }): void {
  const isMac = process.platform === 'darwin'
  // Where each platform keeps it: the application menu on macOS, the end of Edit elsewhere. Ctrl/Cmd+, is the
  // shortcut every DJ application and most others use for their preferences.
  const settingsItem: MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => actions.openSettings() }
  // What the "about" role shows: the native panel on macOS, a plain dialog on Windows and Linux.
  app.setAboutPanelOptions({
    applicationName: PRODUCT_NAME,
    applicationVersion: app.getVersion(),
    credits: `${PRODUCT_NAME} — an XJ music product.`,
    copyright: '© 2026 Outright Mental Inc.',
  })
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              settingsItem,
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add Files…', accelerator: 'CmdOrCtrl+O', click: () => actions.importFiles() },
        { label: 'Add Folder…', accelerator: 'CmdOrCtrl+Shift+O', click: () => actions.importFolder() },
        { type: 'separator' },
        { label: 'Show Library Folder', click: () => actions.revealLibrary() },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        ...(isMac ? [] : ([{ type: 'separator' }, settingsItem] satisfies MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'View',
      submenu: [
        // Development only. In a packaged app a menu item is what makes Ctrl/Cmd+R exist at all, and a reload ends
        // a playing session on the spot, one modifier key away from the bare R that rerolls the next record.
        ...(app.isPackaged
          ? []
          : ([{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] satisfies MenuItemConstructorOptions[])),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        // The way back to the tutorial after "Hide all tutorial tips", and to the welcome after it was skipped.
        { label: 'Show Welcome', click: () => actions.showWelcome() },
        {
          id: TUTORIAL_TIPS_ITEM,
          label: 'Show Tutorial Tips',
          type: 'checkbox',
          checked: state.tipsVisible,
          // Electron has already flipped the tick when this runs.
          click: (item) => actions.setTipsVisible(item.checked),
        },
        { label: 'Resume Tutorial', click: () => actions.restartTutorial() },
        { type: 'separator' },
        // Read-only: what a support request needs (audio memory against its budget, the renderer's own figure).
        { label: 'Diagnostics…', click: () => actions.showDiagnostics() },
        { label: `${PRODUCT_NAME} on GitHub`, click: () => void shell.openExternal(HOMEPAGE) },
        // On macOS "About" lives in the application menu above.
        ...(isMac ? [] : [{ type: 'separator' } satisfies MenuItemConstructorOptions, { role: 'about', label: `About ${PRODUCT_NAME}` } satisfies MenuItemConstructorOptions]),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** Sets the tick of Help → Show Tutorial Tips, e.g. after the tips were hidden from inside the app. */
export function setTipsVisibleInMenu(visible: boolean): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(TUTORIAL_TIPS_ITEM)
  if (item) item.checked = visible
}
