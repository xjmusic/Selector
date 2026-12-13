import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadRecordAudio, nameForMessage } from './decode'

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
