/**
 * The audio output device: which ones exist, which one the human chose, and
 * which one is really in use right now.
 *
 * One setting (`Settings.audioOutput`) routes everything the app plays: the
 * mix engine and the Prepare audition register themselves as sinks and are
 * told whenever the device to use changes, whether because the human chose
 * another one or because the chosen one was unplugged or came back.
 *
 * Enumeration needs no permission prompt here: Electron has no permission
 * *check* handler installed (see src/main/window.ts), so device labels are
 * exposed to the app's own page. Measured in Electron 45 (v0.1.1 scouting):
 * `AudioContext.setSinkId` resolves in 7–38 ms on a running context with the
 * deck worklet loaded, keeps `currentTime` monotonic and never changes the
 * context's sample rate, so prepared decks stay valid across a switch.
 */
import { create } from 'zustand'
import type { AudioOutputChoice, Settings } from '@shared/types'
import { toast } from '../state/toasts'
import { reportUsage } from '../usage/report'

export interface OutputDevice {
  /** What `setSinkId` takes: '' for the system default, else the device id. */
  sinkId: string
  /** Name to show; for the default entry the device the OS currently routes it to, if known. */
  label: string
  isDefault: boolean
}

/** The part of MediaDeviceInfo this module reads. */
export type DeviceInfoLike = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>

export const SYSTEM_DEFAULT_LABEL = 'System default'

/**
 * The outputs to offer, system default first. Chromium lists the default as an
 * alias entry "Default - <device>" and, on Windows, a second alias for the
 * communications device; the first becomes "System default (<device>)" and the
 * second is dropped, since it is the same hardware as one of the real entries.
 */
export function outputsOf(infos: readonly DeviceInfoLike[]): OutputDevice[] {
  const outputs = infos.filter((info) => info.kind === 'audiooutput')
  const alias = outputs.find((info) => info.deviceId === 'default')
  const routedTo = alias?.label.replace(/^default\s*[-–:]\s*/i, '').trim()
  const devices: OutputDevice[] = [{ sinkId: '', label: routedTo ? `${SYSTEM_DEFAULT_LABEL} (${routedTo})` : SYSTEM_DEFAULT_LABEL, isDefault: true }]
  const seen = new Set<string>()
  for (const info of outputs) {
    if (info.deviceId === 'default' || info.deviceId === 'communications' || info.deviceId === '' || seen.has(info.deviceId)) continue
    seen.add(info.deviceId)
    devices.push({ sinkId: info.deviceId, label: info.label || `Output ${devices.length}`, isDefault: false })
  }
  return devices
}

export interface ResolvedSink {
  /** The sink to use now: the chosen device if it is connected, else '' (the system default). */
  sinkId: string
  /** A device is chosen but is not connected. */
  missing: boolean
  /** The chosen device was found under a new id (ids change with the profile); the setting should be rewritten to this. */
  rewrite?: AudioOutputChoice
}

/**
 * Finds the chosen device among the connected ones: by id, else by its exact
 * name (the id of a device differs between profiles and can change when the
 * profile's salt is reset; its name does not).
 */
export function resolveSink(choice: AudioOutputChoice | undefined, devices: readonly OutputDevice[]): ResolvedSink {
  if (!choice || choice.deviceId === '') return { sinkId: '', missing: false }
  const real = devices.filter((device) => !device.isDefault)
  if (real.some((device) => device.sinkId === choice.deviceId)) return { sinkId: choice.deviceId, missing: false }
  const sameName = choice.label ? real.filter((device) => device.label === choice.label) : []
  // Two identical interfaces carry the same name; guessing between them could send the mix to the wrong room.
  if (sameName.length === 1) return { sinkId: sameName[0].sinkId, missing: false, rewrite: { deviceId: sameName[0].sinkId, label: choice.label } }
  return { sinkId: '', missing: true }
}

/** What an output really runs at, read from a live AudioContext. */
export interface OutputFacts {
  sampleRate: number
  /** Seconds between scheduling a sample and hearing it, as the device reports it; 0 when it does not say. */
  latencySec: number
}

/** "48 000 Hz · 42 ms latency", for the caption under the device picker. */
export function describeOutputFacts(facts: OutputFacts | null): string {
  if (!facts) return 'The sample rate and latency are shown once the output is open.'
  const rate = `${(facts.sampleRate / 1000).toFixed(facts.sampleRate % 1000 === 0 ? 0 : 1)} kHz`
  return facts.latencySec > 0 ? `${rate} · ${Math.round(facts.latencySec * 1000)} ms output latency` : `${rate} · latency not reported by the device`
}

/**
 * Something that plays through the chosen output. `setSink` is called with
 * the sink to use from now on; it must not reject for a device that is gone
 * (fall back to the default and say so through its own channel instead).
 */
export interface OutputSink {
  setSink(sinkId: string, label: string): Promise<void>
  /** A line for whatever log the sink keeps (the session log, for the mix engine). */
  note?(message: string): void
}

interface OutputStore {
  /** Connected outputs, system default first. Empty until the first enumeration. */
  devices: OutputDevice[]
  /** What the human chose (mirrors the setting); null = system default. */
  choice: AudioOutputChoice | null
  /** The sink in use. */
  sinkId: string
  /** The chosen device is not connected; the system default is used in its place. */
  missing: boolean
  /** False where the platform cannot route audio to a chosen device at all. */
  supported: boolean
  /** True once devices have been listed at least once. */
  listed: boolean
  /** The cue output the human chose for listening on its own (Settings.cueOutput); null = none. */
  cueChoice: AudioOutputChoice | null
  /** The cue output in use: null when none is chosen or it is not connected. */
  cueSinkId: string | null
  /** A cue output is chosen but not connected. */
  cueMissing: boolean
}

export const useOutputDevices = create<OutputStore>(() => ({
  devices: [],
  choice: null,
  sinkId: '',
  missing: false,
  supported: true,
  listed: false,
  cueChoice: null,
  cueSinkId: null,
  cueMissing: false,
}))

/**
 * Where the Prepare audition plays: the cue output when one is chosen and connected, else the mix's output.
 * Pure, so the gate and the audition agree.
 */
export function auditionSinkOf(state: Pick<OutputStore, 'sinkId' | 'cueSinkId'>): string {
  return state.cueSinkId ?? state.sinkId
}

/** True when the audition has an output of its own, apart from the mix: it may then play during a set. */
export function hasSeparateCue(state: Pick<OutputStore, 'sinkId' | 'cueSinkId'>): boolean {
  return state.cueSinkId !== null && state.cueSinkId !== state.sinkId
}

/**
 * The devices that can be a cue output: every real device except the one the mix plays on. When the mix follows
 * the system default, the device the default currently routes to is the mix's too, and is left out as well.
 */
export function cueCandidates(devices: readonly OutputDevice[], mainSinkId: string): OutputDevice[] {
  const main = devices.find((device) => device.sinkId === mainSinkId)
  const routed = main?.isDefault ? main.label.slice(SYSTEM_DEFAULT_LABEL.length).trim().replace(/^\((.*)\)$/, '$1') : ''
  return devices.filter((device) => !device.isDefault && device.sinkId !== mainSinkId && (routed === '' || device.label !== routed))
}

/** The sink the Prepare audition should open on now. */
export function currentAuditionSinkId(): string {
  return auditionSinkOf(useOutputDevices.getState())
}

const sinks = new Set<OutputSink>()
/** Things that play on the audition's output (the cue, else the main one); told whenever that changes. */
const auditionSinks = new Set<OutputSink>()

/** Registers something that plays on the audition output. Returns the unregister function. */
export function registerAuditionSink(sink: OutputSink): () => void {
  auditionSinks.add(sink)
  return () => {
    auditionSinks.delete(sink)
  }
}
let started = false
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let refreshing: Promise<void> | null = null
let refreshQueued = false

/** The sink a newly created AudioContext should open on. */
export function currentSinkId(): string {
  return useOutputDevices.getState().sinkId
}

/** Name of the output in use, for a chip or a log line. */
export function currentOutputLabel(): string {
  const { devices, sinkId } = useOutputDevices.getState()
  return devices.find((device) => device.sinkId === sinkId)?.label ?? SYSTEM_DEFAULT_LABEL
}

/** Registers something that plays audio; it is told about every later change of sink. Returns the unregister function. */
export function registerOutputSink(sink: OutputSink): () => void {
  sinks.add(sink)
  return () => {
    sinks.delete(sink)
  }
}

async function applyToSinks(sinkId: string, label: string): Promise<void> {
  await Promise.all([...sinks].map((sink) => sink.setSink(sinkId, label).catch((error: unknown) => console.warn('[output] a sink refused the device', error))))
}

function noteToSinks(message: string): void {
  for (const sink of sinks) sink.note?.(message)
}

const mediaDevices = (): MediaDevices | undefined => (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined)

/**
 * The choice the last enumeration resolved, to tell "the hardware changed under the same choice" (worth a warning)
 * from "the human chose another device" (not).
 */
let resolvedChoice: AudioOutputChoice | null = null
let resolvedOnce = false

/**
 * Lists the devices and routes to the choice held in the store *when the list arrives*. It never writes the choice:
 * a choice that arrives while `enumerateDevices` is pending (the saved setting at start-up, racing a picker's mount
 * refresh) must not be overwritten by the value this run started with. That overwrite was how the saved device was
 * forgotten on every relaunch.
 */
async function refreshNow(): Promise<void> {
  const media = mediaDevices()
  let infos: DeviceInfoLike[] = []
  try {
    infos = media ? await media.enumerateDevices() : []
  } catch (error) {
    console.warn('[output] could not list the audio devices', error)
  }
  const devices = outputsOf(infos)
  const previous = useOutputDevices.getState()
  const choice = previous.choice
  const resolved = resolveSink(choice ?? undefined, devices)
  const cueChoice = previous.cueChoice
  const cue = cueChoice ? resolveSink(cueChoice, devices) : null
  const cueSinkId = cue && !cue.missing ? cue.sinkId : null
  useOutputDevices.setState({ devices, sinkId: resolved.sinkId, missing: resolved.missing, listed: true, cueSinkId, cueMissing: cue?.missing ?? false })
  if (cue?.rewrite) void window.selector.settings.set({ cueOutput: cue.rewrite }).catch(() => undefined)
  const auditionBefore = auditionSinkOf(previous)
  const auditionNow = auditionSinkOf({ sinkId: resolved.sinkId, cueSinkId })
  if (auditionNow !== auditionBefore || !previous.listed) {
    const label = devices.find((device) => device.sinkId === auditionNow)?.label ?? SYSTEM_DEFAULT_LABEL
    await Promise.all([...auditionSinks].map((sink) => sink.setSink(auditionNow, label).catch((error: unknown) => console.warn('[output] the audition refused the device', error))))
  }

  if (resolved.rewrite) {
    // Found under a new id: remember it, so the next launch matches without the detour.
    void window.selector.settings.set({ audioOutput: resolved.rewrite }).catch(() => undefined)
  }
  const sameChoice = resolvedChoice?.deviceId === choice?.deviceId || (resolvedChoice?.label !== undefined && resolvedChoice.label === choice?.label)
  const hardwareOnly = resolvedOnce && sameChoice
  resolvedChoice = choice
  resolvedOnce = true
  if (previous.listed && hardwareOnly && choice) {
    // The human did nothing; the hardware changed under the session. Say so wherever they may be looking.
    if (resolved.missing && !previous.missing) {
      const message = `Audio output "${choice.label}" was disconnected. Playing through the system default until it is back.`
      toast.error(message)
      noteToSinks(message)
      // The output chosen in Settings is gone: one failure, for usage reporting (its name goes nowhere).
      reportUsage('audio-output-lost')
    } else if (!resolved.missing && previous.missing) {
      const message = `Audio output "${choice.label}" is connected again and back in use.`
      toast.info(message)
      noteToSinks(message)
    }
  }
  if (resolved.sinkId !== previous.sinkId || !previous.listed) {
    await applyToSinks(resolved.sinkId, devices.find((device) => device.sinkId === resolved.sinkId)?.label ?? SYSTEM_DEFAULT_LABEL)
  }
}

/** Lists the devices again and re-routes if the answer changed. Calls made while one is running are folded into one more run. */
export function refreshOutputDevices(choice: AudioOutputChoice | null = useOutputDevices.getState().choice): Promise<void> {
  useOutputDevices.setState({ choice })
  if (refreshing) {
    refreshQueued = true
    return refreshing
  }
  refreshing = (async () => {
    try {
      do {
        refreshQueued = false
        await refreshNow()
      } while (refreshQueued)
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/** How long device changes are left to settle: plugging one interface in fires several events in a row. */
const DEVICE_CHANGE_SETTLE_MS = 300

/**
 * Starts following the setting and the hardware. `subscribeSettings` hands
 * over the current settings and every later change. Idempotent.
 */
export function startOutputDevices(subscribeSettings: (listener: (settings: Settings) => void) => void): void {
  if (started) return
  started = true
  useOutputDevices.setState({ supported: typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype })
  subscribeSettings((settings) => {
    const next = settings.audioOutput ?? null
    const cue = settings.cueOutput ?? null
    const current = useOutputDevices.getState()
    const sameCue = current.cueChoice?.deviceId === cue?.deviceId && current.cueChoice?.label === cue?.label
    if (current.listed && sameCue && current.choice?.deviceId === next?.deviceId && current.choice?.label === next?.label) return
    useOutputDevices.setState({ cueChoice: cue })
    void refreshOutputDevices(next)
  })
  mediaDevices()?.addEventListener('devicechange', () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refreshOutputDevices()
    }, DEVICE_CHANGE_SETTLE_MS)
  })
}

/** Chooses an output (null or the default entry = follow the system default) and saves the choice. */
export async function chooseOutputDevice(device: OutputDevice | null): Promise<void> {
  const choice: AudioOutputChoice | null = device && !device.isDefault ? { deviceId: device.sinkId, label: device.label } : null
  // Routed at once; the saved setting then arrives as a settings-changed event that changes nothing more.
  await refreshOutputDevices(choice)
  await window.selector.settings.set({ audioOutput: choice as AudioOutputChoice | undefined })
}

/**
 * Chooses the cue output (null or the entry of the mix's own output = no separate cue) and saves it.
 * Choosing the device the mix plays on would put the audition on top of the set, so it means "none".
 */
export async function chooseCueDevice(device: OutputDevice | null): Promise<void> {
  const choice: AudioOutputChoice | null = device && !device.isDefault && device.sinkId !== useOutputDevices.getState().sinkId ? { deviceId: device.sinkId, label: device.label } : null
  useOutputDevices.setState({ cueChoice: choice })
  await refreshOutputDevices()
  await window.selector.settings.set({ cueOutput: choice as AudioOutputChoice | undefined })
}

/** `AudioContextOptions.sinkId` is newer than the DOM typings this project compiles against. */
export type SinkContextOptions = AudioContextOptions & { sinkId?: string }
/** The same for `AudioContext.setSinkId` / `.sinkId`. */
export interface SinkContext {
  readonly sinkId?: string | { type: string }
  setSinkId?(sinkId: string): Promise<void>
}

/** Options for a context that opens on `sinkId` ('' = system default, which is what leaving it out means). */
export function contextOptionsFor(sinkId: string, base: AudioContextOptions = { latencyHint: 'interactive' }): SinkContextOptions {
  return sinkId ? { ...base, sinkId } : { ...base }
}

/**
 * Moves a live context to another output. Resolves false when the device
 * refused (gone, or in exclusive use by another program); the context is then
 * on the system default.
 */
export async function moveContextTo(context: AudioContext, sinkId: string): Promise<boolean> {
  const sinkable = context as unknown as SinkContext
  if (typeof sinkable.setSinkId !== 'function') return sinkId === ''
  try {
    await sinkable.setSinkId(sinkId)
    return true
  } catch (error) {
    console.warn(`[output] the output device could not be opened: ${error instanceof Error ? error.message : String(error)}`)
    if (sinkId !== '') await sinkable.setSinkId('').catch(() => undefined)
    return false
  }
}

/** The sink a context reports: '' for the system default. */
export function sinkIdOf(context: AudioContext): string {
  const id = (context as unknown as SinkContext).sinkId
  return typeof id === 'string' ? id : ''
}

export function factsOf(context: AudioContext): OutputFacts {
  return { sampleRate: context.sampleRate, latencySec: (context.outputLatency || 0) + (context.baseLatency || 0) }
}

const TEST_TONE_SEC = 0.6

/**
 * Plays a short two-note blip through `sinkId` on a context of its own, so it
 * works before any session exists and never touches a running mix. Resolves
 * to what the device reported while it played.
 */
export async function playTestTone(sinkId: string, gain = 0.25): Promise<OutputFacts> {
  let context: AudioContext
  try {
    context = new AudioContext(contextOptionsFor(sinkId))
  } catch (error) {
    throw new Error(`The output could not be opened: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    if (context.state !== 'running') await context.resume()
    const start = context.currentTime + 0.05
    const out = new GainNode(context, { gain: 0 })
    out.connect(context.destination)
    // Two notes a fifth apart, left then both: enough to tell which speakers it comes from and that stereo is wired.
    const notes: { hz: number; at: number; pan: number }[] = [
      { hz: 440, at: 0, pan: -0.6 },
      { hz: 660, at: TEST_TONE_SEC / 2, pan: 0.6 },
    ]
    for (const note of notes) {
      const osc = new OscillatorNode(context, { type: 'sine', frequency: note.hz })
      const pan = new StereoPannerNode(context, { pan: note.pan })
      osc.connect(pan).connect(out)
      osc.start(start + note.at)
      osc.stop(start + note.at + TEST_TONE_SEC / 2)
    }
    const level = Math.min(1, Math.max(0, gain))
    out.gain.setValueAtTime(0, start)
    out.gain.linearRampToValueAtTime(level, start + 0.01)
    out.gain.setValueAtTime(level, start + TEST_TONE_SEC - 0.05)
    out.gain.linearRampToValueAtTime(0, start + TEST_TONE_SEC)
    await new Promise((resolve) => setTimeout(resolve, (TEST_TONE_SEC + 0.15) * 1000))
    return factsOf(context)
  } finally {
    void context.close().catch(() => undefined)
  }
}
