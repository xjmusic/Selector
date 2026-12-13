import { describe, expect, it } from 'vitest'
import type { Playlist } from '@shared/types'
import { addTargets, describeAdded, removablePlaylist, toggleSelection, visibleSelection } from './playlistMembership'

const playlist = (id: string, provider: Playlist['provider'], recordIds: string[]): Playlist => ({ id, provider, name: id, recordIds, syncEnabled: provider !== 'local' })

describe('addTargets', () => {
  const playlists = [playlist('synced', 'spotify', ['a']), playlist('one', 'local', ['a', 'b']), playlist('two', 'local', [])]

  it('offers local playlists only, with how many of the chosen records each would gain', () => {
    expect(addTargets(playlists, ['a', 'b', 'c']).map((t) => [t.playlist.id, t.missing])).toEqual([
      ['one', 1],
      ['two', 3],
    ])
    expect(addTargets(playlists, ['a']).map((t) => t.missing)).toEqual([0, 1])
    expect(addTargets([playlists[0]], ['a'])).toEqual([])
  })
})

describe('removablePlaylist', () => {
  it('is the shown playlist only when it is a local one', () => {
    const local = playlist('one', 'local', [])
    expect(removablePlaylist(local)).toBe(local)
    expect(removablePlaylist(playlist('s', 'youtube', []))).toBeUndefined()
    expect(removablePlaylist(undefined)).toBeUndefined()
  })
})

describe('toggleSelection', () => {
  const visible = ['a', 'b', 'c', 'd', 'e']

  it('toggles one row', () => {
    const one = toggleSelection(new Set(), visible, 'b', null, false)
    expect([...one]).toEqual(['b'])
    expect([...toggleSelection(one, visible, 'b', 'b', false)]).toEqual([])
  })

  it('with shift, takes the whole range from the row clicked before, in either direction', () => {
    const start = new Set(['b'])
    expect([...toggleSelection(start, visible, 'd', 'b', true)].sort()).toEqual(['b', 'c', 'd'])
    expect([...toggleSelection(new Set(['d']), visible, 'a', 'd', true)].sort()).toEqual(['a', 'b', 'c', 'd'])
    // Shift-clicking a selected row clears the range instead.
    expect([...toggleSelection(new Set(['a', 'b', 'c', 'd']), visible, 'c', 'a', true)]).toEqual(['d'])
  })

  it('falls back to one row when the anchor is no longer shown', () => {
    expect([...toggleSelection(new Set(), visible, 'c', 'gone', true)]).toEqual(['c'])
    expect([...toggleSelection(new Set(), visible, 'c', null, true)]).toEqual(['c'])
  })

  it('does not change the set it was given', () => {
    const before = new Set(['a'])
    toggleSelection(before, visible, 'b', 'a', true)
    expect([...before]).toEqual(['a'])
  })
})

describe('visibleSelection', () => {
  it('keeps only rows that are shown, in the order shown', () => {
    expect(visibleSelection(new Set(['z', 'c', 'a']), ['a', 'b', 'c'])).toEqual(['a', 'c'])
  })
})

describe('describeAdded', () => {
  it('says what happened, including what was already there', () => {
    expect(describeAdded('Crate', 3, 3)).toBe('Added 3 records to "Crate"')
    expect(describeAdded('Crate', 1, 1)).toBe('Added 1 record to "Crate"')
    expect(describeAdded('Crate', 3, 2)).toBe('Added 2 records to "Crate" (1 already there)')
    expect(describeAdded('Crate', 1, 0)).toBe('Already in "Crate"')
    expect(describeAdded('Crate', 4, 0)).toBe('All 4 records are already in "Crate"')
  })
})
