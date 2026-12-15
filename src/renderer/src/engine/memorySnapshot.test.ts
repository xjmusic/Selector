import { describe, expect, it } from 'vitest'
import { engineMemoryTotals } from './memorySnapshot'

describe('engineMemoryTotals (the memory probe breakdown)', () => {
  it('adds the bytes of each owner separately', () => {
    expect(
      engineMemoryTotals({
        prepared: [
          { recordId: 'a', bytes: 100, waiting: true },
          { recordId: 'b', bytes: 50, waiting: false },
        ],
        decks: [
          { recordId: 'c', bytes: 1000, state: 'audible' },
          { recordId: 'd', bytes: 900, state: 'releasing' },
        ],
        preparing: [{ recordId: 'e', title: 'E', format: 'mp3', stage: 'decoding', fileBytes: 20, decodedBytes: 0 }],
      }),
    ).toEqual({ preparedBytes: 150, deckBytes: 1900, preparingBytes: 20 })
  })

  it('counts a preparation as its file until decoded, then as its decoded record', () => {
    const job = { recordId: 'e', title: 'E', format: 'm4a' }
    const queued = engineMemoryTotals({ prepared: [], decks: [], preparing: [{ ...job, stage: 'queued', fileBytes: 0, decodedBytes: 0 }] })
    const stretching = engineMemoryTotals({ prepared: [], decks: [], preparing: [{ ...job, stage: 'stretching', fileBytes: 0, decodedBytes: 230_400_000 }] })
    expect(queued.preparingBytes).toBe(0)
    expect(stretching.preparingBytes).toBe(230_400_000)
  })

  it('is all zeros for an idle engine', () => {
    expect(engineMemoryTotals({ prepared: [], decks: [], preparing: [] })).toEqual({ preparedBytes: 0, deckBytes: 0, preparingBytes: 0 })
  })
})
