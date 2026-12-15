/**
 * Wires the decode helper (issue #16, step 4b) into the app: the `decoder` IPC namespace, the helper session, and one
 * `DeckBuilder` for the whole app. See src/shared/decoder.ts for the protocol and deckBuilder.ts for the rules.
 */
import { freemem } from 'node:os'
import { ipcMain, type WebContents } from 'electron'
import { DECODER_JOB_ID, type DecoderJob } from '@shared/decoder'
import { channelOf } from '@shared/ipc'
import { DeckBuilder } from './deckBuilder'
import { createDecoderHelper, installDecoderSession } from './decoderWindow'
import { isTrustedSender } from './ipc'
import type { AudioLocator } from './mediaResponse'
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
  if (job.kind === 'decode') return { kind: 'decode', ...base }
  if (job.kind === 'prepare') {
    const record = asObject(job.record, 'job.record')
    const play = asObject(job.play, 'job.play')
    asFiniteNumber(play.startRecordBeat, 'job.play.startRecordBeat')
    asObject(play.prime, 'job.play.prime')
    const targetBpm = asFiniteNumber(job.targetBpm, 'job.targetBpm', { min: 1, max: 1000 })
    if (record.id !== recordId) throw new ValidationError('job.record must be the record of job.recordId')
    return { kind: 'prepare', ...base, record: record as unknown as Extract<DecoderJob, { kind: 'prepare' }>['record'], play: play as unknown as Extract<DecoderJob, { kind: 'prepare' }>['play'], targetBpm }
  }
  throw new ValidationError('job.kind must be decode or prepare')
}

/** After `ready`. Returns the app's one scheduler (its pids mark the helpers in the memory samples). */
export function installDecoder(library: AudioLocator, options: { smoke: boolean }): DeckBuilder<WebContents> {
  installDecoderSession(library)
  const builder = new DeckBuilder<WebContents>({
    spawn: createDecoderHelper,
    freemem,
    log: (message) => console.log(message),
  })
  const watched = new WeakSet<WebContents>()
  ipcMain.handle(channelOf('decoder', 'run'), async (event, jobId: unknown, job: unknown, test: unknown) => {
    if (!isTrustedSender(event)) throw new Error('decoder.run is not available to this window')
    const id = asString(jobId, 'jobId', { max: 64 })
    if (!DECODER_JOB_ID.test(id)) throw new ValidationError('jobId has the wrong shape')
    const sender = event.sender
    if (!watched.has(sender)) {
      watched.add(sender)
      // A window that reloads or closes takes its jobs with it: their ports went with its page.
      sender.on('destroyed', () => builder.cancelAll(sender))
      sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) builder.cancelAll(sender)
      })
    }
    const crashForTest = options.smoke && typeof test === 'object' && test !== null && (test as { crash?: unknown }).crash === true
    return builder.run(id, asDecoderJob(job), sender, { crashForTest })
  })
  ipcMain.handle(channelOf('decoder', 'cancel'), async (event, jobId: unknown) => {
    if (!isTrustedSender(event)) throw new Error('decoder.cancel is not available to this window')
    builder.cancel(asString(jobId, 'jobId', { max: 64 }))
  })
  return builder
}
