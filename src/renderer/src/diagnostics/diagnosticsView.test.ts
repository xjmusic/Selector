import { describe, expect, it } from 'vitest'
import { AudioMemoryLedger, MB, budgetFor } from '../engine/memoryBudget'
import type { ProcessMemorySample } from '@shared/types'
import { diagnosticsView } from './diagnosticsView'

const GIB = 1024 ** 3

describe('diagnosticsView', () => {
  it('says how much audio memory is held against the limit, the peak, the tier and the processes', () => {
    const ledger = new AudioMemoryLedger(budgetFor(64 * GIB))
    ledger.add({ id: 'a', kind: 'deck', bytes: 199 * MB })
    ledger.add({ id: 'b', kind: 'preparing', bytes: 232 * MB })
    ledger.release('b')
    ledger.add({ id: 'c', kind: 'deck', bytes: 13 * MB })
    const processes: ProcessMemorySample[] = [
      { atMs: 0, type: 'Browser', pid: 1, workingSetBytes: 90 * MB, privateBytes: 80 * MB },
      { atMs: 0, type: 'Tab', pid: 2, appWindow: true, workingSetBytes: 400 * MB, privateBytes: 318 * MB },
    ]
    const view = diagnosticsView(ledger.snapshot(), processes)
    expect(view.headline).toBe('Audio memory 212 of 1,058 MB · peak 431 MB this session')
    expect(view.tier).toBe('Standard tier: 64.0 GiB of memory installed')
    expect(view.processes).toBe('This window 318 MB · whole app 398 MB (private bytes)')
    expect(view.parts).toEqual([{ label: 'Decks (playing, or next up)', value: '212 MB' }])
    expect(view.counters).toEqual([
      'Loads that waited: none of 0',
      'Records let go to make room: 0',
      'Times over the budget: 0',
      'Loads through the built-in decoder (its working memory is not counted above): 0',
    ])
  })

  it('says when the tier was forced, and copes without process figures or with the working set only', () => {
    const ledger = new AudioMemoryLedger(budgetFor(null, 'low'))
    const view = diagnosticsView(ledger.snapshot(), null)
    expect(view.tier).toBe('Low-memory tier (forced for a test; installed memory unknown)')
    expect(view.processes).toBeNull()
    expect(view.parts).toEqual([])
    const linux = diagnosticsView(ledger.snapshot(), [{ atMs: 0, type: 'Tab', pid: 2, workingSetBytes: 250 * MB }])
    expect(linux.processes).toBe('whole app 250 MB (working set)')
  })

  it('names what is loading now and the waits', async () => {
    const ledger = new AudioMemoryLedger(budgetFor(16 * GIB))
    const admission = await ledger.admit({ entry: { id: 'p', kind: 'preparing', bytes: 0, title: 'Low Tide' }, priority: 'deck', platformDecode: true })
    const view = diagnosticsView(ledger.snapshot(), [])
    expect(view.counters[0]).toBe('Loading now: "Low Tide"')
    expect(view.counters).toContain('Loads through the built-in decoder (its working memory is not counted above): 1')
    admission.done()
  })
})
