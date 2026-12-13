/**
 * Coach-mark targets that are not DOM elements: things drawn inside the
 * Perform timeline canvas (the JOIN line, the low swap, the lock-in tag, a fade
 * handle). The component that draws them registers a function giving their
 * rectangle in client coordinates from the layout it has already computed for
 * its own paint, so asking costs no extra layout pass.
 */
import type { VirtualAnchorId } from './model'

export interface ClientRect {
  x: number
  y: number
  w: number
  h: number
}

type Provider = (id: VirtualAnchorId) => ClientRect | null

let provider: Provider | null = null

/** Returns the function that removes the registration (only if it is still the current one). */
export function registerVirtualAnchors(next: Provider): () => void {
  provider = next
  return () => {
    if (provider === next) provider = null
  }
}

/** The anchor's rectangle now, or null when nothing has drawn it (another screen, off the visible part of the timeline). */
export function virtualAnchorRect(id: VirtualAnchorId): ClientRect | null {
  return provider?.(id) ?? null
}
