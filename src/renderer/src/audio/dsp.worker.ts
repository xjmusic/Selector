/**
 * The one DSP worker: everything heavy (analysis, time-stretching, the demo
 * synth) runs here so the UI and the audio clock never wait on it. Jobs arrive
 * one at a time (see dspClient.ts); audio travels as transferables.
 */
import { analyzeRecord, refreshBeatFeatures, type AnalysisStage } from '@dsp/analyze'
import { decodeAiff, decodeWav, encodeWav } from '@dsp/decode'
import { demux } from '@dsp/demux/registry'
import { isDemuxRefusal } from '@dsp/demux/types'
import { takeSpan } from '@dsp/span'
import { timeStretch } from '@dsp/stretch'
import { synthesizeDemoTrack } from '@dsp/synth'
import { detectGrid } from '@dsp/tempo'
import { toMono } from '@dsp/util'
import type { DspJob, DspRequest, DspResponse } from './dspProtocol'
import { decodeWindow, webCodecs } from './streamDecode'

interface WorkerScope {
  onmessage: ((event: MessageEvent<DspRequest>) => void) | null
  postMessage(message: DspResponse, transfer?: Transferable[]): void
}
const scope = self as unknown as WorkerScope

const buffersOf = (channels: readonly Float32Array[]): ArrayBuffer[] => channels.map((channel) => channel.buffer as ArrayBuffer)

/** Progress callbacks fire far more often than a UI can show; one message per percent is plenty. */
function progressReporter(id: number): (fraction: number, stage?: AnalysisStage) => void {
  let last = -1
  return (fraction, stage) => {
    const percent = Math.floor(fraction * 100)
    if (percent === last) return
    last = percent
    scope.postMessage({ id, type: 'progress', fraction, ...(stage ? { stage } : {}) })
  }
}

/**
 * The streaming decode (issue #16, step 5). The file's bytes are only read (the demuxer's packets are views, and
 * each chunk handed to the decoder is its own copy), so a file that is refused, or that the decoder fails on, goes
 * back to the page untouched for Chromium's whole-file decoder.
 */
async function decodeWindowJob(id: number, job: Extract<DspJob, { op: 'decodeWindow' }>): Promise<void> {
  try {
    const audio = demux(job.format, new Uint8Array(job.bytes))
    const rate = audio.config.sampleRate
    const from = job.fromSec !== undefined && job.fromSec > 0 ? Math.floor(job.fromSec * rate) : 0
    const to = job.toSec !== undefined && Number.isFinite(job.toSec) ? Math.ceil(job.toSec * rate) : Number.POSITIVE_INFINITY
    const window = await decodeWindow(audio, from, to)
    scope.postMessage({ id, type: 'result', result: { kind: 'decoded', ...window, notes: audio.notes } }, buffersOf(window.channels))
  } catch (error) {
    const reason = isDemuxRefusal(error) ? error.message : `the streaming decoder failed: ${error instanceof Error ? error.message : String(error)}`
    scope.postMessage({ id, type: 'result', result: { kind: 'refused', reason, bytes: job.bytes } }, [job.bytes])
  }
}

async function codecSupportJob(id: number, codecs: string[]): Promise<void> {
  const api = webCodecs()
  if (!api) {
    scope.postMessage({ id, type: 'result', result: null })
    return
  }
  const support: Record<string, boolean> = {}
  for (const codec of codecs) {
    // The rate and channels of the reference crate; isConfigSupported answers for the codec, not the file.
    const answer = await api.AudioDecoder.isConfigSupported({ codec, sampleRate: 44100, numberOfChannels: 2 }).catch(() => null)
    support[codec] = answer?.supported === true
  }
  scope.postMessage({ id, type: 'result', result: support })
}

scope.onmessage = (event) => {
  const { id, job } = event.data
  const onProgress = progressReporter(id)
  if (job.op === 'decodeWindow') {
    void decodeWindowJob(id, job)
    return
  }
  if (job.op === 'codecSupport') {
    void codecSupportJob(id, job.codecs).catch((error: unknown) => scope.postMessage({ id, type: 'error', message: error instanceof Error ? error.message : String(error) }))
    return
  }
  try {
    switch (job.op) {
      case 'analyze': {
        const result = analyzeRecord({
          recordId: job.recordId,
          channels: job.channels,
          sampleRate: job.sampleRate,
          ...(job.grid ? { grid: job.grid } : {}),
          ...(job.hintBpm !== undefined ? { hintBpm: job.hintBpm } : {}),
          onProgress,
        })
        const { low, mid, high } = result.waveform
        scope.postMessage({ id, type: 'result', result }, [low.buffer as ArrayBuffer, mid.buffer as ArrayBuffer, high.buffer as ArrayBuffer])
        break
      }
      case 'phase': {
        const result = detectGrid(toMono(job.channels), job.sampleRate, { fixedBpm: job.bpm })
        scope.postMessage({ id, type: 'result', result })
        break
      }
      case 'refresh': {
        const result = refreshBeatFeatures(job.analysis, job.channels, job.sampleRate, job.grid)
        scope.postMessage({ id, type: 'result', result })
        break
      }
      case 'stretch': {
        // The whole decoded record was handed over so that the page never holds it twice. This worker owns it now, so
        // the span is cut out and the rest goes back to the page to be freed before the stretch allocates its working memory (#16).
        const input = takeSpan(job.channels, job.skipFrames ?? 0, job.frames, (buffers) => scope.postMessage({ id, type: 'discard', buffers }, buffers))
        const result = timeStretch(input, job.sampleRate, job.ratio, { onProgress: (fraction) => onProgress(fraction) })
        scope.postMessage({ id, type: 'result', result }, buffersOf(result))
        break
      }
      case 'decode': {
        const decoded = job.format === 'wav' ? decodeWav(job.bytes) : decodeAiff(job.bytes)
        // Only what a deck or the analysis can use crosses back; the rest of a multichannel file would be copied for nothing.
        const channels = decoded.channels.slice(0, 2)
        scope.postMessage({ id, type: 'result', result: { channels, sampleRate: decoded.sampleRate } }, buffersOf(channels))
        break
      }
      case 'synth': {
        const track = synthesizeDemoTrack(job.options)
        const transfer: Transferable[] = buffersOf(track.channels)
        if (job.wav) {
          const wav = encodeWav(track.channels, track.sampleRate)
          scope.postMessage({ id, type: 'result', result: { ...track, wav } }, [...transfer, wav])
        } else {
          scope.postMessage({ id, type: 'result', result: track }, transfer)
        }
        break
      }
    }
  } catch (error) {
    scope.postMessage({ id, type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
