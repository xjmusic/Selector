import { useEffect, useRef, useState } from 'react'
import { Icon } from '@renderer/components/Icon'
import { modalIsOpen } from '@renderer/components/keyTarget'
import { finishWelcome, useOnboarding } from '@renderer/onboarding/store'
import { useNav } from '@renderer/state/nav'
import { useSession } from '@renderer/session/store'
import { toast } from '@renderer/state/toasts'
import { droppedFiles, outcomeOfDrop, planDrop } from './importTarget'
import { runImport } from './importFlow'

const hasFiles = (event: DragEvent): boolean => !!event.dataTransfer && [...event.dataTransfer.types].includes('Files')

/** Only the welcome is open: dropping music on it is the first thing a DJ may do, so it steps aside instead of refusing. */
const onlyWelcomeOpen = (): boolean => useOnboarding.getState().welcomeOpen && document.querySelectorAll('.modal-scrim').length === 1

/** A dialog is waiting for an answer; an import starting behind it would be a surprise. */
const dropBlocked = (): boolean => modalIsOpen() && !onlyWelcomeOpen()

/** A record open in Prepare, or a session that is playing, is not to be navigated away from by a drop. */
function shouldStay(): boolean {
  const { screen } = useNav.getState()
  const session = useSession.getState().status
  return screen === 'prepare' || session === 'preparing' || session === 'playing'
}

/**
 * Folders and files can be dropped anywhere on the window, on every screen:
 * "drag the music onto the app" is the first thing a DJ tries, and it should
 * not matter which screen happens to be showing. Mounted once, in App.
 */
export function ImportDrop() {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const onEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      depth.current++
      setDragging(true)
    }
    const onLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setDragging(false)
    }
    const onOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      // Without this the drop event never fires (and the window would navigate to the file).
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = dropBlocked() ? 'none' : 'copy'
    }
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth.current = 0
      setDragging(false)
      if (dropBlocked()) return
      if (onlyWelcomeOpen()) finishWelcome()
      const outcome = outcomeOfDrop(planDrop(droppedFiles(event.dataTransfer, window.selector.app.getPathForFile)))
      if (outcome.action === 'reject') {
        toast.error(outcome.error)
        return
      }
      if (outcome.notice) toast.info(outcome.notice)
      void runImport({ paths: outcome.action === 'import' ? outcome.paths : null, stay: shouldStay() })
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // The empty library's drop zone lights up too (screens.css): it is where the eye already is.
  useEffect(() => {
    if (dragging) document.documentElement.dataset.fileDrag = ''
    else delete document.documentElement.dataset.fileDrag
  }, [dragging])

  if (!dragging) return null
  return (
    <div className="drop-overlay" aria-hidden="true" data-testid="drop-overlay">
      <div className="drop-card">
        <Icon name="import" size={28} />
        <h2>Drop to import</h2>
        <p className="muted">Folders and files. They are copied into your library.</p>
      </div>
    </div>
  )
}
