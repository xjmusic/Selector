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
