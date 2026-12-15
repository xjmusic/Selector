import { describe, expect, it } from 'vitest'
import type { DecoderJob, DecoderRunResult } from '@shared/decoder'
import { DecoderClient, DecoderUnavailableError, decoderFactsOf, type DecoderBridge, type PortLike } from './decoderClient'

/** One end of a job's port, as the app window holds it; the test plays the helper on the other end. */
class FakePort implements PortLike {
  onmessage: ((event: { data: unknown }) => void) | null = null
  sent: unknown[] = []
  started = false
  closed = false
  postMessage(message: unknown): void {
    this.sent.push(message)
  }
  start(): void {
    this.started = true
  }
  close(): void {
    this.closed = true
  }
  /** The helper posts. */
  deliver(data: unknown): void {
    this.onmessage?.({ data })
  }
}

/** The main process: hands out ports when the test says so and answers `run` when the test says so. */
class FakeBridge implements DecoderBridge {
  runs: { jobId: string; job: DecoderJob; test?: { crash?: boolean } }[] = []
  cancelled: string[] = []
  private answers = new Map<string, (result: DecoderRunResult) => void>()
  run(jobId: string, job: DecoderJob, test?: { crash?: boolean }): Promise<DecoderRunResult> {
    this.runs.push({ jobId, job, ...(test ? { test } : {}) })
    return new Promise((resolve) => this.answers.set(jobId, resolve))
  }
  async cancel(jobId: string): Promise<void> {
    this.cancelled.push(jobId)
    this.answer(jobId, { ok: false, error: 'The decode was cancelled.', cancelled: true })
  }
  answer(jobId: string, result: DecoderRunResult): void {
    this.answers.get(jobId)?.(result)
  }
}

const job: DecoderJob = { kind: 'decode', recordId: 'r1', title: 'Low Tide', contextRate: 48000, priority: 'audition' }
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function setup(): { client: DecoderClient; bridge: FakeBridge } {
  const bridge = new FakeBridge()
  return { client: new DecoderClient(() => bridge), bridge }
}

describe('DecoderClient (the app window side of the decode helper)', () => {
  it('resolves with the helper result, reports progress, and acknowledges it so the helper may go', async () => {
    const { client, bridge } = setup()
    const progress: string[] = []
    const result = client.run(job, { onProgress: (stage, fraction) => progress.push(`${stage} ${fraction}`) })
    await tick()
    const [{ jobId }] = bridge.runs
    const port = new FakePort()
    client.receivePort(jobId, port)
    expect(port.started).toBe(true)
    port.deliver({ type: 'progress', stage: 'decoding', fraction: 0.5 })
    const channels = [new Float32Array([0.25, -0.5])]
    port.deliver({ type: 'decoded', channels, sampleRate: 44100, durationSec: 2 / 44100 })
    expect(port.sent).toEqual([{ type: 'ack' }])
    expect(port.closed).toBe(true)
    await expect(result).resolves.toEqual({ type: 'decoded', channels, sampleRate: 44100, durationSec: 2 / 44100 })
    expect(progress).toEqual(['decoding 0.5'])
    // Its answer comes after: nothing changes.
    bridge.answer(jobId, { ok: true, pid: 42 })
  })

  it('takes a port that arrives while the run call is still on its way', async () => {
    const { client, bridge } = setup()
    const port = new FakePort()
    const original = bridge.run.bind(bridge)
    bridge.run = (jobId, sent, test) => {
      client.receivePort(jobId, port)
      return original(jobId, sent, test)
    }
    const result = client.run(job)
    port.deliver({ type: 'decoded', channels: [], sampleRate: 48000, durationSec: 0 })
    await expect(result).resolves.toMatchObject({ type: 'decoded' })
  })

  it("rejects with the helper's own message, and acknowledges that too", async () => {
    const { client, bridge } = setup()
    const result = client.run(job)
    await tick()
    const port = new FakePort()
    client.receivePort(bridge.runs[0].jobId, port)
    port.deliver({ type: 'error', message: '"Low Tide" has no audio file in the library.' })
    await expect(result).rejects.toThrow('"Low Tide" has no audio file in the library.')
    expect(port.sent).toEqual([{ type: 'ack' }])
  })

  it('rejects when the helper crashed or hung, and says unavailable only when no helper could start', async () => {
    const { client, bridge } = setup()
    const crashed = client.run(job, { crashForTest: true })
    await tick()
    expect(bridge.runs[0].test).toEqual({ crash: true })
    bridge.answer(bridge.runs[0].jobId, { ok: false, error: 'The decoder stopped while reading "Low Tide" (crashed).', pid: 7 })
    await expect(crashed).rejects.toThrow('The decoder stopped while reading "Low Tide" (crashed).')
    await expect(crashed).rejects.not.toBeInstanceOf(DecoderUnavailableError)

    const none = client.run(job)
    await tick()
    bridge.answer(bridge.runs[1].jobId, { ok: false, error: 'The decoder could not start: its preload failed', unavailable: true })
    await expect(none).rejects.toBeInstanceOf(DecoderUnavailableError)

    const empty = client.run(job)
    await tick()
    bridge.answer(bridge.runs[2].jobId, { ok: true, pid: 1 })
    await expect(empty).rejects.toThrow('the decoder ended without a result')
  })

  it('cancels through the main process when aborted, rejects with an AbortError, and drops a late result', async () => {
    const { client, bridge } = setup()
    const abort = new AbortController()
    const result = client.run(job, { signal: abort.signal })
    await tick()
    const { jobId } = bridge.runs[0]
    abort.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(bridge.cancelled).toEqual([jobId])
    const late = new FakePort()
    client.receivePort(jobId, late)
    expect(late.closed).toBe(true)

    const already = new AbortController()
    already.abort()
    await expect(client.run(job, { signal: already.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(bridge.runs).toHaveLength(1)
  })

  it('is unavailable without a bridge (unit tests, a window without the preload)', async () => {
    const client = new DecoderClient(() => null)
    expect(client.available).toBe(false)
    await expect(client.run(job)).rejects.toBeInstanceOf(DecoderUnavailableError)
  })

  it('gives the free-memory gate the facts the library has, and nothing it does not', () => {
    expect(decoderFactsOf({ format: 'm4a', sizeBytes: 9, durationSec: 600 })).toEqual({ facts: { format: 'm4a', sizeBytes: 9, durationSec: 600 } })
    expect(decoderFactsOf({ format: 'wav', durationSec: 0 })).toEqual({ facts: { format: 'wav' } })
    expect(decoderFactsOf(undefined)).toEqual({})
    expect(decoderFactsOf({})).toEqual({})
  })
})
