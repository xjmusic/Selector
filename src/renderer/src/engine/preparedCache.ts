/**
 * What the engine keeps of the audio it has prepared, as pure decisions.
 *
 * A prepared record is its stretched audio: about 2.9 MB per second of music
 * at 48 kHz stereo, so seven minutes is some 160 MB. Keeping them makes a
 * reroll back to a record instant; keeping too many is what took the renderer
 * to 929 MB in a session with rerolls over long files (v0.1.1 audit). Entries
 * are listed least recently used first; the ones a play is waiting for are
 * never dropped, whatever the limits say.
 */

export interface CacheEntry {
  key: string
  bytes: number
}

/**
 * Spares (entries no play is waiting for) to drop so that at most `keep` of
 * them remain, the most recently used ones.
 */
export function sparesToDrop(keys: readonly string[], inUse: ReadonlySet<string>, keep: number): string[] {
  const spares = keys.filter((key) => !inUse.has(key))
  return spares.slice(0, Math.max(0, spares.length - Math.max(0, keep)))
}

/** Entries to drop, oldest first, until the cache is within both limits or only entries in use are left. */
export function entriesToEvict(entries: readonly CacheEntry[], inUse: ReadonlySet<string>, limits: { maxEntries: number; maxBytes: number }): string[] {
  let count = entries.length
  let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  const evict: string[] = []
  for (const entry of entries) {
    if (count <= limits.maxEntries && bytes <= limits.maxBytes) break
    if (inUse.has(entry.key)) continue
    evict.push(entry.key)
    count -= 1
    bytes -= entry.bytes
  }
  return evict
}
