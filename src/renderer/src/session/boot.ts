/**
 * Start-up entry of the session controller, to be imported once from the
 * renderer's main module: registers the 'session' smoke check and creates the
 * controller once the library is loaded, so the session store follows the
 * settings from the first screen on. Opens no audio device.
 */
import { useLibrary } from '../state/library'
import './smokeChecks'
import { getSessionController } from './store'

void useLibrary
  .getState()
  .init()
  .then(() => {
    getSessionController()
  })
  .catch(() => {
    // The shell reports a library that cannot be loaded; the controller is then created on first use.
  })
