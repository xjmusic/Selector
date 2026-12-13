import { describe, expect, it } from 'vitest'
import { parseStoredNav, pruneNav } from './nav'

describe('the view remembered between launches', () => {
  it('reads back exactly what was stored', () => {
    expect(parseStoredNav(JSON.stringify({ screen: 'perform', playlistId: 'p1', recordId: 'r1' }))).toEqual({ screen: 'perform', playlistId: 'p1', recordId: 'r1' })
    expect(parseStoredNav(JSON.stringify({ screen: 'library' }))).toEqual({ screen: 'library' })
  })

  it('ignores anything it does not recognise instead of failing the start', () => {
    expect(parseStoredNav(null)).toBeNull()
    expect(parseStoredNav('')).toBeNull()
    expect(parseStoredNav('{not json')).toBeNull()
    expect(parseStoredNav('"perform"')).toBeNull()
    expect(parseStoredNav(JSON.stringify({ screen: 'admin' }))).toBeNull()
    // Ids of the wrong type or absurd length are dropped; the screen is still worth restoring.
    expect(parseStoredNav(JSON.stringify({ screen: 'prepare', playlistId: 7, recordId: 'x'.repeat(500) }))).toEqual({ screen: 'prepare' })
  })

  it('drops a playlist or record that is no longer in the library', () => {
    const existing = { playlistIds: new Set(['p1']), recordIds: new Set(['r1']) }
    expect(pruneNav({ screen: 'library', playlistId: 'p1', recordId: 'r1' }, existing)).toEqual({ screen: 'library', playlistId: 'p1', recordId: 'r1' })
    expect(pruneNav({ screen: 'library', playlistId: 'gone', recordId: 'r1' }, existing)).toEqual({ screen: 'library', recordId: 'r1' })
    expect(pruneNav({ screen: 'prepare', playlistId: 'p1', recordId: 'gone' }, existing)).toEqual({ screen: 'prepare', playlistId: 'p1' })
  })
})
