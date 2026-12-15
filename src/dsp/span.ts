/**
 * Cutting the span a deck can be heard in out of decoded audio that the
 * caller owns outright (the deck worker, which was handed the whole decoded
 * record), and giving the rest back to the system at once (issue #16).
 */

/**
 * The span of `channels` (`frames` frames from `skipFrames` on) as arrays of
 * their own, for a stretcher that owns `channels` and nothing else refers to.
 *
 * When the span is the whole of them they are used as they are. Otherwise the
 * span is copied out and the buffers behind `channels` are freed on the spot
 * (`ArrayBuffer.prototype.transfer(0)` gives their memory back at once, with
 * no wait for the collector), so the decoded intro before the Preprime Break
 * and the outro after the window end are not held through the whole stretch.
 * The copy does not raise the peak: holding the whole record and the span for
 * a moment costs less than holding the whole record under the stretch's own
 * working memory (its mono mix, about half the span, and its output, about the
 * span), which is what a view did. The stretcher's peak drops by the smaller
 * of half the span and the part left out: some 70 MB for a 10-minute record
 * cut to its window (Float32, 44.1 kHz stereo), arithmetic, not measured alone.
 *
 * Only for arrays nobody else reads: `channels` are unusable afterwards.
 */
export function takeSpan(channels: readonly Float32Array[], skipFrames: number, frames?: number): Float32Array[] {
  const length = channels.length > 0 ? Math.min(...channels.map((channel) => channel.length)) : 0
  const start = Math.min(Math.max(0, skipFrames), length)
  const end = frames === undefined ? length : Math.min(length, start + Math.max(0, frames))
  if (start === 0 && end === length && channels.every((channel) => channel.length === length)) return [...channels]
  const span = channels.map((channel) => channel.slice(start, end))
  for (const buffer of new Set(channels.map((channel) => channel.buffer))) freeNow(buffer)
  return span
}

/** Gives an ArrayBuffer's memory back now, where the runtime can (ES2024 `transfer`); otherwise the collector will. */
function freeNow(buffer: ArrayBufferLike): void {
  const transfer = (buffer as { transfer?: (length?: number) => ArrayBuffer }).transfer
  if (typeof transfer !== 'function' || (buffer as { detached?: boolean }).detached === true) return
  try {
    transfer.call(buffer, 0)
  } catch {
    // A buffer that cannot be detached (a SharedArrayBuffer, or one the platform pins) is left to the collector.
  }
}
