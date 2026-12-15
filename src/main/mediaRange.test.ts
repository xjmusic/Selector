/**
 * The windowed WAV/AIFF decode end to end, short of Chromium: the deck worker's ranged reader
 * (src/renderer/src/audio/rangeReader.ts) talking to the media protocol's own handler (serveAudio) over files on
 * disk, so what the reader asks and what the handler answers are checked against each other (issue #16, step 4).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodePcmFile } from '@dsp/decode'
import { decodePcmWindow } from '@dsp/pcmWindow'
import { frameSpan } from '@dsp/span'
import { buildPcmFile, type PcmSpec } from '@dsp/testing/pcmFiles'
import { expectSameChannels } from '@dsp/testing/sameChannels'
import { audioUrl } from '@shared/ipc'
import { httpRangeReader, parseContentRange } from '../renderer/src/audio/rangeReader'
import { parseRange, serveAudio, type AudioLocator } from './mediaResponse'

const SPECS: Record<string, PcmSpec> = {
  wav16: { container: 'wav', bytes: 2, channels: 2, frames: 200_000, chunksBefore: [7] },
  wav24mono: { container: 'wav', bytes: 3, channels: 1, frames: 100_000 },
  wavFloat: { container: 'wav', bytes: 4, float: true, channels: 2, frames: 100_000, extensible: true },
  aiff16: { container: 'aiff', bytes: 2, channels: 2, frames: 150_000, soundFirst: true, chunksAfter: [9] },
  aifcSowt24: { container: 'aiff', compression: 'sowt', bytes: 3, channels: 2, frames: 120_000, ssndOffset: 4 },
}

describe('windowed decode through the media protocol', () => {
  let dir: string
  const files: Record<string, Uint8Array> = {}
  let library: AudioLocator
  /** Every request the reader makes, with what was served. */
  const log: { range: string | null; status: number; length: number }[] = []

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'selector-media-range-'))
    const paths: Record<string, string> = {}
    for (const [id, spec] of Object.entries(SPECS)) {
      files[id] = buildPcmFile(spec)
      paths[id] = join(dir, `${id}.${spec.container === 'wav' ? 'wav' : 'aiff'}`)
      writeFileSync(paths[id], files[id])
    }
    library = { audioPathOf: (id) => paths[id] ?? null }
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const viaProtocol = async (url: string, init: RequestInit): Promise<Response> => {
    const request = new Request(url, init)
    const response = await serveAudio(request, library)
    log.push({ range: request.headers.get('range'), status: response.status, length: Number(response.headers.get('content-length')) })
    return response
  }

  it.each(Object.keys(SPECS))('%s: the window read by range equals the slice of the whole decode', async (id) => {
    log.length = 0
    const file = files[id]
    const full = decodePcmFile(file)
    const window = await decodePcmWindow(
      httpRangeReader(audioUrl(id, 'v1'), { fetch: viaProtocol }),
      (layout) => frameSpan(0.5, 1.75, layout.sampleRate, layout.frames),
      { maxChannels: 2 },
    )
    const { start, end } = frameSpan(0.5, 1.75, full.sampleRate, full.channels[0].length)
    expect(window.startFrame).toBe(start)
    expectSameChannels(
      window.channels,
      full.channels.slice(0, 2).map((channel) => channel.slice(start, end)),
    )
    // Every request was a ranged one and was answered as one: the header, perhaps a chunk header further on, the window.
    expect(log.every((entry) => entry.range !== null && entry.status === 206)).toBe(true)
    const frameBytes = SPECS[id].bytes * SPECS[id].channels
    expect(log[log.length - 1].length).toBe((end - start) * frameBytes)
    // Far less than the file: the point of the exercise.
    expect(window.bytesRead).toBeLessThan(file.length)
  })

  it('reads to the end of the audio when the window has no end', async () => {
    const full = decodePcmFile(files.wav16)
    const window = await decodePcmWindow(httpRangeReader(audioUrl('wav16'), { fetch: viaProtocol }), (layout) =>
      frameSpan(4, Number.POSITIVE_INFINITY, layout.sampleRate, layout.frames),
    )
    expect(window.startFrame + window.channels[0].length).toBe(full.channels[0].length)
  })

  it('copes with a server that ignores Range, and refuses one that answers the wrong range', async () => {
    const full = decodePcmFile(files.aiff16)
    const ignoring = async (url: string, init: RequestInit): Promise<Response> => {
      const headers = new Headers(init.headers)
      headers.delete('range')
      return serveAudio(new Request(url, { ...init, headers }), library)
    }
    const window = await decodePcmWindow(httpRangeReader(audioUrl('aiff16'), { fetch: ignoring }), { start: 1000, end: 2000 })
    expectSameChannels(
      window.channels,
      full.channels.map((channel) => channel.slice(1000, 2000)),
    )

    const shifted = async (url: string, init: RequestInit): Promise<Response> => {
      const response = await serveAudio(new Request(url, init), library)
      const headers = new Headers(response.headers)
      const range = parseContentRange(headers.get('content-range'))
      if (range && 'start' in range) headers.set('content-range', `bytes ${range.start + 2}-${range.end}/${range.size}`)
      return new Response(response.body, { status: response.status, headers })
    }
    await expect(decodePcmWindow(httpRangeReader(audioUrl('aiff16'), { fetch: shifted }), { start: 1000, end: 2000 })).rejects.toThrow(/wrong range/)
  })

  it('says what went wrong for a record without audio, or a range past the end', async () => {
    await expect(httpRangeReader(audioUrl('nope'), { fetch: viaProtocol }).read(0, 10)).rejects.toThrow(/not in the library/)
    const size = files.wav16.length
    const past = await httpRangeReader(audioUrl('wav16'), { fetch: viaProtocol }).read(size + 10, 10)
    expect(past.size).toBe(size)
    const pieces: Uint8Array[] = []
    for await (const piece of past.pieces) pieces.push(piece)
    expect(pieces).toEqual([])
  })

  it('stops reading the file once the range is through', async () => {
    let cancelled = false
    const whole = files.wav16
    // The whole file, in pieces, from a server that ignores Range: the reader must cancel after its bytes.
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(whole.slice(0, 1024))
      },
      cancel() {
        cancelled = true
      },
    })
    const reader = httpRangeReader('selector-media://audio/x', {
      fetch: async () => new Response(stream, { status: 200, headers: { 'Content-Length': String(whole.length) } }),
    })
    const read = await reader.read(100, 3000)
    let total = 0
    for await (const piece of read.pieces) total += piece.length
    expect(total).toBe(3000)
    expect(cancelled).toBe(true)
  })
})

describe('httpRangeReader without a size', () => {
  it('refuses a whole-file answer that does not say how long the file is', async () => {
    // Number(null) is 0: without this check the file would read as empty, and fail as "not a WAV" for no visible reason.
    const reader = httpRangeReader('selector-media://audio/x', {
      fetch: async () => new Response(new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }), { status: 200 }),
    })
    await expect(reader.read(0, 100)).rejects.toThrow(/without its size/)
  })
})

describe('parseContentRange', () => {
  it('reads a satisfied range and an unsatisfied one, and nothing else', () => {
    expect(parseContentRange('bytes 0-99/1000')).toEqual({ start: 0, end: 99, size: 1000 })
    expect(parseContentRange('Bytes 5-5/6')).toEqual({ start: 5, end: 5, size: 6 })
    expect(parseContentRange('bytes */1000')).toEqual({ size: 1000 })
    for (const bad of [null, '', 'bytes 9-3/10', 'bytes 0-10/10', 'bytes 0-1/*', 'items 0-1/2', 'bytes=0-1/2']) expect(parseContentRange(bad)).toBeNull()
  })

  it('agrees with what parseRange makes of the same request', () => {
    for (const [header, size] of [
      ['bytes=0-65535', 1000],
      ['bytes=100-', 1000],
      ['bytes=10-20', 15],
    ] as const) {
      const range = parseRange(header, size)
      expect(range).not.toBeNull()
      if (range && range !== 'unsatisfiable') expect(parseContentRange(`bytes ${range.start}-${range.end}/${size}`)).toEqual({ ...range, size })
    }
  })
})
