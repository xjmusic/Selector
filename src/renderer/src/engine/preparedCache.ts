/**
 * What the engine keeps of the audio it has prepared, as pure decisions.
 *
 * A prepared record is its stretched audio, Float32 stereo at the context rate: 0.384 MB per second of music at
 * 48 kHz (23 MB a minute), so seven minutes is some 160 MB and the ten minutes of step 1's reference crate, from
 * the Preprime Break to the end of the audio, 193–199 MB. Keeping them makes a reroll back to a record instant;
 * keeping too many is what took the renderer to 929 MB in a session with rerolls over long files (v0.1.1 audit).
 * Entries are listed least recently used first; the ones a play is waiting for are never dropped.
 *
 * How many may be kept is no longer a count and a byte cap of its own: the audio-memory ledger (memoryBudget.ts)
 * decides, against everything else the renderer holds. Spares are kept only while there is room for them, never
 * on the low tier, and are the first thing let go when a preparation needs room.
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

/**
 * Spares to drop, least recently used first, until at least `bytes` are freed (or there are no spares left).
 * Entries a play is waiting for are never among them, however much room is wanted.
 */
export function sparesToEvict(entries: readonly CacheEntry[], inUse: ReadonlySet<string>, bytes: number): string[] {
  const evict: string[] = []
  let freed = 0
  for (const entry of entries) {
    if (!(freed < bytes)) break
    if (inUse.has(entry.key)) continue
    evict.push(entry.key)
    freed += entry.bytes
  }
  return evict
}
