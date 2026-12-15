/**
 * Golden test of the WAV/AIFF decoders against an independent decoder: ffmpeg writes the files and decodes them to
 * 32-bit float, and both the whole-file decoders and the windowed (ranged-read) decoder must match it sample for
 * sample (issue #16, step 4). Here rather than beside src/dsp/pcmWindow.test.ts because it runs a process and reads
 * files, which only the Node half of the project is typed for. Skipped where ffmpeg is not on PATH (it is on the
 * development machines, where verify:formats and verify:memory need it; CI's unit job does not install it).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodePcmFile } from '@dsp/decode'
import { decodePcmWindow, memoryRangeReader } from '@dsp/pcmWindow'
import { expectSameChannels } from '@dsp/testing/sameChannels'

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

describe.skipIf(!hasFfmpeg)('golden against ffmpeg', () => {
  const dir = hasFfmpeg ? mkdtempSync(join(tmpdir(), 'selector-pcm-golden-')) : ''
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  const source = (): string => {
    const path = join(dir, 'source.wav')
    // Five seconds of stereo noise and tones at full scale, in 64-bit float so every target format rounds from it.
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=5:c=pink:r=44100:a=0.9', '-f', 'lavfi', '-i', 'sine=f=997:d=5:r=44100', '-filter_complex', '[0][1]amerge=inputs=2', '-c:a', 'pcm_f64le', path])
    return path
  }
  const FORMATS: [string, string, string[]][] = [
    ['WAV 16-bit', 'wav', ['-c:a', 'pcm_s16le']],
    ['WAV 24-bit', 'wav', ['-c:a', 'pcm_s24le']],
    ['WAV 32-bit int', 'wav', ['-c:a', 'pcm_s32le']],
    ['WAV 32-bit float', 'wav', ['-c:a', 'pcm_f32le']],
    ['WAV 16-bit mono', 'wav', ['-c:a', 'pcm_s16le', '-ac', '1']],
    ['AIFF 16-bit', 'aiff', ['-c:a', 'pcm_s16be']],
    ['AIFF 24-bit', 'aiff', ['-c:a', 'pcm_s24be']],
    ['AIFF 32-bit int', 'aiff', ['-c:a', 'pcm_s32be']],
    ['AIFF 16-bit mono', 'aiff', ['-c:a', 'pcm_s16be', '-ac', '1']],
    ['AIFC sowt 16-bit', 'aifc', ['-c:a', 'pcm_s16le']],
    ['AIFC 32-bit float', 'aifc', ['-c:a', 'pcm_f32be']],
  ]
  let src = ''
  it.each(FORMATS)('%s', async (name, extension, codec) => {
    if (!src) src = source()
    const path = join(dir, `${name.replace(/\W+/g, '_')}.${extension}`)
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, ...codec, ...(extension === 'aifc' ? ['-f', 'aiff'] : []), path])
    const raw = join(dir, `${name.replace(/\W+/g, '_')}.f32`)
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path, '-f', 'f32le', '-c:a', 'pcm_f32le', raw])
    const file = new Uint8Array(readFileSync(path))
    const interleaved = new Float32Array(new Uint8Array(readFileSync(raw)).slice().buffer)
    const full = decodePcmFile(file)
    const channelCount = full.channels.length
    const frames = interleaved.length / channelCount
    expect(full.channels[0].length).toBe(frames)
    const golden = Array.from({ length: channelCount }, (_, c) => Float32Array.from({ length: frames }, (_, i) => interleaved[i * channelCount + c]))
    expectSameChannels(full.channels, golden)
    for (const [start, end] of [
      [0, frames],
      [12345, 98765],
      [frames - 4410, frames],
    ]) {
      const window = await decodePcmWindow(memoryRangeReader(file, 65536), { start, end })
      expectSameChannels(
        window.channels,
        golden.map((channel) => channel.slice(start, end)),
      )
    }
    // The AIFC cases really are AIFF-C, and the little-endian one really is 'sowt'.
    if (extension === 'aifc') expect(Buffer.from(file.subarray(8, 12)).toString('latin1')).toBe('AIFC')
    if (name.includes('sowt')) expect(Buffer.from(file).includes('sowt')).toBe(true)
  })
})
