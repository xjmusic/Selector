/**
 * The decode helper's golden check (issue #16, step 4b): a record decoded, and a deck prepared, in the helper must be
 * byte for byte what the app window makes of it itself (the path the helper replaced, and still the fallback). Run by
 * the 'decoder-helper' smoke check on a WAV and by scripts/verify-memory.mjs on every format of the reference crate,
 * in the built app, because only there is Chromium's decoder the real one.
 *
 * Both sides are hashed (SHA-256 of the sample bytes of each channel, with the rate and the span), so the check holds
 * nothing but the hashes once it is done.
 */
import { analyzeStructure } from '@core/structure'
import { deckSourceArrays, renderDeckSource } from '@dsp/deckSource'
import type { DecoderStage } from '@shared/decoder'
import type { SelectorRecord } from '@shared/types'
import { atDeckRate, cutForStretch, type PlaySpan } from '../engine/prepare'
import { getDecodeSampleRate, loadRecordAudioHere, setDecodeSampleRate } from './decode'
import { decoderFactsOf, getDecoderClient } from './decoderClient'
import { discardBuffers } from './discard'
import { getDeckDspClient } from './dspClient'

export interface GoldenSide {
  sha256: string
  frames: number
  channels: number
  sampleRate: number
}

export interface GoldenResult {
  recordId: string
  title: string
  format: string
  decode: { helper: GoldenSide; here: GoldenSide; same: boolean }
  prepare: { helper: GoldenSide; here: GoldenSide; same: boolean }
  /** Stages the helper reported for the deck, in order (progress messages crossed the port). */
  stages: DecoderStage[]
}

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** SHA-256 over the rate, the channel count, a description of the span, and every channel's samples in order. */
export async function hashAudio(channels: readonly Float32Array[], sampleRate: number, extra = ''): Promise<GoldenSide> {
  const parts: Uint8Array[] = [new TextEncoder().encode(`${sampleRate}|${channels.length}|${extra}|`)]
  for (const channel of channels) parts.push(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength))
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const all = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    all.set(part, offset)
    offset += part.byteLength
  }
  return { sha256: hex(await crypto.subtle.digest('SHA-256', all)), frames: channels[0]?.length ?? 0, channels: channels.length, sampleRate }
}

/** The play a set would start the record with: from its Preprime Break, with its prime structure. */
export function firstPlayOf(record: SelectorRecord): PlaySpan {
  const grid = record.prep.grid
  const duration = record.audio?.durationSec ?? 0
  const beats = grid && duration > 0 ? Math.floor(((duration - grid.firstBeatSec) * grid.bpm) / 60) : 0
  const prime = analyzeStructure(record.prep, beats).prime
  if (!prime) throw new Error(`"${record.title}" has no prime structure to prepare a deck from.`)
  return { startRecordBeat: prime.preprimeBreakBeat, prime }
}

/**
 * Decodes and prepares `record` both ways at `contextRate` and compares. One at a time, the helper first, so the
 * renderer holds one decoded record at most.
 */
export async function compareHelperWithRenderer(record: SelectorRecord, targetBpm: number, contextRate: number): Promise<GoldenResult> {
  const client = getDecoderClient()
  if (!client.available) throw new Error('there is no decode helper in this window')
  const play = firstPlayOf(record)
  const base = {
    recordId: record.id,
    ...(record.audio?.importedAt ? { cacheBust: record.audio.importedAt } : {}),
    title: record.title,
    contextRate,
    ...decoderFactsOf(record.audio),
  }
  const previousRate = getDecodeSampleRate()
  setDecodeSampleRate(contextRate)
  try {
    const helperDecoded = await client.run({ kind: 'decode', priority: 'analysis', ...base })
    if (helperDecoded.type !== 'decoded') throw new Error('the helper answered a Float32 decode with Int16')
    const decodeHelper = await hashAudio(helperDecoded.channels, helperDecoded.sampleRate)
    discardBuffers(helperDecoded.channels)

    const stages: DecoderStage[] = []
    // The Float32 deck source (#16 step 6b), rendered through its plan: the stretched record the deck plays, which
    // must be the very bits the whole-buffer stretch below gives (the Int16 source is the app's default; its
    // distance from this one is measured by the 'deck-source' smoke check).
    const helperPrepared = await client.run(
      { kind: 'prepare', priority: 'deck', ...base, record, play, targetBpm, format: 'float32' },
      { onProgress: (stage) => (stages[stages.length - 1] === stage ? undefined : stages.push(stage)) },
    )
    const spanText = JSON.stringify(helperPrepared.span)
    const rendered = renderDeckSource(helperPrepared.source)
    discardBuffers(deckSourceArrays(helperPrepared.source))
    const prepareHelper = await hashAudio(rendered, helperPrepared.sampleRate, spanText)
    discardBuffers(rendered)

    // The app window's own path: the same decode, then the deck worker's stretch, as MixEngine did before step 4b.
    const decoded = await loadRecordAudioHere(record.id, record.audio?.importedAt, record.title)
    const decodeHere = await hashAudio(decoded.channels.slice(0, 2), decoded.sampleRate)
    // At the deck's rate, as MixEngine converts it before the stretch (0.1.3).
    const cut = cutForStretch(record, play, targetBpm, atDeckRate(decoded, contextRate), { take: true })
    const stretched = await getDeckDspClient().stretch({ channels: cut.channels, sampleRate: cut.sampleRate, ratio: cut.span.ratio, skipFrames: cut.skipFrames, frames: cut.frames })
    const { startFrame, endFrame, ratio, beatFrames, beatZeroFrame } = cut.span
    const prepareHere = await hashAudio(stretched, cut.sampleRate, JSON.stringify({ startFrame, endFrame, ratio, beatFrames, beatZeroFrame }))
    discardBuffers(stretched)

    return {
      recordId: record.id,
      title: record.title,
      format: record.audio?.format ?? 'unknown',
      decode: { helper: decodeHelper, here: decodeHere, same: decodeHelper.sha256 === decodeHere.sha256 },
      prepare: { helper: prepareHelper, here: prepareHere, same: prepareHelper.sha256 === prepareHere.sha256 },
      stages,
    }
  } finally {
    setDecodeSampleRate(previousRate)
  }
}
