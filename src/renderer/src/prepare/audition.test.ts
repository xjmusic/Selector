import { afterEach, describe, expect, it, vi } from 'vitest'

// Audition.load's decode goes through the helper (audio/decode.ts), which needs Electron; here it is a stand-in whose
// every call is recorded and which honours its abort signal the way the real one does (the helper job is cancelled).
const decodes = vi.hoisted(() => ({ calls: [] as { signal?: AbortSignal; settle: (value: unknown) => void; fail: (error: unknown) => void }[] }))

vi.mock('../audio/decode', () => ({
  getDecodeSampleRate: () => 48000,
  // Whole-file platform decode for every format but WAV and AIFF: these tests are about the ledger, not the decoder.
  decodesOnPlatform: (format: string | null | undefined) => format !== 'wav' && format !== 'aiff',
  recordDecodeKey: (recordId: string, importedAt?: string) => `${recordId}|${importedAt ?? ''}`,
  loadRecordAudioInt16: (_recordId: string, _cacheBust?: string, _title?: string, options: { signal?: AbortSignal } = {}) =>
    new Promise((resolve, reject) => {
      const call = { ...(options.signal ? { signal: options.signal } : {}), settle: resolve, fail: reject }
      decodes.calls.push(call)
      options.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })
    }),
}))

vi.mock('../audio/decoderClient', () => ({
  getDecoderClient: () => ({ available: true }),
  decoderFactsOf: () => ({}),
}))

import { sharedAudioMemory } from '../engine/audioMemory'
import { Audition, disposeNode } from './audition'

const FRAMES = 4096
const decoded = () => ({ pcm: [new Int16Array(FRAMES).fill(100), new Int16Array(FRAMES).fill(300)], scales: new Float32Array(FRAMES / 256).fill(1 / 32768), sampleRate: 48000, durationSec: FRAMES / 48000, peak: 0.01 })

const until = async (what: string, condition: () => boolean, timeoutMs = 2000): Promise<void> => {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

afterEach(() => {
  decodes.calls.length = 0
})

describe("Audition.load when a set's deck takes the slot back (#16)", () => {
  it('cancels its decode, lets the deck load first, then loads again and holds the record', async () => {
    const ledger = sharedAudioMemory()
    const preemptionsBefore = ledger.snapshot().stats.preemptions
    const audition = new Audition()
    const loading = audition.load('rec-1', undefined, 'Ten Minutes M4A', { facts: { format: 'm4a', durationSec: FRAMES / 48000, channels: 2 } })
    await until('the first decode', () => decodes.calls.length === 1)

    // A deck needed soon asks for the slot the audition holds.
    const order: string[] = []
    const deck = ledger.admit({ entry: { id: 'deck-test', kind: 'preparing', bytes: 0, title: 'Next Record' }, priority: 'deck', platformDecode: true, urgent: () => true }).then((admission) => {
      order.push('deck')
      return admission
    })
    await until('the deck to be admitted', () => order.includes('deck'))
    expect(decodes.calls[0].signal?.aborted).toBe(true)
    expect(ledger.snapshot().stats.preemptions).toBe(preemptionsBefore + 1)
    // The audition's reservation went with its slot; it asks again behind the deck, and does not decode meanwhile.
    expect(ledger.snapshot().entries.some((entry) => entry.kind === 'audition')).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(decodes.calls.length).toBe(1)

    ;(await deck).done()
    await until('the second decode', () => decodes.calls.length === 2)
    decodes.calls[1].settle(decoded())
    const audio = await loading
    expect(audio).not.toBeNull()
    expect(audio?.mono[0]).toBe(200)
    expect(audition.loaded).toBe(audio)
    const held = ledger.snapshot().entries.filter((entry) => entry.kind === 'audition')
    expect(held).toHaveLength(1)
    expect(held[0].bytes).toBe(audition.heldBytes)

    audition.dispose()
    expect(ledger.snapshot().entries.some((entry) => entry.kind === 'audition')).toBe(false)
    expect(ledger.snapshot().usedBytes).toBe(0)
  })

  it('still rejects with the decoder error when it was not taken back, and keeps nothing', async () => {
    const ledger = sharedAudioMemory()
    const audition = new Audition()
    const loading = audition.load('rec-2', undefined, 'Broken', { facts: { format: 'mp3', channels: 2 } })
    await until('the decode', () => decodes.calls.length === 1)
    decodes.calls[0].fail(new Error('the file could not be decoded'))
    await expect(loading).rejects.toThrow('the file could not be decoded')
    expect(decodes.calls.length).toBe(1)
    expect(ledger.snapshot().entries.some((entry) => entry.kind === 'audition')).toBe(false)
    audition.dispose()
  })

  it('a newer load overtaking one in progress leaves only the newer one in the ledger', async () => {
    const ledger = sharedAudioMemory()
    const audition = new Audition()
    const first = audition.load('rec-3', undefined, 'First', { facts: { format: 'ogg', channels: 2 } })
    await until('the first decode', () => decodes.calls.length === 1)
    const second = audition.load('rec-4', undefined, 'Second', { facts: { format: 'ogg', channels: 2 } })
    expect(await first).toBeNull()
    await until('the second decode', () => decodes.calls.length === 2)
    decodes.calls[1].settle(decoded())
    expect(await second).not.toBeNull()
    expect(ledger.snapshot().entries.filter((entry) => entry.kind === 'audition')).toHaveLength(1)
    audition.dispose()
    expect(ledger.snapshot().usedBytes).toBe(0)
  })
})

describe('disposeNode (issue #16 step 10f)', () => {
  /** A worklet node whose port answers 'dispose' as the deck worklet does, or not at all. */
  function fakeNode(answers: boolean) {
    const sent: unknown[] = []
    const node = {
      disconnected: false,
      sent,
      port: {
        onmessage: null as ((event: MessageEvent) => void) | null,
        postMessage(message: unknown) {
          sent.push(message)
          if (answers) setTimeout(() => node.port.onmessage?.({ data: { type: 'returned', arrays: [new Int16Array(8)] } } as MessageEvent), 5)
        },
      },
      disconnect() {
        node.disconnected = true
      },
    }
    return node
  }

  it('resolves once the worklet has handed the record back, so the context is closed only after that', async () => {
    const node = fakeNode(true)
    let settled = false
    const done = disposeNode(node as unknown as AudioWorkletNode, 10_000).then(() => (settled = true))
    expect(node.sent).toEqual([{ type: 'dispose' }])
    expect(node.disconnected).toBe(true)
    expect(settled).toBe(false)
    await done
    expect(settled).toBe(true)
    expect(node.port.onmessage).toBeNull()
  })

  it('does not wait for ever on a worklet that does not answer', async () => {
    const node = fakeNode(false)
    const started = Date.now()
    await disposeNode(node as unknown as AudioWorkletNode, 50)
    expect(Date.now() - started).toBeGreaterThanOrEqual(40)
  })
})
