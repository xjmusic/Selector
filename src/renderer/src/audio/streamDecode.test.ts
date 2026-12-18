import { describe, expect, it } from 'vitest'
import { demuxMp3 } from '@dsp/demux/mp3'
import { MP3_FIXTURES } from '@dsp/demux/testing/mp3Fixtures'
import { decoderSampleOf, timelineFrames } from '@dsp/demux/timeline'
import { isDemuxRefusal } from '@dsp/demux/types'
import { decodeWindow, type WebCodecs } from './streamDecode'

const fixtureBytes = (name: string): Uint8Array => {
  const fixture = MP3_FIXTURES.find((f) => f.name === name)
  if (!fixture) throw new Error(name)
  return Uint8Array.from(atob(fixture.base64), (c) => c.charCodeAt(0))
}

interface FakeOptions {
  supported?: boolean
  /** Output nothing for the chunk with this timestamp order (0-based among those fed). */
  dropChunk?: number
  /** Fail (error callback) at this chunk. */
  failAt?: number
  samplesPerChunk: number
  rate: number
  channels: number
}

/**
 * A stand-in AudioDecoder: decodes each chunk, a little later, to `samplesPerChunk` samples whose value is their
 * decoder sample index (from the chunk's timestamp), plus 0.25 on the second channel. Records the largest queue.
 */
function fakeCodecs(options: FakeOptions): WebCodecs & { maxQueue: () => number; fed: () => number } {
  let maxQueue = 0
  let fed = 0
  class FakeChunk {
    readonly timestamp: number
    readonly byteLength: number
    constructor(init: { timestamp: number; data: Uint8Array }) {
      this.timestamp = init.timestamp
      this.byteLength = init.data.byteLength
    }
  }
  class FakeDecoder extends EventTarget {
    state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured'
    decodeQueueSize = 0
    private pending: Promise<void> = Promise.resolve()
    private count = 0
    constructor(private readonly init: { output: (data: unknown) => void; error: (error: Error) => void }) {
      super()
    }
    static async isConfigSupported(config: unknown) {
      return { supported: options.supported !== false, config }
    }
    configure() {
      this.state = 'configured'
    }
    decode(chunk: FakeChunk) {
      const index = this.count++
      fed++
      this.decodeQueueSize++
      maxQueue = Math.max(maxQueue, this.decodeQueueSize)
      this.pending = this.pending.then(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        this.decodeQueueSize--
        this.dispatchEvent(new Event('dequeue'))
        if (this.state === 'closed') return
        if (index === options.failAt) {
          this.state = 'closed'
          this.init.error(new Error('bad frame'))
          return
        }
        if (index === options.dropChunk) return
        const start = Math.round((chunk.timestamp * options.rate) / 1e6)
        const frames = options.samplesPerChunk
        this.init.output({
          sampleRate: options.rate,
          numberOfChannels: options.channels,
          numberOfFrames: frames,
          copyTo: (target: Float32Array, how: { planeIndex: number; frameOffset: number; frameCount: number }) => {
            expect(how.frameOffset + how.frameCount).toBeLessThanOrEqual(frames)
            expect(target.length).toBe(how.frameCount)
            for (let i = 0; i < how.frameCount; i++) target[i] = start + how.frameOffset + i + (how.planeIndex === 1 ? 0.25 : 0)
          },
          close: () => undefined,
        })
      })
    }
    async flush() {
      await this.pending
      if (this.state === 'closed') throw new Error('closed')
    }
    close() {
      this.state = 'closed'
    }
  }
  return {
    AudioDecoder: FakeDecoder as unknown as typeof AudioDecoder,
    EncodedAudioChunk: FakeChunk as unknown as typeof EncodedAudioChunk,
    maxQueue: () => maxQueue,
    fed: () => fed,
  }
}

describe('decodeWindow (WebCodecs, with a stand-in decoder)', () => {
  const audio = demuxMp3(fixtureBytes('cbrLame'))
  const total = timelineFrames(audio)
  const codecs = (extra: Partial<FakeOptions> = {}) => fakeCodecs({ samplesPerChunk: 1152, rate: 44100, channels: 2, ...extra })

  it('places every decoded sample on the record timeline, priming and padding trimmed', async () => {
    const fake = codecs()
    const whole = await decodeWindow(audio, 0, Number.POSITIVE_INFINITY, fake)
    expect(whole.totalFrames).toBe(total)
    expect(whole.startFrame).toBe(0)
    expect(whole.channels).toHaveLength(2)
    expect(whole.channels[0]).toHaveLength(total)
    for (const frame of [0, 1, 1000, total - 1]) {
      expect(whole.channels[0][frame]).toBe(decoderSampleOf(audio.removed, frame))
      expect(whole.channels[1][frame]).toBe(decoderSampleOf(audio.removed, frame) + 0.25)
    }
    expect(fake.maxQueue()).toBeLessThanOrEqual(65)
  })

  it('decodes a window from its pre-roll on and nothing after it', async () => {
    const fake = codecs()
    const from = 20_000
    const to = 30_000
    const part = await decodeWindow(audio, from, to, fake)
    expect(part.startFrame).toBe(from)
    expect(part.channels[0]).toHaveLength(to - from)
    for (let i = 0; i < to - from; i += 997) expect(part.channels[0][i]).toBe(decoderSampleOf(audio.removed, from + i))
    const first = audio.packetAt(decoderSampleOf(audio.removed, from))
    const last = audio.packetAt(decoderSampleOf(audio.removed, to - 1))
    expect(fake.fed()).toBe(last + 1 - audio.prerollStart(first))
  })

  it('fails rather than shift the record when the decoder drops a frame or errors', async () => {
    await expect(decodeWindow(audio, 0, total, codecs({ dropChunk: 10 }))).rejects.toThrow(/returned \d+ samples for packets that hold/)
    await expect(decodeWindow(audio, 0, total, codecs({ failAt: 5 }))).rejects.toThrow(/bad frame|closed/)
    await expect(decodeWindow(audio, 0, total, codecs({ rate: 48000 }))).rejects.toThrow(/changed format/)
  })

  it('refuses (for the slow path) when WebCodecs is missing or cannot decode the codec', async () => {
    const refusal = await decodeWindow(audio, 0, total, codecs({ supported: false })).catch((error: unknown) => error)
    expect(isDemuxRefusal(refusal)).toBe(true)
    // No WebCodecs under vitest at all.
    expect(isDemuxRefusal(await decodeWindow(audio, 0, total).catch((error: unknown) => error))).toBe(true)
  })
})
