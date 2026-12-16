import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * The reduced-motion rule of base.css (issue #16 step 10f). It used to shorten every transition and animation to 1 ms,
 * which keeps them: with transition-property's default of "all", every style change started a transition, and in the
 * hidden window (content-visibility: hidden) those never finished and asked for a frame at every vsync for hours.
 * The rule must switch them off, not shorten them.
 */
// Here rather than beside base.css: the renderer's tests are type-checked without Node's types, and this reads a file.
const css = readFileSync(new URL('../src/renderer/src/styles/base.css', import.meta.url), 'utf8')

describe('base.css prefers-reduced-motion', () => {
  const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''

  it('switches transitions off and lets an animation run no time, once', () => {
    expect(block).toMatch(/transition:\s*none\s*!important/)
    expect(block).toMatch(/animation-duration:\s*0s\s*!important/)
    expect(block).toMatch(/animation-iteration-count:\s*1\s*!important/)
  })

  it('sets no non-zero duration', () => {
    expect(block).not.toMatch(/duration:\s*(?!0s)[\d.]+m?s/)
  })
})
