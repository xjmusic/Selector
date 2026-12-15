/**
 * Start-up entry of the session controller, to be imported once from the
 * renderer's main module: registers the 'session' smoke check and creates the
 * controller once the library is loaded, so the session store follows the
 * settings from the first screen on. Opens no audio device.
 */
import { startOutputDevices } from '../audio/outputDevices'
import { configureAudioMemory } from '../engine/audioMemory'
import { useLibrary } from '../state/library'
import './outputSmokeChecks'
import './smokeChecks'
import { getSessionController } from './store'

void useLibrary
  .getState()
  .init()
  .then(() => {
    // The audio-memory budget follows this machine's memory (or the tier a test forced) before anything is loaded.
    configureAudioMemory(useLibrary.getState().appInfo)
    getSessionController()
    // Only for the memory measurements (scripts/verify-memory.mjs); a chunk of its own, never loaded otherwise.
    if (useLibrary.getState().appInfo?.memoryProbe) {
      void import('../diagnostics/memoryProbe').then((probe) => probe.installMemoryProbe()).catch((error: unknown) => console.error('[memory-probe] not installed', error))
    }
    // Follows Settings → Audio and the hardware from here on. Only lists devices; opens none.
    startOutputDevices((listener) => {
      listener(useLibrary.getState().settings)
      useLibrary.subscribe((state, previous) => {
        if (state.settings !== previous.settings) listener(state.settings)
      })
    })
  })
  .catch(() => {
    // The shell reports a library that cannot be loaded; the controller is then created on first use.
  })
