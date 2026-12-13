import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeWav } from '@dsp/decode'
import { decodeAudioBytes, loadRecordAudio, nameForMessage, type PcmDecoder } from './decode'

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
    await expect(loadRecordAudio(ID, undefined, 'Low Tide')).rejects.toThrow('"Low Tide" has no audio file in the library.')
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
    await expect(loadRecordAudio(ID)).rejects.toThrow(`Record ${ID} has no audio file in the library.`)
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

  it('falls back to the pure decoder for a WAV the platform rejects, without copying it again', async () => {
    // No Web Audio under vitest: the platform attempt fails, as it does for the WAV variants Chromium refuses.
    const { decoder, calls } = recording({ channels: [new Float32Array(100)], sampleRate: 44100 })
    const bytes = encodeWav([new Float32Array(100)], 44100)
    const audio = await decodeAudioBytes(bytes, 'audio', decoder)
    expect(calls).toHaveLength(1)
    expect(calls[0].format).toBe('wav')
    expect(calls[0].bytes).toBe(bytes)
    expect(audio.sampleRate).toBe(44100)
  })

  it('gives a plain WAV at the device rate to the pure decoder without asking the platform or copying it', async () => {
    const platform = vi.fn()
    vi.stubGlobal('OfflineAudioContext', platform)
    const { decoder, calls } = recording({ channels: [new Float32Array(480)], sampleRate: 48000 })
    // 48 kHz is the rate decks play at until an output says otherwise.
    const bytes = encodeWav([new Float32Array(480)], 48000, 24)
    await decodeAudioBytes(bytes, 'audio', decoder)
    expect(platform).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0].bytes).toBe(bytes)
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
