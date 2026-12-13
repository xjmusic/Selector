import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'

const state: { packaged: boolean; template: MenuItemConstructorOptions[] } = { packaged: false, template: [] }

vi.mock('electron', () => ({
  app: {
    name: 'XJ Selector',
    get isPackaged() {
      return state.packaged
    },
    getVersion: () => '0.0.0',
    setAboutPanelOptions: () => undefined,
  },
  shell: { openExternal: async () => undefined },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => {
      state.template = template
      return {}
    },
    setApplicationMenu: () => undefined,
  },
}))

import { installAppMenu } from './menu'

/** Every role anywhere in the installed menu. */
function roles(items: MenuItemConstructorOptions[] = state.template): string[] {
  return items.flatMap((item) => [
    ...(item.role ? [String(item.role)] : []),
    ...(Array.isArray(item.submenu) ? roles(item.submenu) : []),
  ])
}

const chosen: string[] = []
const actions = (): Parameters<typeof installAppMenu>[0] => ({
  revealLibrary: () => void chosen.push('reveal'),
  importFiles: () => void chosen.push('files'),
  importFolder: () => void chosen.push('folder'),
})

beforeEach(() => {
  state.template = []
  chosen.length = 0
})

describe('installAppMenu', () => {
  it('offers no reload and no developer tools in a packaged app', () => {
    // A menu item is what gives Ctrl/Cmd+R its meaning; in a release it would end a playing session.
    state.packaged = true
    installAppMenu(actions())
    const installed = roles().map((role) => role.toLowerCase())
    expect(installed).not.toContain('reload')
    expect(installed).not.toContain('forcereload')
    expect(installed).not.toContain('toggledevtools')
    // The rest of the View menu is still there.
    expect(installed).toEqual(expect.arrayContaining(['resetzoom', 'zoomin', 'zoomout', 'togglefullscreen']))
  })

  it('keeps both in development', () => {
    state.packaged = false
    installAppMenu(actions())
    expect(roles()).toEqual(expect.arrayContaining(['reload', 'toggleDevTools']))
  })

  it('offers adding files and folders under File, on the shortcuts every music program uses', () => {
    installAppMenu(actions())
    const file = state.template.find((item) => item.label === 'File')
    const items = Array.isArray(file?.submenu) ? file.submenu : []
    const byLabel = (label: string): MenuItemConstructorOptions | undefined => items.find((item) => item.label === label)
    expect(byLabel('Add Files…')?.accelerator).toBe('CmdOrCtrl+O')
    expect(byLabel('Add Folder…')?.accelerator).toBe('CmdOrCtrl+Shift+O')
    // The click handlers take Electron's (item, window, event); none of it is used.
    const click = (label: string): void => (byLabel(label)?.click as unknown as () => void)()
    click('Add Files…')
    click('Add Folder…')
    expect(chosen).toEqual(['files', 'folder'])
  })
})
