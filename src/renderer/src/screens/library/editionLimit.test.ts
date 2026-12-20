import { describe, expect, it } from 'vitest'
import { DEMO_ARTIST, type RecordAudio, type SelectorRecord } from '@shared/types'
import { trackRoomOf } from './editionLimit'

const audio: RecordAudio = { fileName: 'a.wav', format: 'wav', sizeBytes: 1, importedAt: '2026-01-01T00:00:00.000Z', origin: 'manual' }
const own = (count: number): Pick<SelectorRecord, 'artists' | 'audio'>[] => Array.from({ length: count }, () => ({ artists: ['Someone'], audio }))
const wanted = (count: number): Pick<SelectorRecord, 'artists' | 'audio'>[] => Array.from({ length: count }, () => ({ artists: ['Someone'] }))
const crate = (count: number): Pick<SelectorRecord, 'artists' | 'audio'>[] => Array.from({ length: count }, () => ({ artists: [DEMO_ARTIST], audio }))

describe('trackRoomOf', () => {
  it('says nothing in an edition without a limit', () => {
    expect(trackRoomOf(own(40), null)).toBeNull()
    expect(trackRoomOf(own(40), undefined)).toBeNull()
  })

  it('counts tracks of the limit', () => {
    expect(trackRoomOf([], 10)).toMatchObject({ count: 0, full: false, label: '0 of 10 tracks' })
    expect(trackRoomOf(own(7), 10)).toMatchObject({ count: 7, full: false, label: '7 of 10 tracks' })
    expect(trackRoomOf(own(10), 10)).toMatchObject({ count: 10, full: true, label: '10 of 10 tracks' })
  })

  it('does not count the Demo Crate or records without audio', () => {
    expect(trackRoomOf([...own(3), ...crate(6), ...wanted(20)], 10)).toMatchObject({ count: 3, full: false, label: '3 of 10 tracks' })
  })

  it('describes a library of the full edition as it is, without a word of blame', () => {
    const room = trackRoomOf(own(23), 10)
    expect(room).toMatchObject({ count: 23, full: true, label: '23 tracks (the demo holds 10)' })
    expect(room?.hint).toBe('The demo holds 10 tracks. Demo Crate records do not count. Everything here still plays; nothing more can be added.')
  })

  it('keeps to plain words', () => {
    for (const records of [own(0), own(10), own(23)]) {
      const room = trackRoomOf(records, 10)
      expect(`${room?.label} ${room?.hint}`).not.toMatch(/—|usually|!/)
    }
  })
})
