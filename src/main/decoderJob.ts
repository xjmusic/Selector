/** A decode job as it arrives over IPC, checked (issue #16, step 4b). Apart from decoderService.ts so it is tested without Electron. */
import type { DecoderJob } from '@shared/decoder'
import { asFiniteNumber, asObject, asOptionalString, asString, ValidationError } from './validate'

const PRIORITIES = new Set(['deck', 'audition', 'analysis'])

/**
 * A job as it arrives over IPC, checked. Only the app's own window can send one (`isTrustedSender`), but its fields
 * still decide what a new process is started for, so they are held to their shapes. The record and play of a
 * `prepare` job are only read by `cutForStretch` in the helper, which refuses what it cannot use.
 */
export function asDecoderJob(value: unknown): DecoderJob {
  const job = asObject(value, 'job')
  const recordId = asString(job.recordId, 'job.recordId', { max: 200 })
  const cacheBust = asOptionalString(job.cacheBust, 'job.cacheBust', { max: 200 })
  const title = asOptionalString(job.title, 'job.title', { max: 1000 })
  const contextRate = asFiniteNumber(job.contextRate, 'job.contextRate', { min: 8000, max: 192000 })
  if (typeof job.priority !== 'string' || !PRIORITIES.has(job.priority)) throw new ValidationError('job.priority must be deck, audition or analysis')
  const priority = job.priority as DecoderJob['priority']
  let facts: DecoderJob['facts']
  if (job.facts !== undefined) {
    const raw = asObject(job.facts, 'job.facts')
    const format = asOptionalString(raw.format, 'job.facts.format', { max: 20 })
    facts = {
      ...(format !== undefined ? { format } : {}),
      ...(raw.sizeBytes !== undefined ? { sizeBytes: asFiniteNumber(raw.sizeBytes, 'job.facts.sizeBytes', { min: 0 }) } : {}),
      ...(raw.durationSec !== undefined ? { durationSec: asFiniteNumber(raw.durationSec, 'job.facts.durationSec', { min: 0 }) } : {}),
    }
  }
  const base = {
    recordId,
    ...(cacheBust !== undefined ? { cacheBust } : {}),
    ...(title !== undefined ? { title } : {}),
    contextRate,
    priority,
    ...(facts ? { facts } : {}),
  }
  if (job.kind === 'decode') {
    if (job.as !== undefined && job.as !== 'float32' && job.as !== 'int16') throw new ValidationError('job.as must be float32 or int16')
    const as = job.as as 'float32' | 'int16' | undefined
    return { kind: 'decode', ...base, ...(as !== undefined ? { as } : {}) }
  }
  if (job.kind === 'prepare') {
    const record = asObject(job.record, 'job.record')
    const play = asObject(job.play, 'job.play')
    asFiniteNumber(play.startRecordBeat, 'job.play.startRecordBeat')
    asObject(play.prime, 'job.play.prime')
    const targetBpm = asFiniteNumber(job.targetBpm, 'job.targetBpm', { min: 1, max: 1000 })
    if (record.id !== recordId) throw new ValidationError('job.record must be the record of job.recordId')
    if (job.format !== undefined && job.format !== 'float32' && job.format !== 'int16') throw new ValidationError('job.format must be float32 or int16')
    const format = job.format as 'float32' | 'int16' | undefined
    return { kind: 'prepare', ...base, ...(format !== undefined ? { format } : {}), record: record as unknown as Extract<DecoderJob, { kind: 'prepare' }>['record'], play: play as unknown as Extract<DecoderJob, { kind: 'prepare' }>['play'], targetBpm }
  }
  throw new ValidationError('job.kind must be decode or prepare')
}
