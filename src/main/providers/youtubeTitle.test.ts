import { describe, expect, it } from 'vitest'
import { channelAsArtist, parseVideoTitle, splitArtists, stripVideoDecoration } from './youtubeTitle'

describe('parseVideoTitle', () => {
  const cases: [video: string, channel: string | undefined, artists: string[], title: string][] = [
    ['Daft Punk - Around The World (Official Video)', 'Daft Punk', ['Daft Punk'], 'Around The World'],
    ['Bicep - Glue [Official Music Video]', 'BICEP', ['Bicep'], 'Glue'],
    ['Moderat – Bad Kingdom [HD]', 'Monkeytown', ['Moderat'], 'Bad Kingdom'],
    ['Stardust — Music Sounds Better With You (Official Audio) [4K]', 'Stardust', ['Stardust'], 'Music Sounds Better With You'],
    ['Eric Prydz - Opus (Original Mix)', 'Pryda', ['Eric Prydz'], 'Opus (Original Mix)'],
    ['Fisher - Losing It (Extended Mix) [Official Visualizer]', 'FISHER', ['Fisher'], 'Losing It (Extended Mix)'],
    ['Âme - Rej (Original Mix) (HQ)', 'Innervisions', ['Âme'], 'Rej (Original Mix)'],
    ['CamelPhat & Elderbrook - Cola (Lyric Video)', 'Defected', ['CamelPhat', 'Elderbrook'], 'Cola'],
    ['Disclosure, Sam Smith - Latch', 'Disclosure', ['Disclosure', 'Sam Smith'], 'Latch'],
    ['Skrillex feat. Sirah - Bangarang', 'Skrillex', ['Skrillex', 'Sirah'], 'Bangarang'],
    ['Bonobo ft. Rhye - Break Apart', 'Bonobo', ['Bonobo', 'Rhye'], 'Break Apart'],
    ['Peggy Gou x Lenny Kravitz - I Believe In Love Again', 'Peggy Gou', ['Peggy Gou', 'Lenny Kravitz'], 'I Believe In Love Again'],
    ['Justice vs. Simian - We Are Your Friends', 'Ed Banger', ['Justice', 'Simian'], 'We Are Your Friends'],
    ['Adam Beyer - Your Mind | Drumcode', 'Drumcode', ['Adam Beyer'], 'Your Mind'],
    ['Rüfüs Du Sol - Innerbloom (What So Not Remix)', 'RÜFÜS DU SOL', ['Rüfüs Du Sol'], 'Innerbloom (What So Not Remix)'],
    ['Tame Impala - "Let It Happen" (Official Audio)', 'Tame Impala', ['Tame Impala'], 'Let It Happen'],
    ['Artist - Title - Part Two (Official Video)', 'Someone', ['Artist'], 'Title - Part Two'],
    // No "Artist - Title": the uploading channel is the best available artist.
    ['Windowlicker', 'Aphex Twin', ['Aphex Twin'], 'Windowlicker'],
    ['Strobe (Official Audio)', 'deadmau5', ['deadmau5'], 'Strobe'],
    ['One More Time (Official Video) | Live', undefined, [], 'One More Time (Official Video) | Live'.replace(' (Official Video)', '')],
    // Auto-generated Topic channels: the title is verbatim, even with a dash in it.
    ['Xtal', 'Aphex Twin - Topic', ['Aphex Twin'], 'Xtal'],
    ['Blue Monday - 2011 Remaster', 'New Order - Topic', ['New Order'], 'Blue Monday - 2011 Remaster'],
    ['Opus (Four Tet Remix)', 'Eric Prydz - Topic', ['Eric Prydz'], 'Opus (Four Tet Remix)'],
    // A hyphen without spaces is part of a name, not a separator.
    ['Jay-Z', 'Hip Hop', ['Hip Hop'], 'Jay-Z'],
    ['', 'Channel', ['Channel'], 'Untitled'],
  ]

  it.each(cases)('%s (channel: %s)', (video, channel, artists, title) => {
    expect(parseVideoTitle(video, channel)).toEqual({ artists, title })
  })
})

describe('title helpers', () => {
  it('strips only video decoration', () => {
    expect(stripVideoDecoration('Song (Official Video) (Radio Edit) [HD] {Free Download}')).toBe('Song (Radio Edit)')
    expect(stripVideoDecoration('Song (Live at Fabric)')).toBe('Song (Live at Fabric)')
    expect(stripVideoDecoration('Song (feat. Someone)')).toBe('Song (feat. Someone)')
    expect(stripVideoDecoration('Song ()')).toBe('Song ()')
  })

  it('removes the Topic suffix from channel names', () => {
    expect(channelAsArtist('Aphex Twin - Topic')).toBe('Aphex Twin')
    expect(channelAsArtist('Topic Records')).toBe('Topic Records')
    expect(channelAsArtist('  ')).toBeUndefined()
    expect(channelAsArtist(undefined)).toBeUndefined()
  })

  it('splits credits on the usual joiners only', () => {
    expect(splitArtists('A, B & C feat. D')).toEqual(['A', 'B', 'C', 'D'])
    expect(splitArtists('Florence and the Machine')).toEqual(['Florence and the Machine'])
    expect(splitArtists('Xavier Rudd')).toEqual(['Xavier Rudd'])
  })
})
