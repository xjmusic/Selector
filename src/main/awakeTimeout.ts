/**
 * A time-out that counts only the time this process was running, not time it stood still.
 *
 * Why (issue #16, step 9): a decode helper that does not report ready within 15 s is given up as unavailable, and its
 * record is then decoded in the app window, which is what the helper exists to avoid (on the nightly macOS runner that
 * put a 1.4 GB spike in the renderer). There, the main process stood still for 15 s (no memory sample was answered),
 * and a plain `setTimeout` comes due during such a stall and runs, on waking, before the helper's own "ready" message
 * waiting behind it. Ticking instead, and counting each tick as at most two tick lengths, gives a helper that was
 * kept waiting by the stall the time it would have had.
 */
export interface AwakeTimeoutOptions {
  tickMs?: number
  now?: () => number
}

/** Calls `onTimeout` after `ms` of awake time; returns a function that cancels it. */
export function awakeTimeout(ms: number, onTimeout: () => void, options: AwakeTimeoutOptions = {}): () => void {
  const tickMs = options.tickMs ?? 250
  const now = options.now ?? Date.now
  let awake = 0
  let last = now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = (): void => {
    const at = now()
    // A tick that came much later than asked means the process was stalled: count it as a late tick, not the stall.
    awake += Math.min(Math.max(0, at - last), 2 * tickMs)
    last = at
    if (awake >= ms) {
      timer = undefined
      onTimeout()
    } else timer = setTimeout(tick, Math.min(tickMs, ms - awake))
  }
  timer = setTimeout(tick, Math.min(tickMs, ms))
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
}
