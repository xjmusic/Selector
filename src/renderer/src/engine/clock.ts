/**
 * The master clock: master beat 0 is pinned to one context time, and every
 * other time is derived from it (README 9a: one tempo for the whole session).
 */
export interface MixClock {
  readonly targetBpm: number
  /** Context time (seconds) of master beat 0. */
  readonly startTime: number
  contextTimeOf(masterBeat: number): number
  masterBeatAt(contextTime: number): number
}

export function createClock(targetBpm: number, startTime: number): MixClock {
  if (!(targetBpm > 0) || !Number.isFinite(targetBpm)) throw new Error(`Invalid target tempo: ${targetBpm} BPM.`)
  const secPerBeat = 60 / targetBpm
  return {
    targetBpm,
    startTime,
    contextTimeOf: (masterBeat) => startTime + masterBeat * secPerBeat,
    masterBeatAt: (contextTime) => (contextTime - startTime) / secPerBeat,
  }
}

// --- where "now" comes from ---------------------------------------------------------

/**
 * What the engine does when the AudioContext's own clock does not advance,
 * which is what a machine without an audio output device looks like:
 *
 * - `none`: nothing; the app proper. A session without an output is not a
 *   session, and pretending otherwise would hide the problem from the human.
 * - `simulate`: the automated smoke test. Probe the clock at every start and,
 *   if it stands still, run on a simulated clock (see `simulatedTime`).
 * - `force`: the smoke test with SELECTOR_SMOKE_NO_AUDIO=1. The context is
 *   never resumed, so every machine takes the simulated path, device or not.
 */
export type ClockFallback = 'none' | 'simulate' | 'force'

/** The fallback for this run, from what the main process says about how the app was launched. */
export function clockFallbackOf(info: { smoke: boolean; smokeNoAudio: boolean } | null | undefined): ClockFallback {
  if (!info?.smoke) return 'none'
  return info.smokeNoAudio ? 'force' : 'simulate'
}

/** A reading of "now" in the context's timebase (seconds). */
export interface TimeSource {
  now(): number
  /** True for the stand-in clock: nothing is rendered, so nothing sounds and no meter moves. */
  readonly simulated: boolean
}

/**
 * A stand-in for a context clock that stands still: it starts at `origin`
 * (the frozen context time, so everything already scheduled keeps its meaning)
 * and advances with the wall clock. Good for everything that is derived from
 * the master clock (positions, planned gains, when a deck starts and ends),
 * and for nothing that needs rendered audio.
 */
export function simulatedTime(origin: number, wallNowMs: () => number = () => performance.now()): TimeSource {
  const startedAt = wallNowMs()
  return { simulated: true, now: () => origin + Math.max(0, wallNowMs() - startedAt) / 1000 }
}

export interface ClockProbeOptions {
  /** How long to wait for the clock to move before deciding that it does not. */
  timeoutMs?: number
  stepMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** A running context moves within one render quantum of being resumed; this leaves room for a slow device to open. */
export const CLOCK_PROBE_TIMEOUT_MS = 800

/**
 * Whether a clock advances: resolves true as soon as `read` returns more than
 * it did at the first call, false if it has not by the timeout. Costs a
 * machine with a working output a few milliseconds.
 */
export async function clockAdvances(read: () => number, options: ClockProbeOptions = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? CLOCK_PROBE_TIMEOUT_MS
  const stepMs = options.stepMs ?? 10
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const first = read()
  for (let waited = 0; waited < timeoutMs; waited += stepMs) {
    await sleep(stepMs)
    if (read() > first) return true
  }
  return false
}
