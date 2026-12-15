import { describe, expect, it } from 'vitest'
import { availableMemory, memoryStatusBytes } from './availableMemory'

const MB = 1_000_000
const GB = 1_000_000_000

describe('memoryStatusBytes', () => {
  it('turns the kernel percentage into bytes of the installed memory', () => {
    expect(memoryStatusBytes('63\n', 7 * GB)).toBe(4.41 * GB)
    expect(memoryStatusBytes('0', 8 * GB)).toBe(0)
  })

  it('is null for anything that is not a percentage', () => {
    expect(memoryStatusBytes('', 8 * GB)).toBeNull()
    expect(memoryStatusBytes('sysctl: unknown oid', 8 * GB)).toBeNull()
    expect(memoryStatusBytes('101', 8 * GB)).toBeNull()
    expect(memoryStatusBytes('-5', 8 * GB)).toBeNull()
    expect(memoryStatusBytes('50', 0)).toBeNull()
  })
})

describe('availableMemory', () => {
  it('is os.freemem() itself off macOS', () => {
    const freemem = (): number => 900 * MB
    expect(availableMemory({ platform: 'win32', freemem, totalmem: () => 16 * GB })).toBe(freemem)
    expect(availableMemory({ platform: 'linux', freemem, totalmem: () => 16 * GB })).toBe(freemem)
  })

  it('on macOS reads the kernel figure in the background, at most once a second, and never reports less than os.freemem()', async () => {
    let clock = 0
    let reads = 0
    let answer = Promise.resolve('50')
    const available = availableMemory({
      platform: 'darwin',
      freemem: () => 100 * MB,
      totalmem: () => 7 * GB,
      readLevel: () => {
        reads++
        return answer
      },
      now: () => clock,
    })
    // The first look starts a read and has only os.freemem() (what the gate then looks at again 250 ms later).
    expect(available()).toBe(100 * MB)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(available()).toBe(3.5 * GB)
    expect(reads).toBe(1)
    clock = 1000
    answer = Promise.resolve('1')
    available()
    for (let i = 0; i < 3; i++) await Promise.resolve()
    expect(reads).toBe(2)
    // 1% of 7 GB is less than the free pages: the larger counts.
    expect(available()).toBe(100 * MB)
  })

  it('falls back to os.freemem() when sysctl fails', async () => {
    const available = availableMemory({ platform: 'darwin', freemem: () => 120 * MB, totalmem: () => 7 * GB, readLevel: () => Promise.reject(new Error('ENOENT')), now: () => 0 })
    available()
    for (let i = 0; i < 3; i++) await Promise.resolve()
    expect(available()).toBe(120 * MB)
  })
})
