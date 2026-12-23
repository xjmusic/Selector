import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Icon, type IconName } from './components/Icon'
import { controlKeepsKey, modalIsOpen } from './components/keyTarget'
import { Toasts } from './components/Toasts'
import { DiagnosticsDialog } from './diagnostics/DiagnosticsDialog'
import { CoachLayer } from './onboarding/CoachLayer'
import { GuideBar } from './onboarding/GuideBar'
import { WelcomeFlow } from './onboarding/WelcomeFlow'
import { PerformScreen } from './perform/PerformScreen'
import { PrepareScreen } from './prepare/PrepareScreen'
import { ConnectionsScreen } from './screens/connections/ConnectionsScreen'
import { ImportDrop } from './screens/library/ImportDrop'
import { ImportChoiceDialog } from './screens/library/ImportChoiceDialog'
import { runImport } from './screens/library/importFlow'
import { LibraryScreen } from './screens/library/LibraryScreen'
import { SettingsScreen } from './screens/settings/SettingsScreen'
import { useLibrary } from './state/library'
import { pruneRestoredNav, useNav, type Screen } from './state/nav'
import { getWindowShown, restoreFocusAfterShown, subscribeWindowShown } from './state/windowShown'
import { UsageQuestion } from './usage/UsageQuestion'
import xjSymbol from './assets/xj-symbol.png'

/**
 * In the order of the work: import, prepare, perform. The first three sit at the top of the rail; services and
 * settings are things one visits now and then, at the bottom. Ctrl/Cmd+1…5 follow this order.
 */
const SCREENS: { id: Screen; label: string; icon: IconName; secondary?: true; render: () => ReactElement }[] = [
  { id: 'library', label: 'Library', icon: 'library', render: () => <LibraryScreen /> },
  { id: 'prepare', label: 'Prepare', icon: 'prepare', render: () => <PrepareScreen /> },
  { id: 'perform', label: 'Perform', icon: 'perform', render: () => <PerformScreen /> },
  { id: 'connections', label: 'Connect', icon: 'connections', secondary: true, render: () => <ConnectionsScreen /> },
  { id: 'settings', label: 'Settings', icon: 'settings', secondary: true, render: () => <SettingsScreen /> },
]

function Rail() {
  const screen = useNav((s) => s.screen)
  const go = useNav((s) => s.go)
  const version = useLibrary((s) => s.appInfo?.version)
  const modifier = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+'
  const railButton = (item: (typeof SCREENS)[number]): ReactElement => (
    <button
      key={item.id}
      type="button"
      className="rail-item"
      aria-current={screen === item.id ? 'page' : undefined}
      title={`${item.label} (${modifier}${SCREENS.indexOf(item) + 1})`}
      data-tutorial={`rail-${item.id}`}
      data-testid={`rail-${item.id}`}
      onClick={() => go(item.id)}
    >
      <Icon name={item.icon} size={20} />
      <span>{item.label}</span>
    </button>
  )
  return (
    <nav className="rail" aria-label="Main">
      {/* The XJ music symbol; the product name is in the window title and under Settings → About. */}
      <img className="rail-brand" src={xjSymbol} alt="XJ Selector" title="XJ Selector — an XJ music product" width={40} height={40} draggable={false} />
      {SCREENS.filter((item) => !item.secondary).map(railButton)}
      <span className="grow" />
      {SCREENS.filter((item) => item.secondary).map(railButton)}
      {version && <span className="rail-version num">v{version}</span>}
    </nav>
  )
}

function Main() {
  const screen = useNav((s) => s.screen)
  const loaded = useLibrary((s) => s.loaded)
  const loadError = useLibrary((s) => s.loadError)
  const reload = useLibrary((s) => s.reload)

  if (!loaded) {
    return (
      <div className="empty app-status" role="status">
        <span className="spinner" />
        <p>Opening your library…</p>
      </div>
    )
  }
  if (loadError) {
    return (
      <div className="empty app-status" role="alert">
        <h2>XJ Selector could not open your library</h2>
        <p className="error-text">{loadError}</p>
        <button type="button" className="btn btn-primary" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    )
  }
  const active = SCREENS.find((s) => s.id === screen) ?? SCREENS[0]
  return (
    // Keyed so the boundary resets when the user moves to another screen.
    <ErrorBoundary key={active.id} area={active.label}>
      {active.render()}
    </ErrorBoundary>
  )
}

/** How the app's root skips its rendering while the window cannot be seen. */
const HIDDEN_WINDOW_STYLE = { contentVisibility: 'hidden' } as const

export function App() {
  const init = useLibrary((s) => s.init)
  const windowShown = useSyncExternalStore(subscribeWindowShown, getWindowShown)
  useEffect(() => {
    void init()
  }, [init])
  // After the commit that renders the tree again, the focus goes back where it was (state/windowShown.ts).
  useEffect(() => {
    if (windowShown) restoreFocusAfterShown()
  }, [windowShown])

  // The view restored from the last launch may name a playlist or record that is gone from the library since.
  const loaded = useLibrary((s) => s.loaded)
  useEffect(() => {
    if (!loaded) return
    const { library } = useLibrary.getState()
    pruneRestoredNav({ playlistIds: new Set(library.playlists.map((p) => p.id)), recordIds: new Set(library.records.map((r) => r.id)) })
  }, [loaded])

  // Settings… in the application menu (Ctrl/Cmd+,). Not while a dialog is open: leaving the screen would unmount it.
  useEffect(
    () =>
      window.selector.onEvent((event) => {
        if (event.type === 'menu-command' && event.command === 'open-settings' && !modalIsOpen()) useNav.getState().go('settings')
      }),
    [],
  )

  // Help → Diagnostics… (read-only, over whatever screen is up).
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  useEffect(
    () =>
      window.selector.onEvent((event) => {
        if (event.type === 'menu-command' && event.command === 'show-diagnostics' && !modalIsOpen()) setDiagnosticsOpen(true)
      }),
    [],
  )

  // Ctrl/Cmd+1…5 switch screens; ignored while typing so text fields keep their own shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || controlKeepsKey(event.target, event.key)) return
      // Leaving the screen would unmount an open dialog together with the decision it is waiting for.
      if (modalIsOpen()) return
      const target = SCREENS[Number(event.key) - 1]
      if (!target) return
      event.preventDefault()
      useNav.getState().go(target.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // File → Add Files… / Add Folder… (and their shortcuts) arrive from the application menu.
  useEffect(
    () =>
      window.selector.onEvent((event) => {
        if (event.type !== 'menu-command' || modalIsOpen()) return
        if (event.command === 'import-files') void runImport({ paths: null, pick: 'files' })
        else if (event.command === 'import-folder') void runImport({ paths: null, pick: 'folder' })
      }),
    [],
  )

  return (
    // Nothing is rendered while the window cannot be seen (hidden or minimised): see state/windowShown.ts. The tree
    // stays mounted and keeps working; its rendering is skipped, and done again in one go when the window comes back.
    <div className="app" data-testid="app-root" style={windowShown ? undefined : HIDDEN_WINDOW_STYLE}>
      <ErrorBoundary area="XJ Selector">
        <Rail />
        <main className="app-main">
          {/* Outside the screen's keyed boundary: the tutorial survives navigation and a screen's failure. */}
          <GuideBar />
          <Main />
        </main>
        <ImportDrop />
        <ImportChoiceDialog />
        <CoachLayer />
        <WelcomeFlow />
        {/* The one question of opt-in usage reporting: only in a build that reports, only until it is answered. */}
        <UsageQuestion />
        <Toasts />
        {diagnosticsOpen && <DiagnosticsDialog onClose={() => setDiagnosticsOpen(false)} />}
      </ErrorBoundary>
    </div>
  )
}

export default App
