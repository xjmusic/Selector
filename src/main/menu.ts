import { Menu, app, shell, type MenuItemConstructorOptions } from 'electron'
import { BUILD_EDITION, productNameOf, trackLimitOf } from '@shared/edition'

/**
 * The name people read, which differs by edition ("XJ Selector", "XJ Selector Demo"). Not the name the data
 * folder carries: that is DATA_NAME (src/shared/edition.ts), the same in both, and what `app.setName` is given.
 */
export const PRODUCT_NAME = productNameOf(BUILD_EDITION)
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
  /** The name the menu and the About panel show; this build's edition's when absent. */
  productName?: string
  /** The demo edition's limit, said once in the About panel; absent or null when there is none. */
  trackLimit?: number | null
}

/** The About panel's credits line: the product, and for the demo edition what it holds. */
export function aboutCredits(productName: string, trackLimit: number | null): string {
  const product = `${productName} — an XJ music product.`
  return trackLimit === null ? product : `${product}\nDemo: a ${trackLimit}-track library.`
}

export function installAppMenu(actions: AppMenuActions, state: AppMenuState = { tipsVisible: true }): void {
  const isMac = process.platform === 'darwin'
  const productName = state.productName ?? PRODUCT_NAME
  const trackLimit = state.trackLimit === undefined ? trackLimitOf(BUILD_EDITION) : state.trackLimit
  // Where each platform keeps it: the application menu on macOS, the end of Edit elsewhere. Ctrl/Cmd+, is the
  // shortcut every DJ application and most others use for their preferences.
  const settingsItem: MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => actions.openSettings() }
  // What the "about" role shows: the native panel on macOS, a plain dialog on Windows and Linux.
  app.setAboutPanelOptions({
    applicationName: productName,
    applicationVersion: app.getVersion(),
    credits: aboutCredits(productName, trackLimit),
    copyright: '© 2026 Outright Mental Inc.',
  })
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            // The roles would fill in `app.name`, which is the data folder's name and the same in both editions;
            // the labels are spelled out so the demo says it is the demo.
            label: productName,
            submenu: [
              { role: 'about', label: `About ${productName}` },
              { type: 'separator' },
              settingsItem,
              { type: 'separator' },
              { role: 'hide', label: `Hide ${productName}` },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: `Quit ${productName}` },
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
        // The project is one, whatever the edition.
        { label: 'XJ Selector on GitHub', click: () => void shell.openExternal(HOMEPAGE) },
        // On macOS "About" lives in the application menu above.
        ...(isMac ? [] : [{ type: 'separator' } satisfies MenuItemConstructorOptions, { role: 'about', label: `About ${productName}` } satisfies MenuItemConstructorOptions]),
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
