import { describe, expect, it } from 'vitest'
import type { ImportSkip } from '@shared/types'
import { summariseImport } from './importSummary'

const ids = (count: number): string[] => Array.from({ length: count }, (_, i) => `r${i}`)
const skip = (reason: ImportSkip['reason'], times = 1): ImportSkip[] => Array.from({ length: times }, (_, i) => ({ name: `${reason}-${i}`, reason }))

describe('summariseImport', () => {
  it('says what arrived and, by reason, what did not', () => {
    const summary = summariseImport({ imported: ids(12), skipped: [...skip('not-audio', 5), ...skip('empty'), ...skip('duplicate')], cancelled: false })
    expect(summary.headline).toBe('Imported 12.')
    expect(summary.skippedLine).toBe('Skipped 7: 1 already in your library, 1 empty, 5 not audio.')
    expect(summary).toMatchObject({ imported: 12, skipped: 7, tone: 'warn' })
  })

  it('is quiet about a clean import, and about cover art and re-imports', () => {
    expect(summariseImport({ imported: ids(3), skipped: [], cancelled: false })).toEqual({ headline: 'Imported 3.', tone: 'ok', imported: 3, skipped: 0 })
    expect(summariseImport({ imported: ids(3), skipped: [...skip('not-audio', 2), ...skip('duplicate')], cancelled: false }).tone).toBe('ok')
    expect(summariseImport({ imported: ids(3), skipped: skip('unsupported'), cancelled: false }).tone).toBe('warn')
  })

  it('does not pretend when nothing came of it', () => {
    expect(summariseImport({ imported: [], skipped: [], cancelled: false }).headline).toBe('Nothing was imported: there were no audio files there.')
    const all = summariseImport({ imported: [], skipped: skip('duplicate', 4), cancelled: false })
    expect(all.headline).toBe('Nothing was imported.')
    expect(all.skippedLine).toBe('Skipped 4: 4 already in your library.')
    expect(all.tone).toBe('warn')
  })

  it('says where the files of what arrived are now', () => {
    expect(summariseImport({ imported: ids(3), skipped: [], cancelled: false, mode: 'reference' }).placeLine).toBe('The files stay where they are.')
    expect(summariseImport({ imported: ids(3), skipped: [], cancelled: false, mode: 'copy' }).placeLine).toBe('The files were copied into your library.')
    expect(summariseImport({ imported: ids(3), skipped: [], cancelled: false, mode: 'reference', copiedAnyway: 1 }).placeLine).toBe('The files stay where they are. 1 on a network share was copied into your library.')
    expect(summariseImport({ imported: ids(2), skipped: [], cancelled: false, mode: 'reference', copiedAnyway: 2 }).placeLine).toBe('They are on a network share, so they were copied into your library.')
    // Nothing arrived: there is no place to speak of.
    expect(summariseImport({ imported: [], skipped: skip('duplicate', 2), cancelled: false, mode: 'reference' }).placeLine).toBeUndefined()
  })

  it('counts the one line that stands for everything a cancel left out', () => {
    const summary = summariseImport({ imported: ids(40), skipped: [{ name: '460 files', reason: 'cancelled', count: 460 }, ...skip('damaged')], cancelled: true })
    expect(summary.headline).toBe('Import cancelled. 40 imported before that.')
    expect(summary.skippedLine).toBe('Skipped 461: 1 damaged or not really audio, 460 left out when you cancelled.')
    expect(summariseImport({ imported: [], skipped: [], cancelled: true }).headline).toBe('Import cancelled. Nothing was imported.')
  })
})
