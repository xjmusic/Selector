import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { exit: vi.fn() } }))

const { smokeOnly } = await import('./smoke')

describe('smokeOnly (SELECTOR_SMOKE_ONLY)', () => {
  it('runs every check when unset or empty', () => {
    expect(smokeOnly(undefined)).toBeNull()
    expect(smokeOnly('')).toBeNull()
    expect(smokeOnly(' , ')).toBeNull()
  })

  it('names the checks to run, comma-separated, spaces ignored', () => {
    expect(smokeOnly('codec-support')).toEqual(['codec-support'])
    expect(smokeOnly(' codec-support, boot ,')).toEqual(['codec-support', 'boot'])
  })
})
