import { describe, expect, it } from 'vitest'
import { BufferBin, buffersToDiscard, type BinWorker } from './discard'

const MB = 1024 * 1024

class FakeBin implements BinWorker {
  static created: FakeBin[] = []
  onmessage: ((event: { data: { id: number } }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  received: Array<{ id: number; transfer: Transferable[] }> = []
  terminated = false
  constructor() {
    FakeBin.created.push(this)
  }
  postMessage(message: { id: number }, transfer: Transferable[]): void {
    this.received.push({ id: message.id, transfer })
  }
  terminate(): void {
    this.terminated = true
  }
  confirm(index = this.received.length - 1): void {
    this.onmessage?.({ data: { id: this.received[index].id } })
  }
}

const setup = (): BufferBin => {
  FakeBin.created = []
  return new BufferBin(() => new FakeBin())
}

describe('buffersToDiscard', () => {
  it('finds each large buffer once, behind views or bare', () => {
    const big = new ArrayBuffer(2 * MB)
    const other = new ArrayBuffer(MB)
    expect(buffersToDiscard([new Float32Array(big, 0, 16), new Float32Array(big, 64, 16), other, null, undefined])).toEqual([big, other])
  })

  it('leaves small buffers to the collector and skips what cannot be transferred', () => {
    expect(buffersToDiscard([new Float32Array(1024)])).toEqual([])
    expect(buffersToDiscard([new SharedArrayBuffer(2 * MB)])).toEqual([])
    const detached = new ArrayBuffer(2 * MB)
    structuredClone(detached, { transfer: [detached] })
    expect(buffersToDiscard([detached])).toEqual([])
  })
})

describe('BufferBin', () => {
  it('hands the buffers to a worker and ends it once they have arrived', () => {
    const bin = setup()
    const left = new Float32Array(MB)
    const right = new Float32Array(MB)
    bin.discard([left, right])
    const worker = FakeBin.created[0]
    expect(worker.received[0].transfer).toEqual([left.buffer, right.buffer])
    expect(worker.terminated).toBe(false)
    worker.confirm()
    expect(worker.terminated).toBe(true)
    // Its successor is already up, so the next buffers do not wait for a worker to start.
    expect(FakeBin.created).toHaveLength(2)
    expect(FakeBin.created[1].terminated).toBe(false)
  })

  it('waits for everything in flight before ending the worker, then starts a new one', () => {
    const bin = setup()
    bin.discard([new ArrayBuffer(2 * MB)])
    bin.discard([new ArrayBuffer(2 * MB)])
    const worker = FakeBin.created[0]
    expect(FakeBin.created).toHaveLength(1)
    worker.confirm(0)
    expect(worker.terminated).toBe(false)
    worker.confirm(1)
    expect(worker.terminated).toBe(true)
    const big = new ArrayBuffer(2 * MB)
    bin.discard([big])
    expect(FakeBin.created).toHaveLength(2)
    expect(FakeBin.created[1].received[0].transfer).toEqual([big])
  })

  it('starts no worker for nothing', () => {
    const bin = setup()
    bin.discard([new Float32Array(8), null])
    expect(FakeBin.created).toHaveLength(0)
  })

  it('gives up quietly when the worker cannot start, and never throws', () => {
    const bin = setup()
    bin.discard([new ArrayBuffer(2 * MB)])
    FakeBin.created[0].onerror?.(new Error('blocked'))
    expect(FakeBin.created[0].terminated).toBe(true)
    bin.discard([new ArrayBuffer(2 * MB)])
    expect(FakeBin.created).toHaveLength(1)

    const failing = new BufferBin(() => {
      throw new Error('no workers')
    })
    expect(() => failing.discard([new ArrayBuffer(2 * MB)])).not.toThrow()
  })
})
