import { useEffect, useId, useState } from 'react'
import {
  chooseOutputDevice,
  currentSinkId,
  describeOutputFacts,
  playTestTone,
  refreshOutputDevices,
  useOutputDevices,
  type OutputDevice,
  type OutputFacts,
} from '../audio/outputDevices'
import { outputFacts, useSession } from '../session/store'
import { useLibrary } from '../state/library'
import { attempt, errorMessage, toast } from '../state/toasts'

/** Value of the option standing in for a chosen device that is not connected. */
const MISSING = '\u0000missing'

/** The device list as a `<select>`: system default first, a disconnected choice kept visible so it is not silently lost. */
export function OutputSelect({ id, className, title, testId }: { id?: string; className?: string; title?: string; testId?: string }) {
  const devices = useOutputDevices((s) => s.devices)
  const choice = useOutputDevices((s) => s.choice)
  const missing = useOutputDevices((s) => s.missing)
  const sinkId = useOutputDevices((s) => s.sinkId)
  const supported = useOutputDevices((s) => s.supported)

  // Devices plugged in while the app was in the background are listed by the time the menu opens.
  useEffect(() => {
    void refreshOutputDevices()
  }, [])

  const choose = (value: string): void => {
    if (value === MISSING) return
    const device: OutputDevice | null = devices.find((d) => d.sinkId === value) ?? null
    void attempt('Could not change the audio output', () => chooseOutputDevice(device))
  }
  return (
    <select
      id={id}
      className={`select ${className ?? ''}`}
      value={missing ? MISSING : sinkId}
      disabled={!supported}
      title={title}
      aria-label={id ? undefined : 'Audio output device'}
      onChange={(event) => choose(event.target.value)}
      onFocus={() => void refreshOutputDevices()}
      data-testid={testId}
    >
      {missing && choice && <option value={MISSING}>{choice.label} (disconnected)</option>}
      {(devices.length > 0 ? devices : [{ sinkId: '', label: 'System default', isDefault: true }]).map((device) => (
        <option key={device.sinkId} value={device.sinkId}>
          {device.label}
        </option>
      ))}
    </select>
  )
}

/**
 * Output device, a test tone and what the device reports. Used in Settings
 * and in the Perform pre-flight panel: a DJ checks where the sound goes
 * before pressing Start, not after.
 */
export function OutputPicker({ compact = false }: { compact?: boolean }) {
  const id = useId()
  const missing = useOutputDevices((s) => s.missing)
  const choice = useOutputDevices((s) => s.choice)
  const supported = useOutputDevices((s) => s.supported)
  const sinkId = useOutputDevices((s) => s.sinkId)
  const masterGain = useLibrary((s) => s.settings.masterGain)
  const playing = useSession((s) => s.status === 'playing' || s.status === 'preparing')
  const [testing, setTesting] = useState(false)
  const [facts, setFacts] = useState<OutputFacts | null>(null)

  // What the open output reports; it opens when a screen that is about to play warms the engine up.
  useEffect(() => {
    const read = (): void => {
      const live = outputFacts()
      if (live && live.sinkId === currentSinkId()) setFacts((previous) => (previous && previous.sampleRate === live.sampleRate && previous.latencySec === live.latencySec ? previous : live))
    }
    read()
    const timer = window.setInterval(read, 1000)
    return () => window.clearInterval(timer)
  }, [sinkId])

  const test = async (): Promise<void> => {
    if (testing) return
    setTesting(true)
    try {
      // At the level the mix will have, but never silent and never startling.
      setFacts(await playTestTone(currentSinkId(), Math.min(0.5, Math.max(0.08, masterGain * 0.35))))
    } catch (error) {
      toast.error(`The test tone could not be played: ${errorMessage(error)}`)
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className={`field output-picker${compact ? ' output-picker-compact' : ''}`}>
      <label className="field-label" htmlFor={id}>
        {compact ? 'Audio output' : 'Output device'}
      </label>
      <div className="row output-picker-row">
        <OutputSelect id={id} testId="output-select" />
        <button
          type="button"
          className="btn"
          onClick={() => void test()}
          disabled={testing || playing || !supported}
          title={playing ? 'Not while a session is playing: the tone would be heard over the mix.' : 'Plays a short two-note tone, left then right, through this output.'}
          data-testid="output-test"
        >
          {testing ? <span className="spinner" /> : null} Test tone
        </button>
      </div>
      {missing && choice ? (
        <span className="field-hint output-picker-warn" role="status">
          "{choice.label}" is not connected. Sound goes to the system default until it is back.
        </span>
      ) : (
        <span className="field-hint num" data-testid="output-facts">
          {supported ? describeOutputFacts(facts) : 'This system cannot route audio to a chosen device; the system default is used.'}
        </span>
      )}
    </div>
  )
}
