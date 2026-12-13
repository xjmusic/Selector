/**
 * Undo / redo over immutable snapshots. A gesture that produces many
 * intermediate states (dragging a label, holding a nudge key) passes the same
 * `key` for each of them and ends up as a single step.
 */
export interface History<T> {
  past: T[]
  present: T
  future: T[]
  /** Key and time of the commit that produced `present`, for coalescing. */
  lastKey?: string
  lastAt?: number
}

export interface CommitOptions {
  /** Commits sharing a key replace each other instead of stacking. */
  key?: string
  /** Same-key commits further apart than this start a new step. Omit for "however long the gesture lasts". */
  windowMs?: number
  now?: number
  limit?: number
}

export const HISTORY_LIMIT = 200

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] }
}

export function commit<T>(history: History<T>, next: T, options: CommitOptions = {}): History<T> {
  if (next === history.present) return history
  const now = options.now ?? Date.now()
  const coalesce =
    options.key !== undefined &&
    options.key === history.lastKey &&
    history.past.length > 0 &&
    (options.windowMs === undefined || now - (history.lastAt ?? 0) <= options.windowMs)
  if (coalesce) {
    // The step being extended started from past's last entry; if the gesture returns there, the step vanishes.
    if (next === history.past[history.past.length - 1]) {
      return { past: history.past.slice(0, -1), present: next, future: [] }
    }
    return { past: history.past, present: next, future: [], lastKey: options.key, lastAt: now }
  }
  const limit = options.limit ?? HISTORY_LIMIT
  const past = [...history.past, history.present].slice(-limit)
  const result: History<T> = { past, present: next, future: [] }
  if (options.key !== undefined) {
    result.lastKey = options.key
    result.lastAt = now
  }
  return result
}

/** Replaces the present without creating a step (for changes that are not the human's edits). */
export function replacePresent<T>(history: History<T>, present: T): History<T> {
  if (present === history.present) return history
  return { past: history.past, present, future: history.future }
}

export const canUndo = <T>(history: History<T>): boolean => history.past.length > 0
export const canRedo = <T>(history: History<T>): boolean => history.future.length > 0

export function undo<T>(history: History<T>): History<T> {
  if (!canUndo(history)) return history
  const previous = history.past[history.past.length - 1]
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redo<T>(history: History<T>): History<T> {
  if (!canRedo(history)) return history
  const [next, ...future] = history.future
  return { past: [...history.past, history.present], present: next, future }
}
