/**
 * Giving memory back at once.
 *
 * A decoded seven-minute record is about 160 MB, and so is its stretched
 * version. JavaScript cannot free an ArrayBuffer; it can only stop referring
 * to it and wait for the garbage collector, which in this app took 5 to 20
 * seconds to get to buffers of that size (measured in the built app). During
 * a preparation several of them are dropped within a second, so the process
 * grew by up to 1.1 GB per prepared record before any of it was returned.
 *
 * What does free memory immediately is the end of a worker: everything it
 * owns goes with it. So a buffer that is finished with is transferred to a
 * worker that does nothing, and the worker is ended as soon as it confirms
 * the buffers have arrived (measured: 160 MB back within the same second,
 * including for the channel data of a decoded AudioBuffer).
 *
 * Only for buffers nobody else will read: transferring detaches them.
 */

/** The part of Worker this module uses, so tests can stand in for it. */
export interface BinWorker {
  postMessage(message: { id: number }, transfer: Transferable[]): void
  terminate(): void
  onmessage: ((event: { data: { id: number } }) => void) | null
  onerror: ((event: unknown) => void) | null
}

/** Buffers worth a round trip; smaller ones cost the collector nothing. */
export const DISCARD_MIN_BYTES = 1024 * 1024

/**
 * The distinct, still attached, plain ArrayBuffers behind `sources`, large
 * enough to be worth freeing by hand.
 */
export function buffersToDiscard(sources: ReadonlyArray<ArrayBufferLike | ArrayBufferView | null | undefined>, minBytes = DISCARD_MIN_BYTES): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>()
  for (const source of sources) {
    if (!source) continue
    const buffer = ArrayBuffer.isView(source) ? source.buffer : source
    // A SharedArrayBuffer cannot be transferred, and a detached buffer (length 0) is already gone.
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < minBytes) continue
    found.add(buffer)
  }
  return [...found]
}

export class BufferBin {
  private worker: BinWorker | null = null
  /** Messages sent to the current worker that it has not confirmed yet. */
  private readonly outstanding = new Set<number>()
  private nextId = 1
  private broken = false

  constructor(private readonly createWorker: () => BinWorker) {}

  /** Frees the buffers behind `sources` now. They are unusable afterwards. Never throws. */
  discard(sources: ReadonlyArray<ArrayBufferLike | ArrayBufferView | null | undefined>): void {
    if (this.broken) return
    const buffers = buffersToDiscard(sources)
    if (buffers.length === 0) return
    try {
      const worker = this.ensureWorker()
      const id = this.nextId++
      this.outstanding.add(id)
      worker.postMessage({ id }, buffers)
    } catch {
      // No workers here, or a buffer that cannot be transferred: the collector will get to it, as before.
      this.end()
    }
  }

  private ensureWorker(): BinWorker {
    if (this.worker) return this.worker
    const worker = this.createWorker()
    worker.onmessage = (event) => {
      if (this.worker !== worker) return
      this.outstanding.delete(event.data.id)
      // Ended only once everything sent has arrived: a buffer still in flight would not go with the worker.
      if (this.outstanding.size > 0) return
      this.end()
      // The next one is started now: a worker takes some 100 ms to come up, and the buffers handed to it sit in
      // memory for that long, which is exactly when the next step of a preparation allocates its own.
      try {
        this.ensureWorker()
      } catch {
        this.broken = true
      }
    }
    worker.onerror = () => {
      if (this.worker !== worker) return
      // It could not start; do not try again for every buffer.
      this.broken = true
      this.end()
    }
    this.worker = worker
    return worker
  }

  private end(): void {
    const worker = this.worker
    this.worker = null
    this.outstanding.clear()
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    try {
      worker.terminate()
    } catch {
      /* already gone */
    }
  }
}

let bin: BufferBin | null = null

/**
 * Frees the buffers behind `sources` at once (see the top of this file).
 * They are detached: only pass what nothing will read again. Where there are
 * no workers (the unit tests) this does nothing.
 */
export function discardBuffers(sources: ReadonlyArray<ArrayBufferLike | ArrayBufferView | null | undefined>): void {
  if (typeof Worker === 'undefined') return
  if (!bin) bin = new BufferBin(() => new Worker(new URL('./discard.worker.ts', import.meta.url), { type: 'module', name: 'selector-discard' }) as unknown as BinWorker)
  bin.discard(sources)
}
