/**
 * The golden test of the streaming decoder (issue #16, step 5, owner's Q3): a file decoded through the demuxer and
 * WebCodecs must come out exactly as Chromium's `decodeAudioData` gives it, which is what every grid was detected
 * on. Run inside the app, because only there are both decoders the real ones: by the `mp3-stream` smoke check on
 * the small fixtures, and by scripts/verify-decode.mjs (through the memory probe) on full-length files.
 *
 * Both decoders run at the file's own rate (an OfflineAudioContext at that rate does not resample), so the
 * comparison is sample against sample, with nothing in between that could hide or cause an offset.
 */
import { StretchedReader, stretchedDeckSource } from '@dsp/deckSource'
import { seededRandom } from '@dsp/util'
import type { AudioFormat } from '@shared/types'
import { getDeckDspClient } from './dspClient'

export interface GoldenWindow {
  from: number
  to: number
  /** Largest difference to the same frames of the whole streaming decode: 0 when the pre-roll is enough. */
  maxAbsDiff: number
}

export interface GoldenResult {
  sampleRate: number
  channels: number
  streamFrames: number
  platformFrames: number
  /** Offset of the streaming decode against Chromium's by cross-correlation, in samples: must be 0. */
  lagSamples: number
  /** RMS level of the streaming decode less Chromium's, dB: within ±0.01. */
  levelDiffDb: number
  /** Largest sample difference at 0 offset, over every channel. */
  maxAbsDiff: number
  /** How the demuxer placed the file (its notes). */
  notes: string[]
  windows: GoldenWindow[]
  /** Time of each decode, ms. */
  streamMs: number
  platformMs: number
}

const rms = (signal: Float32Array): number => {
  let sum = 0
  for (let i = 0; i < signal.length; i++) sum += signal[i] * signal[i]
  return Math.sqrt(sum / Math.max(1, signal.length))
}

/**
 * Lag L (|L| ≤ maxLag) at which `b[i + L]` best matches `a[i]`, by cross-correlation over one second from the
 * loudest part of `a` (a quiet stretch correlates with anything).
 */
export function bestLag(a: Float32Array, b: Float32Array, rate: number, maxLag = 2048): number {
  const span = Math.min(rate, Math.max(0, Math.min(a.length, b.length) - 2 * maxLag))
  if (span <= 0) return 0
  let start = maxLag
  let loudest = -1
  for (let s = maxLag; s + span + maxLag <= a.length && s + span + maxLag <= b.length; s += span) {
    const level = rms(a.subarray(s, s + span))
    if (level > loudest) {
      loudest = level
      start = s
    }
  }
  let best = Number.NEGATIVE_INFINITY
  let lag = 0
  for (let L = -maxLag; L <= maxLag; L++) {
    let sum = 0
    for (let i = start; i < start + span; i++) sum += a[i] * b[i + L]
    if (sum > best) {
      best = sum
      lag = L
    }
  }
  return lag
}

/** Decodes `bytes` both ways (and `windows` random windows by streaming) and compares. Throws if streaming refuses it. */
export async function compareWithPlatform(bytes: ArrayBuffer, format: AudioFormat, options: { windows?: number; seed?: number } = {}): Promise<GoldenResult> {
  const dsp = getDeckDspClient()
  let started = performance.now()
  const whole = await dsp.decodeStream({ bytes: bytes.slice(0), format })
  const streamMs = performance.now() - started
  if (whole.kind !== 'decoded') throw new Error(`the streaming decoder refused the file: ${whole.reason}`)
  const rate = whole.sampleRate
  started = performance.now()
  const platform = await new OfflineAudioContext(whole.channels.length, 1, rate).decodeAudioData(bytes.slice(0))
  const platformMs = performance.now() - started
  if (platform.sampleRate !== rate) throw new Error(`Chromium decoded at ${platform.sampleRate} Hz, the stream is ${rate} Hz`)
  const reference = Array.from({ length: Math.min(platform.numberOfChannels, whole.channels.length) }, (_, c) => platform.getChannelData(c))

  const lagSamples = bestLag(reference[0], whole.channels[0], rate)
  let maxAbsDiff = 0
  let streamEnergy = 0
  let platformEnergy = 0
  const n = Math.min(whole.channels[0].length, platform.length)
  for (let c = 0; c < reference.length; c++) {
    const a = reference[c]
    const b = whole.channels[c]
    for (let i = 0; i < n; i++) {
      const d = Math.abs(a[i] - b[i])
      if (d > maxAbsDiff) maxAbsDiff = d
      streamEnergy += b[i] * b[i]
      platformEnergy += a[i] * a[i]
    }
  }
  const levelDiffDb = platformEnergy > 0 && streamEnergy > 0 ? 10 * Math.log10(streamEnergy / platformEnergy) : streamEnergy === platformEnergy ? 0 : Number.POSITIVE_INFINITY

  // Windows, as a deck asks for them: each must be the very samples of the whole decode, pre-roll and trims included.
  const random = seededRandom(options.seed ?? 5)
  const windows: GoldenWindow[] = []
  const total = whole.totalFrames
  for (let k = 0; k < (options.windows ?? 6); k++) {
    // The first window starts at the very beginning and the last runs to the very end: the trims at both ends.
    const from = k === 0 ? 0 : Math.floor(random() * total * 0.9)
    const to = k === (options.windows ?? 6) - 1 ? total : Math.min(total, from + 1 + Math.floor(random() * total * 0.5))
    const part = await dsp.decodeStream({ bytes: bytes.slice(0), format, fromSec: from / rate, toSec: to / rate })
    if (part.kind !== 'decoded') throw new Error(`the streaming decoder refused a window: ${part.reason}`)
    let diff = 0
    for (let c = 0; c < part.channels.length; c++) {
      const piece = part.channels[c]
      const full = whole.channels[c]
      for (let i = 0; i < piece.length; i++) {
        const d = Math.abs(piece[i] - full[part.startFrame + i])
        if (d > diff) diff = d
      }
    }
    // A window asked for in seconds covers at least the frames asked for.
    if (part.startFrame > from || part.startFrame + part.channels[0].length < to) diff = Number.POSITIVE_INFINITY
    windows.push({ from: part.startFrame, to: part.startFrame + part.channels[0].length, maxAbsDiff: diff })
  }
  return {
    sampleRate: rate,
    channels: whole.channels.length,
    streamFrames: whole.channels[0].length,
    platformFrames: platform.length,
    lagSamples,
    levelDiffDb,
    maxAbsDiff,
    notes: whole.notes,
    windows,
    streamMs: Math.round(streamMs),
    platformMs: Math.round(platformMs),
  }
}

/**
 * What a deck plays of an MP3 since 0.1.3 against what it played before (the owner's decision on #23: MP3 decks at
 * the file's own rate, like WAV and AIFF). Before, Chromium's decoder resampled the whole file to the device rate;
 * now the streaming decoder decodes at the file's rate and the deck's 4-point interpolator (`readHermite`, the
 * worklet's own arithmetic) steps through it at fileRate / deviceRate. Same timeline in seconds, different
 * resampler: not bit-identical, so this measures how close.
 */
export interface DeviceRateResult {
  fileRate: number
  deviceRate: number
  /** Frames at the device rate: Chromium's resampled decode, and the deck's reading of the streamed one. */
  platformFrames: number
  deckFrames: number
  /** Offset of the deck's reading against Chromium's resampled decode, in device-rate samples: must be 0. */
  lagSamples: number
  /** Signal over difference at 0 offset, both channels, dB. */
  snrDb: number
  /** RMS level of the deck's reading less Chromium's, dB. */
  levelDiffDb: number
  /** Largest sample difference at 0 offset. */
  maxAbsDiff: number
  /**
   * The fraction of a sample (device rate) by which the deck's reading best lines up with Chromium's, found by
   * reading the deck at small offsets over the loudest second; and the ratio of signal to difference there.
   */
  bestOffsetSamples: number
  alignedSnrDb: number
}

/** The least `snrDb` the release accepts (measured on the 0.1.3 test files and reference crate; see verify-decode). */
export const DEVICE_RATE_MIN_SNR_DB = 40

export async function compareAtDeviceRate(bytes: ArrayBuffer, format: AudioFormat, deviceRate = 48000): Promise<DeviceRateResult> {
  const whole = await getDeckDspClient().decodeStream({ bytes: bytes.slice(0), format })
  if (whole.kind !== 'decoded') throw new Error(`the streaming decoder refused the file: ${whole.reason}`)
  const fileRate = whole.sampleRate
  const platform = await new OfflineAudioContext(whole.channels.length, 1, deviceRate).decodeAudioData(bytes.slice(0))
  const channels = Math.min(platform.numberOfChannels, whole.channels.length)
  const reference = Array.from({ length: channels }, (_, c) => platform.getChannelData(c))
  // The deck's reading: frame j of the output is the Hermite read at j × step, as DeckCore steps (`step`).
  const reader = new StretchedReader()
  reader.load(stretchedDeckSource(whole.channels))
  const step = fileRate / deviceRate
  const deckFrames = Math.floor((reader.length - 1) / step) + 1
  const deck = Array.from({ length: channels }, () => new Float32Array(deckFrames))
  for (let j = 0; j < deckFrames; j++) {
    reader.readHermite(j * step)
    deck[0][j] = reader.l
    if (channels > 1) deck[1][j] = reader.r
  }
  const lagSamples = bestLag(reference[0], deck[0], deviceRate)
  // A fraction of a sample apart? Read the loudest second again at offsets of a twentieth of a sample.
  let loudest = 0
  let loudestLevel = -1
  for (let s = deviceRate; s + 2 * deviceRate < Math.min(deckFrames, platform.length); s += deviceRate) {
    let level = 0
    for (let i = s; i < s + deviceRate; i++) level += reference[0][i] * reference[0][i]
    if (level > loudestLevel) {
      loudestLevel = level
      loudest = s
    }
  }
  let bestOffsetSamples = 0
  let alignedSnrDb = Number.NEGATIVE_INFINITY
  for (let k = -40; k <= 40; k++) {
    const offset = k / 20
    let sig = 0
    let err = 0
    for (let i = loudest; i < loudest + deviceRate && i < platform.length; i++) {
      reader.readHermite((i + offset) * step)
      const d = reader.l - reference[0][i]
      sig += reference[0][i] * reference[0][i]
      err += d * d
    }
    const snr = err > 0 ? 10 * Math.log10(sig / err) : Number.POSITIVE_INFINITY
    if (snr > alignedSnrDb) {
      alignedSnrDb = snr
      bestOffsetSamples = offset
    }
  }
  reader.load(null)
  // The ends are left out: a few frames where one resampler reads silence past the record and the other does not.
  const edge = 64
  const n = Math.min(deckFrames, platform.length) - edge
  let signal = 0
  let noise = 0
  let deckEnergy = 0
  let maxAbsDiff = 0
  for (let c = 0; c < channels; c++) {
    const a = reference[c]
    const b = deck[c]
    for (let i = edge; i < n; i++) {
      const d = b[i] - a[i]
      signal += a[i] * a[i]
      deckEnergy += b[i] * b[i]
      noise += d * d
      if (Math.abs(d) > maxAbsDiff) maxAbsDiff = Math.abs(d)
    }
  }
  return {
    fileRate,
    deviceRate,
    platformFrames: platform.length,
    deckFrames,
    lagSamples,
    snrDb: noise > 0 ? 10 * Math.log10(signal / noise) : Number.POSITIVE_INFINITY,
    levelDiffDb: signal > 0 && deckEnergy > 0 ? 10 * Math.log10(deckEnergy / signal) : 0,
    maxAbsDiff,
    bestOffsetSamples,
    alignedSnrDb,
  }
}

/** What the device-rate comparison demands; the reasons it fails, none when it passes. */
export function deviceRateFailures(result: DeviceRateResult): string[] {
  const failures: string[] = []
  if (result.lagSamples !== 0) failures.push(`the deck plays it ${result.lagSamples} samples off what it played before`)
  if (!(Math.abs(result.levelDiffDb) <= 0.1)) failures.push(`level differs from before by ${result.levelDiffDb.toFixed(3)} dB`)
  if (!(result.snrDb >= DEVICE_RATE_MIN_SNR_DB)) failures.push(`${result.snrDb.toFixed(1)} dB from what it played before (at least ${DEVICE_RATE_MIN_SNR_DB} dB)`)
  // One frame either way: the two resamplers round the length differently.
  if (Math.abs(result.deckFrames - result.platformFrames) > 1) failures.push(`${result.deckFrames} frames at ${result.deviceRate} Hz, ${result.platformFrames} before`)
  return failures
}

/** What the golden test demands; the reasons it fails, none when it passes. */
export function goldenFailures(result: GoldenResult): string[] {
  const failures: string[] = []
  if (result.streamFrames !== result.platformFrames) failures.push(`${result.streamFrames} frames streamed, Chromium decodes ${result.platformFrames}`)
  if (result.lagSamples !== 0) failures.push(`offset by ${result.lagSamples} samples`)
  if (!(Math.abs(result.levelDiffDb) <= 0.01)) failures.push(`level differs by ${result.levelDiffDb.toFixed(4)} dB`)
  for (const window of result.windows) if (window.maxAbsDiff !== 0) failures.push(`window ${window.from}–${window.to} differs from the whole decode by ${window.maxAbsDiff}`)
  return failures
}
