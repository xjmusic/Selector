import { describe, expect, it } from 'vitest'
import type { Marker, SelectorRecord } from '@shared/types'
import { flagText, formatBytes, markerFacts, markerLabels, recordFacts, sectionLabel, withLabel } from './recordFacts'

const markers: Marker[] = [
  { id: 'm-break', beat: 64, kind: 'break', label: 'acid break' },
  { id: 'm-drop', beat: 96, kind: 'drop', label: ' vocal drop ' },
  { id: 'm-plain', beat: 32, kind: 'drop' },
  { id: 'm-blank', beat: 160, kind: 'break', label: '   ' },
]

const record: SelectorRecord = {
  id: 'rec-42',
  title: 'Title',
  artists: ['Artist'],
  providerDurationMs: 421000,
  isrc: 'GBAAA2600001',
  artworkUrl: 'https://img.example/cover.jpg',
  sources: [
    { provider: 'spotify', trackId: 'sp-1', playlistIds: ['pl-1', 'pl-gone'], url: 'https://open.spotify.com/track/sp-1' },
    { provider: 'local', trackId: 'loc-1', playlistIds: [] },
  ],
  audio: {
    fileName: 'audio.flac',
    format: 'flac',
    sizeBytes: 48 * 1024 * 1024,
    importedAt: '2026-11-02T10:15:00.000Z',
    origin: 'beatport',
    beatportUrl: 'https://www.beatport.com/track/title/1',
    channels: 2,
    sampleRate: 44100,
  },
  prep: { grid: { bpm: 126, firstBeatSec: 0.1 }, meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 2 }, markers, primeDropMarkerId: 'm-drop', confirmed: true },
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-03T09:00:00.000Z',
}

describe('marker labels on the playback surface', () => {
  it('maps marker ids to the trimmed text the human typed, skipping blanks', () => {
    const labels = markerLabels(markers)
    expect([...labels]).toEqual([
      ['m-break', 'acid break'],
      ['m-drop', 'vocal drop'],
    ])
    expect(markerLabels(undefined).size).toBe(0)
  })

  it('finds the label of the marker that starts a section', () => {
    const labels = markerLabels(markers)
    expect(sectionLabel({ markerId: 'm-drop' }, labels)).toBe('vocal drop')
    expect(sectionLabel({ markerId: 'm-plain' }, labels)).toBeUndefined()
    expect(sectionLabel({}, labels)).toBeUndefined()
    expect(sectionLabel(undefined, labels)).toBeUndefined()
  })

  it('writes role and label the way Prepare does', () => {
    expect(withLabel('Prime Drop', 'vocal drop')).toBe('Prime Drop · vocal drop')
    expect(withLabel('Break', undefined)).toBe('Break')
  })

  it('fits a flag to the room its section has', () => {
    expect(flagText('DROP', 'vocal drop', 40)).toBe('DROP · vocal drop')
    expect(flagText('DROP', 'a very long label typed in Prepare', 20)).toBe('DROP · a very long…')
    expect(flagText('DROP', 'a very long label typed in Prepare', 20).length).toBeLessThanOrEqual(20)
    expect(flagText('DROP', 'vocal drop', 9)).toBe('DROP')
    expect(flagText('DROP', undefined, 40)).toBe('DROP')
  })

  it('lists every marker in playing order with bar, structural role and label', () => {
    const facts = markerFacts(record, [
      { markerId: undefined, role: 'intro' },
      { markerId: 'm-plain', role: 'drop' },
      { markerId: 'm-break', role: 'preprime-break' },
      { markerId: 'm-drop', role: 'prime-drop' },
    ])
    expect(facts).toEqual([
      { id: 'm-plain', beat: 32, bar: 8, role: 'Drop' },
      { id: 'm-break', beat: 64, bar: 16, role: 'Preprime Break', label: 'acid break' },
      { id: 'm-drop', beat: 96, bar: 24, role: 'Prime Drop', label: 'vocal drop' },
      // Not part of any section handed in: falls back to the marker's own kind.
      { id: 'm-blank', beat: 160, bar: 40, role: 'Break' },
    ])
  })
})

describe('recordFacts', () => {
  const names: Record<string, string> = { 'pl-1': 'Friday Set' }
  const facts = recordFacts(record, (id) => names[id])
  const valueOf = (term: string): string[] => facts.filter((fact) => fact.term === term).map((fact) => fact.value)

  it('carries every stored identity, provenance and file field', () => {
    expect(valueOf('ISRC')).toEqual(['GBAAA2600001'])
    expect(valueOf('Listed length')).toHaveLength(1)
    expect(valueOf('Source')).toEqual(['Spotify · sp-1 · in Friday Set', 'Local · loc-1'])
    expect(valueOf('File')).toEqual(['audio.flac · 48.0 MB · stereo'])
    expect(valueOf('Acquired')).toEqual(['Bought on Beatport · 2026-11-02 10:15 UTC'])
    expect(valueOf('Downbeat')).toEqual(['4/4 · bar lines start on record beat 2'])
    expect(valueOf('Artwork')).toEqual(['https://img.example/cover.jpg'])
    expect(valueOf('Added')).toEqual(['2026-11-01 09:00 UTC'])
    expect(valueOf('Record id')).toEqual(['rec-42'])
  })

  it('attaches the links that exist, for opening outside the app', () => {
    expect(facts.find((fact) => fact.term === 'Source')?.url).toBe('https://open.spotify.com/track/sp-1')
    expect(facts.find((fact) => fact.term === 'Acquired')?.url).toBe('https://www.beatport.com/track/title/1')
    expect(facts.filter((fact) => fact.term === 'Source')[1].url).toBeUndefined()
  })

  it('leaves out rows for fields the record does not have', () => {
    const bare = recordFacts({ id: 'r', title: 't', artists: [], sources: [], prep: { markers: [], confirmed: false }, createdAt: 'yesterday', updatedAt: '2026-11-03T09:00:00.000Z' })
    expect(bare.map((fact) => fact.term)).toEqual(['Added', 'Updated', 'Record id'])
    // An unparseable date is shown as stored.
    expect(bare[0].value).toBe('yesterday')
  })
})

describe('formatBytes', () => {
  it('scales to the unit', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 kB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(Number.NaN)).toBe('–')
  })
})
