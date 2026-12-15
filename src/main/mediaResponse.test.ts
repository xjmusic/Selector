import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { artworkUrl, audioUrl } from '@shared/ipc'
import { parseRange, serveAudio, type AudioLocator } from './mediaResponse'
import { asHttpUrl, asId } from './validate'

describe('parseRange', () => {
  it('parses the three single-range forms', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 })
    expect(parseRange('bytes=990-2000', 1000)).toEqual({ start: 990, end: 999 })
    // The range unit is case-insensitive (RFC 9110 section 14.1).
    expect(parseRange('Bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
  })

  it('distinguishes "serve everything" from "unsatisfiable"', () => {
    expect(parseRange(null, 1000)).toBeNull()
    expect(parseRange('items=0-5', 1000)).toBeNull()
    expect(parseRange('bytes=0-5,10-20', 1000)).toBeNull()
    expect(parseRange('bytes=-', 1000)).toBeNull()
    expect(parseRange('bytes=9-3', 1000)).toBeNull()
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable')
  })
})

describe('serveAudio', () => {
  let dir: string
  let library: AudioLocator
  const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251))

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'selector-media-test-'))
    writeFileSync(join(dir, 'song.flac'), content)
    const paths: Record<string, string> = {
      'rec-1': join(dir, 'song.flac'),
      'rec-missing-file': join(dir, 'gone.mp3'),
      'rec-dir': dir,
    }
    writeFileSync(join(dir, 'cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    writeFileSync(join(dir, 'cover.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const art: Record<string, string> = { 'rec-1': join(dir, 'cover.png'), 'rec-svg': join(dir, 'cover.svg'), 'rec-missing-file': join(dir, 'cover.jpg') }
    library = { audioPathOf: (id) => paths[id] ?? null, artworkPathOf: (id) => art[id] ?? null }
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const get = (url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> =>
    serveAudio(new Request(url, { method, headers }), library)

  it('serves cover art by record id, as an image and nothing else', async () => {
    const response = await get(artworkUrl('rec-1', '2026-12-13T00:00:00.000Z'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    expect((await get(artworkUrl('rec-1'), {}, 'HEAD')).headers.get('content-length')).toBe('7')
    // No art, art whose file is gone, a type the library never stores, and a URL that tries to name a path.
    expect((await get(artworkUrl('rec-dir'))).status).toBe(404)
    expect((await get(artworkUrl('rec-missing-file'))).status).toBe(404)
    expect((await get(artworkUrl('rec-svg'))).status).toBe(404)
    expect((await get('selector-media://art/rec-1/extra')).status).toBe(404)
    expect((await get('selector-media://art/..%2Fcover.png')).status).toBe(404)
    // An audio-only locator (no artworkPathOf) simply has no art.
    expect((await serveAudio(new Request(artworkUrl('rec-1')), { audioPathOf: () => null })).status).toBe(404)
  })

  it('serves the whole file with type, length and CORS headers', async () => {
    const response = await get(audioUrl('rec-1', 'v2'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('audio/flac')
    expect(response.headers.get('content-length')).toBe('1000')
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(true)
  })

  it('serves byte ranges', async () => {
    const middle = await get(audioUrl('rec-1'), { Range: 'bytes=100-199' })
    expect(middle.status).toBe(206)
    expect(middle.headers.get('content-range')).toBe('bytes 100-199/1000')
    expect(middle.headers.get('content-length')).toBe('100')
    expect(Buffer.from(await middle.arrayBuffer()).equals(content.subarray(100, 200))).toBe(true)

    const tail = await get(audioUrl('rec-1'), { Range: 'bytes=-10' })
    expect(tail.headers.get('content-range')).toBe('bytes 990-999/1000')
    expect(Buffer.from(await tail.arrayBuffer()).equals(content.subarray(990))).toBe(true)

    const open = await get(audioUrl('rec-1'), { Range: 'bytes=999-' })
    expect(open.headers.get('content-length')).toBe('1')
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(Uint8Array.of(content[999]))

    const beyond = await get(audioUrl('rec-1'), { Range: 'bytes=1000-1001' })
    expect(beyond.status).toBe(416)
    expect(beyond.headers.get('content-range')).toBe('bytes */1000')
  })

  it('answers HEAD without a body', async () => {
    const response = await get(audioUrl('rec-1'), {}, 'HEAD')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('1000')
    expect(response.body).toBeNull()
  })

  it('returns 404 for unknown records, missing files and non-files', async () => {
    expect((await get(audioUrl('nope'))).status).toBe(404)
    expect((await get(audioUrl('rec-missing-file'))).status).toBe(404)
    expect((await get(audioUrl('rec-dir'))).status).toBe(404)
  })

  it('only understands selector-media://audio/<id>', async () => {
    expect((await get('selector-media://files/rec-1')).status).toBe(404)
    expect((await get('selector-media://audio/')).status).toBe(404)
    expect((await get('selector-media://audio/rec-1/extra')).status).toBe(404)
    expect((await get('selector-media://audio/%E0%A4%A')).status).toBe(400)
    expect((await get(audioUrl('rec-1'), {}, 'POST')).status).toBe(405)
  })

  it('never turns the URL into a path: traversal attempts are just unknown ids', async () => {
    const asked: string[] = []
    const spy: AudioLocator = {
      audioPathOf: (id) => {
        asked.push(id)
        return null
      },
    }
    for (const url of [
      'selector-media://audio/..%2F..%2Fsecret.mp3',
      'selector-media://audio/%2Fetc%2Fpasswd',
      'selector-media://audio/C:%5CWindows%5Cwin.ini',
    ]) {
      expect((await serveAudio(new Request(url), spy)).status).toBe(404)
    }
    expect(asked).toEqual(['../../secret.mp3', '/etc/passwd', 'C:\\Windows\\win.ini'])
  })
})

describe('validate', () => {
  it('asHttpUrl allows only http(s)', () => {
    expect(asHttpUrl('https://example.com/a?b=c', 'url')).toBe('https://example.com/a?b=c')
    expect(asHttpUrl('http://example.com', 'url')).toBe('http://example.com/')
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://host/share', 'not a url', '', 5, null]) {
      expect(() => asHttpUrl(bad, 'url')).toThrow()
    }
  })

  it('asId rejects anything that could act as a path', () => {
    expect(asId('3f2c1b9e-aaaa-4bbb-8ccc-1234567890ab', 'id')).toBeTruthy()
    for (const bad of ['..', '.', '../x', 'a/b', 'a\\b', '', ' ', 'a b', 7, undefined]) {
      expect(() => asId(bad, 'id')).toThrow()
    }
  })
})
