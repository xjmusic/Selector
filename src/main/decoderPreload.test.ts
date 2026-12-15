import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DECODER_DONE_CHANNEL, DECODER_JOB_CHANNEL, DECODER_JOB_KEY, DECODER_READY_CHANNEL } from '@shared/decoder'

const ROOT = join(__dirname, '..', '..')
const source = readFileSync(join(ROOT, 'src', 'preload', 'decoder.ts'), 'utf8')

describe("the decode helper's preload (src/preload/decoder.ts)", () => {
  it("imports nothing but 'electron', so the sandboxed helper can load it as one file", () => {
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((match) => match[1])
    expect(imports).toEqual(['electron'])
    expect(source).not.toMatch(/\bimport\(/)
  })

  it('uses the channel names of src/shared/decoder.ts', () => {
    for (const name of [DECODER_JOB_CHANNEL, DECODER_READY_CHANNEL, DECODER_DONE_CHANNEL, DECODER_JOB_KEY]) {
      expect(source).toContain(`'${name}'`)
    }
  })

  it('is built by the main build, beside the main process, and loaded from there', () => {
    const config = readFileSync(join(ROOT, 'electron.vite.config.ts'), 'utf8')
    expect(config).toMatch(/decoderPreload: resolve\(__dirname, 'src\/preload\/decoder\.ts'\)/)
    expect(readFileSync(join(__dirname, 'decoderWindow.ts'), 'utf8')).toMatch(/join\(__dirname, 'decoderPreload\.js'\)/)
  })
})
