/**
 * Cutting the span a deck can be heard in out of decoded audio that the
 * caller owns outright (the deck worker, which was handed the whole decoded
 * record), and letting go of the rest before the stretch starts (issue #16).
 */

/**
 * Up to this share of the arrays outside the span is kept as part of a view rather than copied away: a decoded
 * window is the span plus 0.05 s either side (`decodeWindowFor`), well under 1% of any span a deck plays; a whole
 * record has minutes outside it.
 */
const VIEW_SLACK_SHARE = 0.01

/**
 * The frames `[start, end)` of a record of `frames` frames at `sampleRate` that the seconds `[fromSec, toSec)` cover:
 * from the frame `fromSec` falls in (never before 0) to the first frame at or after `toSec` (never past the audio, never
 * before the start). `toSec` Infinity means the end of the audio.
 *
 * The one place this arithmetic lives: `stretchSpan` (the span a deck stretches) and the deck worker's windowed decode
 * (the frames it reads) both use it, so a window decoded on its own is exactly the span, to the frame.
 */
export function frameSpan(fromSec: number, toSec: number, sampleRate: number, frames = Number.POSITIVE_INFINITY): { start: number; end: number } {
  const start = Math.max(0, Math.floor(fromSec * sampleRate))
  return { start, end: Math.max(start, Math.min(frames, Math.ceil(toSec * sampleRate))) }
}

/** Gives the buffers behind a cut-out span back; they are detached afterwards. */
export type ReleaseBuffers = (buffers: ArrayBuffer[]) => void

/**
 * The span of `channels` (`frames` frames from `skipFrames` on) as arrays of
 * their own, for a stretcher that owns `channels` and nothing else refers to.
 *
 * When the span is the whole of them they are used as they are. Otherwise the
 * span is copied out and the buffers behind `channels` go to `release`, so the
 * decoded intro before the Preprime Break and the outro after the window end
 * are not held through the whole stretch. The copy does not raise the peak:
 * the whole record and the span side by side for a moment cost less than the
 * whole record under the stretch's own working memory (its mono mix, about
 * half the span, and its output, about the span), which is what a view held.
 *
 * `release` must free for real. In the deck worker that means handing the
 * buffers to the page, which frees them through its buffer bin (discard.ts).
 * Detaching them in the worker with `ArrayBuffer.prototype.transfer(0)` (the
 * default here, which does free at once in Node) did not, in the built app:
 * with it an AIFF or WAV preparation added a median 465 MB, against 385 MB
 * before this change and 296–328 MB with the bin (15-minute verify:memory
 * runs, #16 step 3), so the memory evidently stayed held until the worker
 * ended and the copy only added to the peak.
 *
 * Only for arrays nobody else reads: `channels` are unusable afterwards.
 */
export function takeSpan(channels: readonly Float32Array[], skipFrames: number, frames?: number, release: ReleaseBuffers = detachAll): Float32Array[] {
  const length = channels.length > 0 ? Math.min(...channels.map((channel) => channel.length)) : 0
  // Whole frames only, and a value that is not a number (a job built from a bad grid) never silently empties the
  // deck: NaN means no skip, or to the end of the audio. Infinity as `frames` also means to the end.
  const start = Number.isNaN(skipFrames) ? 0 : Math.min(Math.max(0, Math.floor(skipFrames)), length)
  const end = frames === undefined || Number.isNaN(frames) ? length : Math.min(length, start + Math.max(0, Math.floor(frames)))
  if (start === 0 && end === length && channels.every((channel) => channel.length === length)) return [...channels]
  // Audio decoded for the window alone (the streaming decoder, #16 step 5) is the span and a few frames more: a copy
  // would hold the span twice for nothing, while a view holds only those few frames too long.
  if (end > start && length - (end - start) <= length * VIEW_SLACK_SHARE) return channels.map((channel) => channel.subarray(start, end))
  const span = channels.map((channel) => channel.slice(start, end))
  // Every channel is copied before any buffer goes: two channels may share one.
  const buffers = [...new Set(channels.map((channel) => channel.buffer))].filter(
    (buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer && buffer.byteLength > 0,
  )
  if (buffers.length > 0) release(buffers)
  return span
}

/** Detaches the buffers (ES2024 `transfer`), which frees them at once where the runtime owns them alone; otherwise the collector will. */
function detachAll(buffers: ArrayBuffer[]): void {
  for (const buffer of buffers) {
    const transfer = (buffer as { transfer?: (length?: number) => ArrayBuffer }).transfer
    if (typeof transfer !== 'function') continue
    try {
      transfer.call(buffer, 0)
    } catch {
      // A buffer that cannot be detached is left to the collector.
    }
  }
}
