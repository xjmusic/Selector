import { describe, expect, it } from 'vitest'
import { DspClient, isDspCancelled, type WorkerLike } from './dspClient'
import type { DspRequest, DspResponse } from './dspProtocol'

class FakeWorker implements WorkerLike {
  static created: FakeWorker[] = []
  onmessage: ((event: { data: DspResponse }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  onmessageerror: ((event: unknown) => void) | null = null
  received: DspRequest[] = []
  transfers: Transferable[][] = []
  terminated = false
  constructor() {
    FakeWorker.created.push(this)
  }
  postMessage(message: DspRequest, transfer: Transferable[]): void {
    this.received.push(message)
    this.transfers.push(transfer)
  }
  terminate(): void {
    this.terminated = true
  }
  reply(response: DspResponse): void {
    this.onmessage?.({ data: response })
  }
}

function setup(): { client: DspClient; worker: () => FakeWorker } {
  FakeWorker.created = []
  const client = new DspClient(() => new FakeWorker())
  return { client, worker: () => FakeWorker.created[FakeWorker.created.length - 1] }
}

const clip = (): Float32Array[] => [new Float32Array(8), new Float32Array(8)]
const settled = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('DspClient', () => {
  it('runs jobs one at a time, first in first out', async () => {
    const { client, worker } = setup()
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 })
    const second = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 0.9 })
    expect(client.pending).toBe(2)
    expect(worker().received).toHaveLength(1)
    expect(worker().transfers[0]).toHaveLength(2)

    const out = [new Float32Array(3)]
    worker().reply({ id: worker().received[0].id, type: 'result', result: out })
    await expect(first).resolves.toBe(out)
    expect(worker().received).toHaveLength(2)
    expect((worker().received[1].job as { ratio: number }).ratio).toBe(0.9)
    worker().reply({ id: worker().received[1].id, type: 'result', result: out })
    await expect(second).resolves.toBe(out)
    expect(client.pending).toBe(0)
    expect(FakeWorker.created).toHaveLength(1)
  })

  it('reports progress of the running job only', () => {
    const { client, worker } = setup()
    const seen: number[] = []
    void client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 }, { onProgress: (f) => seen.push(f) })
    const id = worker().received[0].id
    worker().reply({ id, type: 'progress', fraction: 0.5 })
    worker().reply({ id: id + 99, type: 'progress', fraction: 0.9 })
    expect(seen).toEqual([0.5])
  })

  it('cancels a queued job without disturbing the running one', async () => {
    const { client, worker } = setup()
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 })
    const abort = new AbortController()
    const second = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 0.9 }, { signal: abort.signal })
    abort.abort()
    await expect(second).rejects.toSatisfy(isDspCancelled)
    expect(worker().terminated).toBe(false)
    worker().reply({ id: worker().received[0].id, type: 'result', result: [] })
    await expect(first).resolves.toEqual([])
    expect(worker().received).toHaveLength(1)
  })

  it('cancels a running job by replacing the worker, then carries on with the queue', async () => {
    const { client, worker } = setup()
    const abort = new AbortController()
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 }, { signal: abort.signal })
    const second = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 0.9 })
    const original = worker()
    abort.abort()
    await expect(first).rejects.toSatisfy(isDspCancelled)
    expect(original.terminated).toBe(true)
    expect(FakeWorker.created).toHaveLength(2)
    expect(worker().received).toHaveLength(1)
    worker().reply({ id: worker().received[0].id, type: 'result', result: [] })
    await expect(second).resolves.toEqual([])
  })

  it('rejects at once when the signal is already aborted', async () => {
    const { client } = setup()
    const abort = new AbortController()
    abort.abort()
    await expect(client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1 }, { signal: abort.signal })).rejects.toSatisfy(isDspCancelled)
    expect(FakeWorker.created).toHaveLength(0)
  })

  it('restarts the worker after a crash and keeps serving', async () => {
    const { client, worker } = setup()
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 })
    const second = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 0.9 })
    const crashed = worker()
    crashed.onerror?.({ message: 'out of memory' })
    await expect(first).rejects.toThrow(/crashed: out of memory/)
    expect(crashed.terminated).toBe(true)
    expect(FakeWorker.created).toHaveLength(2)
    worker().reply({ id: worker().received[0].id, type: 'result', result: [] })
    await expect(second).resolves.toEqual([])
  })

  it('passes job errors through without restarting the worker', async () => {
    const { client, worker } = setup()
    const job = client.synth({ bpm: -1, bars: 8, keyTonic: 0, mode: 'minor', seed: 1 })
    worker().reply({ id: worker().received[0].id, type: 'error', message: 'bpm must be positive' })
    await expect(job).rejects.toThrow('bpm must be positive')
    await settled()
    expect(worker().terminated).toBe(false)
  })

  it('does not transfer analysis input, which the caller may still own', () => {
    const { client, worker } = setup()
    void client.analyze({ recordId: 'r', channels: clip(), sampleRate: 48000 })
    expect(worker().transfers[0]).toHaveLength(0)
  })

  it('gives the file to the worker for decoding instead of copying it', async () => {
    const { client, worker } = setup()
    const bytes = new ArrayBuffer(64)
    const job = client.decode({ bytes, format: 'aiff' })
    expect(worker().received[0].job).toMatchObject({ op: 'decode', format: 'aiff' })
    expect(worker().transfers[0]).toEqual([bytes])
    const channels = [new Float32Array(4), new Float32Array(4)]
    worker().reply({ id: worker().received[0].id, type: 'result', result: { channels, sampleRate: 44100 } })
    await expect(job).resolves.toEqual({ channels, sampleRate: 44100 })
  })

  it('replaces the worker after the jobs it is told to, with the next one already started', async () => {
    FakeWorker.created = []
    const client = new DspClient(() => new FakeWorker(), { recycleAfter: (job) => job.op === 'stretch' })
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.02 })
    const second = client.synth({ bpm: 126, bars: 8, keyTonic: 0, mode: 'minor', seed: 1 })
    const stretchWorker = FakeWorker.created[0]
    const out = clip()
    stretchWorker.reply({ id: stretchWorker.received[0].id, type: 'result', result: out })
    await expect(first).resolves.toBe(out)
    // The stretch's worker is gone with everything it held; the queued job runs on a new one.
    expect(stretchWorker.terminated).toBe(true)
    expect(FakeWorker.created).toHaveLength(2)
    const next = FakeWorker.created[1]
    expect(next.received.map((r) => r.job.op)).toEqual(['synth'])
    next.reply({ id: next.received[0].id, type: 'error', message: 'stop here' })
    await expect(second).rejects.toThrow('stop here')
    // A job that is not marked leaves its worker alone.
    expect(next.terminated).toBe(false)
    expect(FakeWorker.created).toHaveLength(2)
  })

  it('takes buffers the worker lets go of mid-job without settling the job, also for a job given up', async () => {
    const { client, worker } = setup()
    const job = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1, skipFrames: 2, frames: 4 })
    expect(worker().received[0].job).toMatchObject({ op: 'stretch', skipFrames: 2, frames: 4 })
    const id = worker().received[0].id
    // The decoded record outside the span: freed by the page, the job runs on.
    worker().reply({ id, type: 'discard', buffers: [new ArrayBuffer(16)] })
    worker().reply({ id: id + 99, type: 'discard', buffers: [new ArrayBuffer(16)] })
    expect(client.pending).toBe(1)
    const out = clip()
    worker().reply({ id, type: 'result', result: out })
    await expect(job).resolves.toBe(out)
  })

  it('reset rejects everything outstanding', async () => {
    const { client, worker } = setup()
    const first = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 1.1 })
    const second = client.stretch({ channels: clip(), sampleRate: 48000, ratio: 0.9 })
    const original = worker()
    client.reset()
    await expect(first).rejects.toSatisfy(isDspCancelled)
    await expect(second).rejects.toSatisfy(isDspCancelled)
    expect(original.terminated).toBe(true)
    expect(client.pending).toBe(0)
  })
})
