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

beforeEach(() => {
  state.template = []
})

describe('installAppMenu', () => {
  it('offers no reload and no developer tools in a packaged app', () => {
    // A menu item is what gives Ctrl/Cmd+R its meaning; in a release it would end a playing session.
    state.packaged = true
    installAppMenu({ revealLibrary: () => undefined, openSettings: () => undefined })
    const installed = roles().map((role) => role.toLowerCase())
    expect(installed).not.toContain('reload')
    expect(installed).not.toContain('forcereload')
    expect(installed).not.toContain('toggledevtools')
    // The rest of the View menu is still there.
    expect(installed).toEqual(expect.arrayContaining(['resetzoom', 'zoomin', 'zoomout', 'togglefullscreen']))
  })

  it('keeps both in development', () => {
    state.packaged = false
    installAppMenu({ revealLibrary: () => undefined, openSettings: () => undefined })
    expect(roles()).toEqual(expect.arrayContaining(['reload', 'toggleDevTools']))
  })

  it('offers Settings with the standard shortcut, and clicking it calls the action', () => {
    let opened = 0
    installAppMenu({ revealLibrary: () => undefined, openSettings: () => (opened += 1) })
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
})
