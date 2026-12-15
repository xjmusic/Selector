import { describe, expect, it } from 'vitest'
import { asDecoderJob } from './decoderJob'

const decode = { kind: 'decode', recordId: 'r1', contextRate: 48000, priority: 'audition' }
const prepare = {
  kind: 'prepare',
  recordId: 'r1',
  title: 'Low Tide',
  cacheBust: '2026-12-01T00:00:00.000Z',
  contextRate: 44100,
  priority: 'deck',
  facts: { format: 'mp3', sizeBytes: 9_000_000, durationSec: 600 },
  record: { id: 'r1', title: 'Low Tide', prep: {} },
  play: { startRecordBeat: 64, prime: { preprimeBreakBeat: 64 } },
  targetBpm: 126,
}

describe('asDecoderJob (a decode job from the app window, checked in the main process)', () => {
  it('passes a well-formed decode and prepare job through with exactly their fields', () => {
    expect(asDecoderJob(decode)).toEqual(decode)
    expect(asDecoderJob({ ...prepare, extra: 'dropped' })).toEqual(prepare)
  })

  it('refuses a job that names no record, an impossible rate, an unknown priority or kind', () => {
    expect(() => asDecoderJob(null)).toThrow('job must be an object')
    expect(() => asDecoderJob({ ...decode, recordId: '' })).toThrow('job.recordId must not be empty')
    expect(() => asDecoderJob({ ...decode, contextRate: 0 })).toThrow('job.contextRate must be at least 8000')
    expect(() => asDecoderJob({ ...decode, contextRate: Number.NaN })).toThrow('job.contextRate must be a finite number')
    expect(() => asDecoderJob({ ...decode, contextRate: 384000 })).toThrow('job.contextRate must be at most 192000')
    expect(() => asDecoderJob({ ...decode, priority: 'urgent' })).toThrow('job.priority must be deck, audition or analysis')
    expect(() => asDecoderJob({ ...decode, kind: 'encode' })).toThrow('job.kind must be decode or prepare')
    expect(() => asDecoderJob({ ...decode, facts: { sizeBytes: -1 } })).toThrow('job.facts.sizeBytes must be at least 0')
  })

  it('refuses a prepare job whose record, play or tempo cannot be used', () => {
    expect(() => asDecoderJob({ ...prepare, record: { ...prepare.record, id: 'r2' } })).toThrow('job.record must be the record of job.recordId')
    expect(() => asDecoderJob({ ...prepare, play: { prime: {} } })).toThrow('job.play.startRecordBeat must be a finite number')
    expect(() => asDecoderJob({ ...prepare, play: { startRecordBeat: 1 } })).toThrow('job.play.prime must be an object')
    expect(() => asDecoderJob({ ...prepare, targetBpm: 0 })).toThrow('job.targetBpm must be at least 1')
  })

  it('passes the sample format a job asks for (#16 step 6b) and refuses any other', () => {
    expect(asDecoderJob({ ...decode, as: 'int16' })).toEqual({ ...decode, as: 'int16' })
    expect(asDecoderJob({ ...decode, as: 'float32' })).toEqual({ ...decode, as: 'float32' })
    expect(asDecoderJob({ ...prepare, format: 'int16' })).toEqual({ ...prepare, format: 'int16' })
    expect(asDecoderJob({ ...prepare, format: 'float32' })).toEqual({ ...prepare, format: 'float32' })
    // Each field belongs to its own kind of job: a prepare's `as` and a decode's `format` are dropped like any extra.
    expect(asDecoderJob({ ...decode, format: 'int16' })).toEqual(decode)
    expect(asDecoderJob({ ...prepare, as: 'int16' })).toEqual(prepare)
    for (const bad of ['int8', 'INT16', '', 16, null, {}]) {
      expect(() => asDecoderJob({ ...decode, as: bad })).toThrow('job.as must be float32 or int16')
      expect(() => asDecoderJob({ ...prepare, format: bad })).toThrow('job.format must be float32 or int16')
    }
  })
})
