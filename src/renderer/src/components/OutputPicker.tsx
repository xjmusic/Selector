import { useEffect, useId, useState } from 'react'
import {
  chooseCueDevice,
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

/** Value of the "no cue output" option. */
const NO_CUE = '\u0000none'

/**
 * A second output for listening on its own: Prepare's audition plays there,
 * so a record can be checked in headphones while the set plays on the main
 * output. Only devices other than the mix's own are offered.
 */
export function CueOutputPicker() {
  const id = useId()
  const devices = useOutputDevices((s) => s.devices)
  const sinkId = useOutputDevices((s) => s.sinkId)
  const cueChoice = useOutputDevices((s) => s.cueChoice)
  const cueSinkId = useOutputDevices((s) => s.cueSinkId)
  const cueMissing = useOutputDevices((s) => s.cueMissing)
  const supported = useOutputDevices((s) => s.supported)
  const others = devices.filter((device) => !device.isDefault && device.sinkId !== sinkId)
  const choose = (value: string): void => {
    if (value === MISSING) return
    const device = value === NO_CUE ? null : (others.find((d) => d.sinkId === value) ?? null)
    void attempt('Could not change the cue output', () => chooseCueDevice(device))
  }
  return (
    <div className="field output-picker">
      <label className="field-label" htmlFor={id}>
        Cue output (Prepare)
      </label>
      <select
        id={id}
        className="select"
        value={cueMissing ? MISSING : (cueSinkId ?? NO_CUE)}
        disabled={!supported || (others.length === 0 && !cueChoice)}
        onChange={(event) => choose(event.target.value)}
        onFocus={() => void refreshOutputDevices()}
        data-testid="cue-output-select"
      >
        <option value={NO_CUE}>None: Prepare plays on the output above</option>
        {cueMissing && cueChoice && <option value={MISSING}>{cueChoice.label} (disconnected)</option>}
        {others.map((device) => (
          <option key={device.sinkId} value={device.sinkId}>
            {device.label}
          </option>
        ))}
      </select>
      <span className="field-hint">
        {others.length === 0 && !cueChoice
          ? 'Only one output is connected. Plug in headphones on a second sound card to check records during a set.'
          : cueMissing
            ? `"${cueChoice?.label ?? 'The cue output'}" is not connected: Prepare is silent during a set until it is back.`
            : 'With a cue output, Prepare plays there — also while a set is playing on the output above — so you can check the next record by ear without the floor hearing it.'}
      </span>
    </div>
  )
}
