import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'

const state: { packaged: boolean; template: MenuItemConstructorOptions[] } = { packaged: false, template: [] }

const about: { options: Record<string, unknown> } = { options: {} }

vi.mock('electron', () => ({
  app: {
    name: 'XJ Selector',
    get isPackaged() {
      return state.packaged
    },
    getVersion: () => '0.0.0',
    setAboutPanelOptions: (options: Record<string, unknown>) => {
      about.options = options
    },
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

import { aboutCredits, installAppMenu } from './menu'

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
  openSettings: () => void chosen.push('settings'),
  showWelcome: () => void chosen.push('welcome'),
  setTipsVisible: (visible) => void chosen.push(`tips:${visible}`),
  restartTutorial: () => void chosen.push('restart'),
  showDiagnostics: () => void chosen.push('diagnostics'),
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

  it('offers Settings with the standard shortcut, and clicking it calls the action', () => {
    let opened = 0
    installAppMenu({ ...actions(), openSettings: () => (opened += 1) })
    const find = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions | undefined => {
      for (const item of items) {
        if (item.label === 'Settings…') return item
        const inside = Array.isArray(item.submenu) ? find(item.submenu) : undefined
        if (inside) return inside
      }
      return undefined
    }
    const item = find(state.template)
    expect(item?.accelerator).toBe('CmdOrCtrl+,')
    ;(item?.click as (() => void) | undefined)?.()
    expect(opened).toBe(1)
    // Exactly one such item, wherever the platform puts it.
    const count = (items: MenuItemConstructorOptions[]): number =>
      items.reduce((total, entry) => total + (entry.label === 'Settings…' ? 1 : 0) + (Array.isArray(entry.submenu) ? count(entry.submenu) : 0), 0)
    expect(count(state.template)).toBe(1)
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

  it('offers the welcome and the tutorial under Help, with the tips as a checkbox that reflects their state', () => {
    installAppMenu(actions(), { tipsVisible: false })
    const help = state.template.find((item) => item.role === 'help')
    const items = Array.isArray(help?.submenu) ? help.submenu : []
    const byLabel = (label: string): MenuItemConstructorOptions | undefined => items.find((item) => item.label === label)
    const tips = byLabel('Show Tutorial Tips')
    expect(byLabel('Show Welcome')).toBeDefined()
    expect(byLabel('Resume Tutorial')).toBeDefined()
    expect(tips).toMatchObject({ type: 'checkbox', id: 'tutorial-tips', checked: false })
    // Electron flips the tick before calling the handler; the handler passes the new state on.
    ;(byLabel('Show Welcome')?.click as unknown as () => void)()
    ;(tips?.click as unknown as (item: { checked: boolean }) => void)({ checked: true })
    ;(byLabel('Resume Tutorial')?.click as unknown as () => void)()
    expect(chosen).toEqual(['welcome', 'tips:true', 'restart'])
    // The tutorial items come before the link to the project.
    expect(items.findIndex((item) => item.label === 'Resume Tutorial')).toBeLessThan(items.findIndex((item) => String(item.label).endsWith('on GitHub')))
  })

  it('offers Diagnostics… under Help', () => {
    installAppMenu(actions())
    const help = state.template.find((item) => item.role === 'help')
    const items = Array.isArray(help?.submenu) ? help.submenu : []
    const diagnostics = items.find((item) => item.label === 'Diagnostics…')
    expect(diagnostics).toBeDefined()
    ;(diagnostics?.click as unknown as () => void)()
    expect(chosen).toEqual(['diagnostics'])
  })

  it('ticks Show Tutorial Tips by default', () => {
    installAppMenu(actions())
    const help = state.template.find((item) => item.role === 'help')
    const items = Array.isArray(help?.submenu) ? help.submenu : []
    expect(items.find((item) => item.id === 'tutorial-tips')?.checked).toBe(true)
  })
})

describe('the edition in the menu and the About panel', () => {
  /** Every label anywhere in the installed menu. */
  const labels = (items: MenuItemConstructorOptions[] = state.template): string[] =>
    items.flatMap((item) => [...(typeof item.label === 'string' ? [item.label] : []), ...(Array.isArray(item.submenu) ? labels(item.submenu) : [])])

  /** Installs the menu as the given platform builds it. */
  function installOn(platform: NodeJS.Platform, menuState: Parameters<typeof installAppMenu>[1]): void {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: platform })
    try {
      installAppMenu(actions(), menuState)
    } finally {
      if (original) Object.defineProperty(process, 'platform', original)
    }
  }

  it('says the full edition by its name, with no word of a limit (the unit tests run as the full edition)', () => {
    installOn('win32', { tipsVisible: true })
    expect(about.options).toMatchObject({ applicationName: 'XJ Selector', credits: 'XJ Selector — an XJ music product.' })
    expect(labels()).toContain('About XJ Selector')
  })

  it('says the demo by its name and what it holds, once', () => {
    installOn('win32', { tipsVisible: true, productName: 'XJ Selector Demo', trackLimit: 10 })
    expect(about.options).toMatchObject({ applicationName: 'XJ Selector Demo', credits: 'XJ Selector Demo — an XJ music product.\nDemo: a 10-track library.' })
    expect(labels()).toContain('About XJ Selector Demo')
    // The project on GitHub is one, whatever the edition.
    expect(labels()).toContain('XJ Selector on GitHub')
  })

  it("names the demo in the macOS application menu, whose roles would otherwise say the data folder's name", () => {
    installOn('darwin', { tipsVisible: true, productName: 'XJ Selector Demo', trackLimit: 10 })
    expect(state.template[0].label).toBe('XJ Selector Demo')
    expect(labels()).toEqual(expect.arrayContaining(['About XJ Selector Demo', 'Hide XJ Selector Demo', 'Quit XJ Selector Demo']))
  })

  it('writes the credits line of each edition', () => {
    expect(aboutCredits('XJ Selector', null)).toBe('XJ Selector — an XJ music product.')
    expect(aboutCredits('XJ Selector Demo', 10)).toBe('XJ Selector Demo — an XJ music product.\nDemo: a 10-track library.')
  })
})
