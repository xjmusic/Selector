/**
 * Smoke check of the audio output device, run inside the built app by
 * `pnpm smoke`: the devices are listed, the engine opens on the one in use,
 * and, when the machine has more than one output, the open context is moved to
 * another and back. With one output (a build machine) the move is skipped.
 * Nothing is played. Under SELECTOR_SMOKE_NO_AUDIO=1 the engine still creates
 * its (never running) context, so the routing is checked there as well.
 */
import { chooseOutputDevice, refreshOutputDevices, useOutputDevices } from '../audio/outputDevices'
import { registerSmokeCheck, smokeAssert, smokeWaitFor } from '../smoke'
import { useLibrary } from '../state/library'
import { outputFacts, sessionActions } from './store'

declare global {
  interface Window {
    /** What the audio output smoke check found. */
    __selectorOutputSmoke?: Record<string, unknown>
  }
}

registerSmokeCheck(
  'audio-output',
  async () => {
    const api = window.selector
    await useLibrary.getState().init()
    const original = (await api.settings.get()).audioOutput
    const state = (): ReturnType<typeof useOutputDevices.getState> => useOutputDevices.getState()
    try {
      await api.settings.set({ audioOutput: undefined })
      await refreshOutputDevices(null)
      const devices = state().devices
      smokeAssert(devices.length >= 1 && devices[0].isDefault && devices[0].sinkId === '', `the device list does not start with the system default: ${JSON.stringify(devices)}`)
      smokeAssert(new Set(devices.map((d) => d.sinkId)).size === devices.length, 'the device list holds a device twice')
      smokeAssert(devices.every((d) => d.label.trim() !== ''), 'a device is listed without a name')
      smokeAssert(state().sinkId === '' && !state().missing, 'with nothing chosen the output is not the system default')

      // A chosen device that is not connected: remembered, shown as missing, and the default is used meanwhile.
      const ghost = { deviceId: 'smoke-device-that-does-not-exist', label: 'Smoke Interface' }
      const saved = await api.settings.set({ audioOutput: ghost })
      smokeAssert(saved.audioOutput?.deviceId === ghost.deviceId && saved.audioOutput.label === ghost.label, 'settings.set did not store the chosen output')
      await smokeWaitFor('the missing device to be noticed', () => state().missing && state().choice?.deviceId === ghost.deviceId)
      smokeAssert(state().sinkId === '', 'a device that is not connected was made the sink')
      // The relaunch race: a device picker mounts and lists devices with nothing chosen yet, and the saved setting
      // arrives while that listing is pending. The saved device must win (it used to be overwritten by the first run).
      await api.settings.set({ audioOutput: undefined })
      await smokeWaitFor('the choice to clear before the race', () => state().choice === null)
      const mount = refreshOutputDevices()
      const boot = refreshOutputDevices(ghost)
      await Promise.all([mount, boot])
      smokeAssert(state().choice?.deviceId === ghost.deviceId, `a saved output was forgotten when it arrived during a device listing: ${JSON.stringify(state().choice)}`)
      await refreshOutputDevices()
      smokeAssert(state().choice?.deviceId === ghost.deviceId && state().missing, 'a plain refresh dropped the saved output')
      await refreshOutputDevices(null)
      const cleared = await api.settings.set({ audioOutput: undefined })
      smokeAssert(cleared.audioOutput === undefined, 'clearing the chosen output left it in the settings')
      await smokeWaitFor('the choice to clear', () => !state().missing && state().choice === null)

      // The engine opens on the sink in use and says what the device runs at.
      sessionActions.warm()
      const facts = await smokeWaitFor('the audio output to open', () => outputFacts(), 15000)
      smokeAssert(facts.sinkId === '', `the engine opened on sink "${facts.sinkId}", expected the system default`)
      smokeAssert(facts.sampleRate >= 8000 && facts.sampleRate <= 192000, `the output reports a sample rate of ${facts.sampleRate}`)
      smokeAssert(Number.isFinite(facts.latencySec) && facts.latencySec >= 0 && facts.latencySec < 2, `the output reports a latency of ${facts.latencySec} s`)

      const others = devices.filter((d) => !d.isDefault)
      let moved: string | null = null
      if (state().supported && others.length >= 1 && devices.length >= 2) {
        // Any of them may be held exclusively by another program; one that accepts is enough.
        for (const device of others) {
          await chooseOutputDevice(device)
          const landed = await smokeWaitFor('the output switch to settle', () => (state().sinkId === device.sinkId ? outputFacts() : null), 5000)
          if (landed.sinkId !== device.sinkId) continue
          smokeAssert(landed.sampleRate === facts.sampleRate, `the context changed its sample rate from ${facts.sampleRate} to ${landed.sampleRate} with the device`)
          smokeAssert((await api.settings.get()).audioOutput?.deviceId === device.sinkId, 'the chosen output was not saved')
          moved = device.label
          break
        }
        await chooseOutputDevice(null)
        await smokeWaitFor('the output to return to the system default', () => outputFacts()?.sinkId === '', 5000)
        smokeAssert((await api.settings.get()).audioOutput === undefined, 'returning to the system default left a device in the settings')
      }
      window.__selectorOutputSmoke = { devices: devices.length, sampleRate: facts.sampleRate, latencyMs: Math.round(facts.latencySec * 1000), movedTo: moved ? 'another device' : 'skipped (one output, or none accepted)' }
      console.log(`[output-smoke] ${JSON.stringify(window.__selectorOutputSmoke)}`)
    } finally {
      sessionActions.standDown()
      await api.settings.set({ audioOutput: original }).catch(() => undefined)
    }
  },
  40000,
)
