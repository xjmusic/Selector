import { describe, expect, it } from 'vitest'
import { parseVideoTitle } from '../providers/youtubeTitle'
import { RecordMatcher, sameArtistAndTitle } from './trackMatching'

describe('sameArtistAndTitle', () => {
  it('needs the same title and one artist in common', () => {
    expect(sameArtistAndTitle({ title: 'Cola', artists: ['CamelPhat', 'Elderbrook'] }, { title: 'cola', artists: ['Elderbrook'] })).toBe(true)
    expect(sameArtistAndTitle({ title: 'Déjà Vu', artists: ['Beyoncé'] }, { title: 'Deja Vu', artists: ['beyonce', 'Jay-Z'] })).toBe(true)
    expect(sameArtistAndTitle({ title: 'Cola', artists: ['CamelPhat'] }, { title: 'Cola', artists: ['Someone Else'] })).toBe(false)
    expect(sameArtistAndTitle({ title: 'Cola', artists: ['CamelPhat'] }, { title: 'Cola (Remix)', artists: ['CamelPhat'] })).toBe(false)
    expect(sameArtistAndTitle({ title: 'Intro', artists: [] }, { title: 'Intro', artists: [] })).toBe(false)
  })

  it('matches an act with an ampersand in its name against the same act split in two, in both directions', () => {
    // YouTube "Artist - Title" uploads are split on "&"; Spotify reports the act as one artist.
    const youtube = parseVideoTitle('Above & Beyond - Sun & Moon (Official Video)', 'Above & Beyond')
    expect(youtube).toEqual({ title: 'Sun & Moon', artists: ['Above', 'Beyond'] })
    const spotify = { title: 'Sun & Moon', artists: ['Above & Beyond'] }
    expect(sameArtistAndTitle(spotify, youtube)).toBe(true)
    expect(sameArtistAndTitle(youtube, spotify)).toBe(true)
    expect(sameArtistAndTitle({ title: 'End Credits', artists: ['Chase and Status'] }, { title: 'End Credits', artists: ['Chase', 'Status'] })).toBe(true)
    // Half a name is still not the act.
    expect(sameArtistAndTitle(spotify, { title: 'Sun & Moon', artists: ['Above'] })).toBe(false)
    expect(sameArtistAndTitle(spotify, { title: 'Sun & Moon', artists: ['Beyond', 'Above'] })).toBe(false)
  })
})

describe('RecordMatcher', () => {
  it('finds the Spotify record for a YouTube upload of an ampersand-named act, so no second wanted record is made', () => {
    const now = '2026-12-13T10:00:00.000Z'
    const record = {
      id: 'r1',
      title: 'Sun & Moon',
      artists: ['Above & Beyond'],
      sources: [{ provider: 'spotify' as const, trackId: 's1', playlistIds: ['p1'] }],
      prep: { markers: [], confirmed: false },
      createdAt: now,
      updatedAt: now,
    }
    const matcher = new RecordMatcher([record])
    const parsed = parseVideoTitle('Above & Beyond - Sun & Moon (Official Video)', 'Above & Beyond')
    expect(matcher.find({ provider: 'youtube', trackId: 'v1', ...parsed })).toBe(record)
    expect(matcher.find({ provider: 'youtube', trackId: 'v2', title: 'Sun & Moon', artists: ['Someone Else'] })).toBeUndefined()
  })
})
