import { describe, expect, it } from 'vitest'
import { availableMemoryBytes } from './availableMemory'

const MB = 1_000_000

describe('availableMemoryBytes', () => {
  it('takes os.freemem() as it is on Windows and Linux', () => {
    const never = () => {
      throw new Error('not asked off macOS')
    }
    expect(availableMemoryBytes('win32', 900 * MB, never)).toBe(900 * MB)
    expect(availableMemoryBytes('linux', 1200 * MB, never)).toBe(1200 * MB)
  })

  it("counts on macOS what Electron's system memory info calls free (KiB), which includes reclaimable pages", () => {
    // What the macOS runner showed: 107 MB free by libuv, about 3 GiB available.
    expect(availableMemoryBytes('darwin', 107 * MB, () => ({ free: 3 * 1024 * 1024 }))).toBe(3 * 1024 ** 3)
  })

  it('never reports less than os.freemem(), and falls back to it when Electron has no figure', () => {
    expect(availableMemoryBytes('darwin', 500 * MB, () => ({ free: 100 }))).toBe(500 * MB)
    expect(availableMemoryBytes('darwin', 500 * MB, () => null)).toBe(500 * MB)
    expect(availableMemoryBytes('darwin', 500 * MB, () => ({ free: Number.NaN }))).toBe(500 * MB)
    expect(
      availableMemoryBytes('darwin', 500 * MB, () => {
        throw new Error('no metrics yet')
      }),
    ).toBe(500 * MB)
  })
})
