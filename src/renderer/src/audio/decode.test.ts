import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeWav } from '@dsp/decode'
import { decodeAudioBytes, decodesOnPlatform, loadRecordAudio, nameForMessage, resetStreamRefusals, setDecodeSampleRate, type PcmDecoder, type StreamDecoder } from './decode'
import type { DecodeStreamResult } from './dspProtocol'

const ID = '3f2b8c1e-7a44-4f0e-9a55-0c1d2e3f4a5b'

afterEach(() => vi.unstubAllGlobals())

describe('nameForMessage', () => {
  it('names a record by its title, and by its id only when there is none', () => {
    expect(nameForMessage(ID, 'Low Tide')).toBe('"Low Tide"')
    expect(nameForMessage(ID, '  Low Tide ')).toBe('"Low Tide"')
    expect(nameForMessage(ID)).toBe(`record ${ID}`)
    expect(nameForMessage(ID, '   ')).toBe(`record ${ID}`)
  })
})

describe('loadRecordAudio: what a human is told when it fails', () => {
  const failWith = (response: Partial<Response> | Error): void => {
    vi.stubGlobal('fetch', async () => {
      if (response instanceof Error) throw response
      return response
    })
  }

  it('names the record by title when the file is missing, unreadable, empty or not audio', async () => {
    failWith({ ok: false, status: 404 })
    await expect(loadRecordAudio(ID, undefined, 'Low Tide')).rejects.toThrow('"Low Tide" has no audio file that can be read right now')
    failWith({ ok: false, status: 500 })
    await expect(loadRecordAudio(ID, undefined, 'Low Tide')).rejects.toThrow('Could not read the audio file of "Low Tide" (status 500).')
    failWith(new Error('net::ERR_FAILED'))
    await expect(loadRecordAudio(ID, undefined, 'Low Tide')).rejects.toThrow('Could not read the audio file of "Low Tide": net::ERR_FAILED')
    failWith({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) })
    await expect(loadRecordAudio(ID, undefined, 'Low Tide')).rejects.toThrow('The file holding the audio of "Low Tide" is empty.')
    // Bytes no decoder accepts (there is no Web Audio under vitest either, as on a machine whose decoder rejects the file).
    failWith({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer })
    const error = await loadRecordAudio(ID, undefined, 'Low Tide').then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(error?.message).toMatch(/^Could not decode the audio of "Low Tide"/)
    for (const call of [404, 500]) {
      failWith({ ok: false, status: call })
      const message = await loadRecordAudio(ID, undefined, 'Low Tide').catch((e: unknown) => (e as Error).message)
      expect(message).not.toContain(ID)
    }
    expect(error?.message).not.toContain(ID)
  })

  it('falls back to the id for a caller that knows no title', async () => {
    failWith({ ok: false, status: 404 })
    await expect(loadRecordAudio(ID)).rejects.toThrow(`Record ${ID} has no audio file that can be read right now`)
  })
})

describe('decodeAudioBytes: which decoder gets the file', () => {
  /** The first bytes of an AIFF file: all that is needed to recognise one. */
  const aiffBytes = (): ArrayBuffer => {
    const bytes = new Uint8Array(64)
    bytes.set([0x46, 0x4f, 0x52, 0x4d, 0, 0, 0, 56, 0x41, 0x49, 0x46, 0x46])
    return bytes.buffer
  }
  const recording = (result: { channels: Float32Array[]; sampleRate: number } | Error): { decoder: PcmDecoder; calls: Array<{ format: string; bytes: ArrayBuffer }> } => {
    const calls: Array<{ format: string; bytes: ArrayBuffer }> = []
    return {
      calls,
      decoder: async (bytes, format) => {
        calls.push({ format, bytes })
        if (result instanceof Error) throw result
        return result
      },
    }
  }

  it('hands AIFF straight to the pure decoder, the very buffer it was given', async () => {
    // Chromium cannot read AIFF; asking it first cost a copy of the whole file and a failed decode every time.
    const platform = vi.fn()
    vi.stubGlobal('OfflineAudioContext', platform)
    const { decoder, calls } = recording({ channels: [new Float32Array(4800), new Float32Array(4800), new Float32Array(4800)], sampleRate: 48000 })
    const bytes = aiffBytes()
    const audio = await decodeAudioBytes(bytes, 'audio of "Low Tide"', decoder)
    expect(platform).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0].format).toBe('aiff')
    expect(calls[0].bytes).toBe(bytes)
    // Stereo at most: a deck has two channels.
    expect(audio.channels).toHaveLength(2)
    expect(audio.sampleRate).toBe(48000)
    expect(audio.durationSec).toBeCloseTo(0.1, 6)
  })

  it('gives a plain WAV to the pure decoder at whatever rate it has, without asking the platform or copying it', async () => {
    const platform = vi.fn()
    vi.stubGlobal('OfflineAudioContext', platform)
    for (const rate of [44100, 48000, 96000]) {
      const { decoder, calls } = recording({ channels: [new Float32Array(480)], sampleRate: rate })
      const bytes = encodeWav([new Float32Array(480)], rate, 24)
      const audio = await decodeAudioBytes(bytes, 'audio', decoder)
      expect(calls).toHaveLength(1)
      expect(calls[0].format).toBe('wav')
      expect(calls[0].bytes).toBe(bytes)
      expect(audio.sampleRate).toBe(rate)
    }
    expect(platform).not.toHaveBeenCalled()
  })

  it('leaves a WAV that is not plain PCM to the platform alone', async () => {
    const { decoder, calls } = recording({ channels: [new Float32Array(10)], sampleRate: 44100 })
    const compressed = encodeWav([new Float32Array(100)], 44100)
    new DataView(compressed).setUint16(20, 0x55, true)
    // No Web Audio under vitest: the platform attempt fails, and nothing else is tried.
    await expect(decodeAudioBytes(compressed, 'audio', decoder)).rejects.toThrow(/^Could not decode the audio \(wav\)/)
    expect(calls).toHaveLength(0)
  })

  it('really decodes a WAV with the built-in decoder when none is passed', async () => {
    const tone = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5)
    const audio = await decodeAudioBytes(encodeWav([tone, tone], 48000, 24), 'audio')
    expect(audio.channels).toHaveLength(2)
    expect(audio.channels[0]).toHaveLength(480)
    expect(audio.channels[0][100]).toBeCloseTo(tone[100], 4)
  })

  it('says which file and which format when the pure decoder gives up, or finds no audio', async () => {
    const broken = recording(new Error('compression "ima4" is not supported'))
    await expect(decodeAudioBytes(aiffBytes(), 'audio of "Low Tide"', broken.decoder)).rejects.toThrow('Could not decode the audio of "Low Tide" (AIFF): compression "ima4" is not supported')
    const silent = recording({ channels: [new Float32Array(0)], sampleRate: 44100 })
    await expect(decodeAudioBytes(aiffBytes(), 'audio of "Low Tide"', silent.decoder)).rejects.toThrow(/\(AIFF\): the file contains no audio frames/)
  })

  it('never offers other formats to the pure decoders', async () => {
    const { decoder, calls } = recording({ channels: [new Float32Array(10)], sampleRate: 44100 })
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x00]).buffer
    await expect(decodeAudioBytes(mp3, 'audio', decoder)).rejects.toThrow(/^Could not decode the audio/)
    expect(calls).toHaveLength(0)
  })
})

describe('decodeAudioBytes: the streaming decoder (#16, step 5)', () => {
  const mp3 = (): ArrayBuffer => new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x00, 1, 2, 3]).buffer
  const never: PcmDecoder = async () => {
    throw new Error('not for MP3')
  }
  const streaming = (answer: (bytes: ArrayBuffer) => DecodeStreamResult | Error): { stream: StreamDecoder; calls: Parameters<StreamDecoder>[0][] } => {
    const calls: Parameters<StreamDecoder>[0][] = []
    return {
      calls,
      stream: async (input) => {
        calls.push(input)
        const result = answer(input.bytes)
        if (result instanceof Error) throw result
        return result
      },
    }
  }
  /** Chromium's decoder as vitest has none: records what it was given. */
  const platformGets = (): ArrayBuffer[] => {
    const given: ArrayBuffer[] = []
    // The decode context is made once and kept: changing the rate drops it, so the stand-in below is the one used.
    setDecodeSampleRate(44100)
    setDecodeSampleRate(48000)
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        async decodeAudioData(bytes: ArrayBuffer) {
          given.push(bytes)
          const data = new Float32Array(441)
          return { numberOfChannels: 1, length: 441, sampleRate: 44100, getChannelData: () => data }
        }
      },
    )
    return given
  }
  afterEach(() => resetStreamRefusals())

  it('streams an MP3 window and says where in the record it starts', async () => {
    const given = platformGets()
    const { stream, calls } = streaming(() => ({ kind: 'decoded', channels: [new Float32Array(100), new Float32Array(100)], sampleRate: 44100, startFrame: 4410, totalFrames: 441000, notes: [] }))
    const bytes = mp3()
    const audio = await decodeAudioBytes(bytes, 'audio', never, { stream, window: { fromSec: 0.1, toSec: 0.2 } })
    expect(calls).toEqual([{ bytes, format: 'mp3', fromSec: 0.1, toSec: 0.2 }])
    expect(audio).toMatchObject({ sampleRate: 44100, startFrame: 4410, durationSec: 10, decoder: 'stream' })
    expect(given).toHaveLength(0)
  })

  it('takes a refused file the slow way, with the very bytes that came back, and remembers the record', async () => {
    const given = platformGets()
    const returned = mp3()
    const { stream } = streaming(() => ({ kind: 'refused', reason: 'a free-format MP3 stream', bytes: returned }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(decodesOnPlatform('mp3', 'rec|1')).toBe(true) // no Worker under vitest: no streaming decoder by default
    const audio = await decodeAudioBytes(mp3(), 'audio', never, { stream, recordKey: 'rec|1' })
    expect(given).toEqual([returned])
    expect(audio).toMatchObject({ decoder: 'platform', fallback: 'a free-format MP3 stream', sampleRate: 44100 })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the slow way'))
    warn.mockRestore()
  })

  it('reads the file again when the worker went down with it, and fails plainly when it cannot', async () => {
    const given = platformGets()
    const again = mp3()
    const { stream } = streaming(() => new Error('The DSP worker crashed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const audio = await decodeAudioBytes(mp3(), 'audio', never, { stream, refetch: async () => again })
    expect(given).toEqual([again])
    expect(audio.fallback).toMatch(/worker failed/)
    await expect(decodeAudioBytes(mp3(), 'audio of "Low Tide"', never, { stream })).rejects.toThrow('Could not decode the audio of "Low Tide" (mp3): The DSP worker crashed')
    warn.mockRestore()
  })

  it('never streams WAV, AIFF or formats without a demuxer', async () => {
    const { stream, calls } = streaming(() => new Error('not expected'))
    platformGets()
    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0, 0, 0, 0, 0]).buffer
    await decodeAudioBytes(flac, 'audio', never, { stream })
    expect(calls).toHaveLength(0)
    expect(decodesOnPlatform('wav')).toBe(false)
    expect(decodesOnPlatform('flac')).toBe(true)
  })
})
