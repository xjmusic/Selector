import { create } from 'zustand'

export type ToastKind = 'info' | 'success' | 'error'

export interface Toast {
  id: number
  kind: ToastKind
  message: string
  /** When it was shown (performance.now()). */
  at: number
}

interface ToastsState {
  toasts: Toast[]
  push(kind: ToastKind, message: string): number
  dismiss(id: number): void
  /** Dismisses every toast shown before `at` (performance.now()); errors stay, they may still need reading. */
  dismissBefore(at: number): void
}

const LIFETIME_MS: Record<ToastKind, number> = { info: 5000, success: 4000, error: 9000 }
/** Older toasts are dropped so a burst of failures cannot cover the screen. */
const MAX_VISIBLE = 5

let nextId = 1

export const useToasts = create<ToastsState>((set, get) => ({
  toasts: [],
  push(kind, message) {
    const id = nextId++
    set((state) => ({ toasts: [...state.toasts, { id, kind, message, at: performance.now() }].slice(-MAX_VISIBLE) }))
    setTimeout(() => get().dismiss(id), LIFETIME_MS[kind])
    return id
  },
  dismiss(id) {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
  },
  dismissBefore(at) {
    set((state) => (state.toasts.some((t) => t.at < at && t.kind !== 'error') ? { toasts: state.toasts.filter((t) => t.at >= at || t.kind === 'error') } : state))
  },
}))

/** Electron prefixes rejected invokes with "Error invoking remote method '…': Error: "; strip it for humans. */
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error'
  return raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '') || 'Unknown error'
}

export const toast = {
  info: (message: string): number => useToasts.getState().push('info', message),
  success: (message: string): number => useToasts.getState().push('success', message),
  error: (message: string): number => useToasts.getState().push('error', message),
}

/**
 * Runs a bridge call and turns a rejection into an error toast instead of an
 * unhandled rejection. Resolves to undefined when the call failed.
 */
export async function attempt<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run()
  } catch (error) {
    toast.error(`${what}: ${errorMessage(error)}`)
    return undefined
  }
}
