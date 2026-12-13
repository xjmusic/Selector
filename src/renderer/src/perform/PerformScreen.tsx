/**
 * The Perform screen (README 9, 10, 11): a pre-flight panel while nothing
 * plays, the live surface while a session runs. Everything it shows and does
 * goes through the session store; playback itself lives outside React and
 * carries on when the human leaves this screen.
 */
import { useEffect } from 'react'
import { getSessionController, useSession } from '../session/store'
import { PerformLive } from './PerformLive'
import { Preflight } from './Preflight'
import './perform.css'
import './smokeChecks'

export function PerformScreen() {
  const status = useSession((s) => s.status)
  // Normally created at start-up; asking again is free and makes the screen independent of the boot order.
  useEffect(() => {
    getSessionController()
  }, [])
  return status === 'playing' ? <PerformLive /> : <Preflight />
}

export default PerformScreen
