import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceInfoLike } from './outputDevices'

const usb: DeviceInfoLike = { kind: 'audiooutput', deviceId: 'usb-1', label: 'Speakers (2- USB Audio Device)' }
const hdmi: DeviceInfoLike = { kind: 'audiooutput', deviceId: 'default', label: 'Default - SAMSUNG (NVIDIA High Definition Audio)' }

/** enumerateDevices calls that resolve only when the test says so, to overlap two refreshes. */
function deferredDevices(): { media: Pick<MediaDevices, 'enumerateDevices'>; release(): void; pending(): number } {
  const waiting: (() => void)[] = []
  return {
    media: {
      enumerateDevices: () => new Promise<MediaDeviceInfo[]>((resolve) => waiting.push(() => resolve([hdmi, usb] as MediaDeviceInfo[]))),
    },
    release: () => waiting.splice(0).forEach((go) => go()),
    pending: () => waiting.length,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('refreshOutputDevices', () => {
  it('keeps a choice that arrives while an earlier refresh is still listing devices (the relaunch race)', async () => {
    const devices = deferredDevices()
    vi.stubGlobal('navigator', { mediaDevices: devices.media })
    vi.stubGlobal('window', { selector: { settings: { set: vi.fn(async () => ({})) } } })
    const { refreshOutputDevices, useOutputDevices } = await import('./outputDevices')

    // The device picker mounts first and refreshes with nothing chosen yet...
    const first = refreshOutputDevices()
    // ...then the saved setting arrives while that listing is still pending.
    const saved = refreshOutputDevices({ deviceId: 'usb-1', label: usb.label })
    for (let i = 0; i < 4 && devices.pending() > 0; i++) {
      devices.release()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await first
    await saved
    devices.release()
    expect(useOutputDevices.getState().choice).toEqual({ deviceId: 'usb-1', label: usb.label })
    expect(useOutputDevices.getState().sinkId).toBe('usb-1')
    expect(useOutputDevices.getState().missing).toBe(false)
  })

  it('a later refresh with no argument keeps the chosen device', async () => {
    const devices = deferredDevices()
    vi.stubGlobal('navigator', { mediaDevices: devices.media })
    vi.stubGlobal('window', { selector: { settings: { set: vi.fn(async () => ({})) } } })
    const { refreshOutputDevices, useOutputDevices } = await import('./outputDevices')
    const chosen = refreshOutputDevices({ deviceId: 'usb-1', label: usb.label })
    devices.release()
    await chosen
    const again = refreshOutputDevices()
    devices.release()
    await again
    expect(useOutputDevices.getState().sinkId).toBe('usb-1')
  })
})
