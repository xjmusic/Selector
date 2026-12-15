import { expect } from 'vitest'

/**
 * Tests only. Sample for sample, bit for bit: a windowed decode must not differ from the whole decode (or from the
 * golden decoder) by a single LSB. Compares the bits, so -0 and 0, or two NaNs, are told apart exactly as stored.
 */
export function expectSameChannels(actual: readonly Float32Array[], expected: readonly Float32Array[]): void {
  expect(actual.length).toBe(expected.length)
  for (let c = 0; c < expected.length; c++) {
    expect(actual[c].length).toBe(expected[c].length)
    const a = new Uint32Array(actual[c].buffer, actual[c].byteOffset, actual[c].length)
    const b = new Uint32Array(expected[c].buffer, expected[c].byteOffset, expected[c].length)
    let first = -1
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        first = i
        break
      }
    }
    // One expect per channel, not per sample: a per-sample expect over a million samples takes minutes.
    expect(first === -1 ? 'identical' : `channel ${c} differs first at sample ${first}: ${actual[c][first]} vs ${expected[c][first]}`).toBe('identical')
  }
}
