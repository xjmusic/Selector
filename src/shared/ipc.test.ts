import { describe, expect, it } from 'vitest'
import { API_SHAPE, MAX_IMPORT_BUFFER_BYTES, channelOf, importBufferRefusal } from './ipc'

describe('importBufferRefusal (asked in the preload, before the bytes cross IPC)', () => {
  const file = (data: unknown) => ({ fileName: 'a.wav', title: 'A', artists: [], data })

  it('lets ordinary audio through, as an ArrayBuffer or as a view', () => {
    expect(importBufferRefusal(file(new ArrayBuffer(1024)))).toBeNull()
    expect(importBufferRefusal(file(new Uint8Array(1024)))).toBeNull()
    expect(importBufferRefusal(file(new Float32Array(16)))).toBeNull()
  })

  it('refuses bytes the main process would refuse for their size, without needing them', () => {
    // A stand-in with the size of the real thing: allocating half a gigabyte here would prove nothing more.
    const huge = new Uint8Array(new ArrayBuffer(8), 0, 8)
    Object.defineProperty(huge, 'byteLength', { value: MAX_IMPORT_BUFFER_BYTES + 1 })
    expect(importBufferRefusal(file(huge))).toMatch(/too large: 512 MB, and at most 512 MB/)
    const atLimit = new Uint8Array(new ArrayBuffer(8), 0, 8)
    Object.defineProperty(atLimit, 'byteLength', { value: MAX_IMPORT_BUFFER_BYTES })
    expect(importBufferRefusal(file(atLimit))).toBeNull()
    expect(importBufferRefusal(file(new ArrayBuffer(0)))).toBe('The audio to import is empty.')
  })

  it('leaves everything that is not bytes for the main process to name', () => {
    for (const value of [undefined, null, 'x', 7, {}, file('bytes'), file(undefined), file([1, 2, 3])]) {
      expect(importBufferRefusal(value)).toBeNull()
    }
  })
})

describe('API_SHAPE', () => {
  it('lists the library calls added for playlists and kept downloads, each on its own channel', () => {
    for (const method of ['addToPlaylist', 'removeFromPlaylist', 'listKeptDownloads', 'dismissKeptDownloads'] as const) {
      expect(API_SHAPE.library).toContain(method)
    }
    const channels = Object.entries(API_SHAPE).flatMap(([namespace, methods]) => methods.map((method) => channelOf(namespace, method)))
    expect(new Set(channels).size).toBe(channels.length)
  })

  it('has the onboarding namespace of the tutorial', () => {
    expect(API_SHAPE.onboarding).toEqual(['get', 'update'])
  })

  it('has the read-only diagnostics namespace the memory measurements sample through', () => {
    expect(API_SHAPE.diagnostics).toEqual(['getMemory'])
  })

  it('has the five calls of opt-in usage reporting, and no more: one of them records, and it takes a name only', () => {
    expect(API_SHAPE.usage).toEqual(['getPrivacy', 'setConsent', 'resetLocal', 'privacyOpened', 'record'])
  })
})
