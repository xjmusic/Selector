/**
 * What the `codec-support` smoke check (codecSupportSmokeCheck.ts) asks of the platform, and how it judges a decoded
 * test tone: apart from the check so it can be unit tested without a browser.
 *
 * Why the check exists (issue #16, test plan): every compressed record is decoded by the codecs Electron bundles with
 * Chromium. Proprietary ones (MP3, AAC) were confirmed in the Windows build only, and an Electron upgrade, or a build
 * for another OS, can drop a codec without any other test noticing until a DJ's crate stops loading.
 */

/** The WebCodecs codec strings of the crate's compressed formats (W3C WebCodecs codec registry). */
export const WEBCODECS_AUDIO_CODECS: readonly { codec: string; what: string }[] = [
  { codec: 'mp3', what: 'MP3' },
  { codec: 'mp4a.40.2', what: 'AAC-LC (M4A)' },
  { codec: 'flac', what: 'FLAC' },
  { codec: 'vorbis', what: 'Ogg Vorbis' },
  { codec: 'opus', what: 'Ogg Opus' },
]

export interface ToneFacts {
  durationSec: number
  /** RMS over the middle half (away from codec priming and the encoder's fade at the edges). */
  rms: number
  /** From the zero crossings over the middle half. */
  frequencyHz: number
}

/** Length, level and pitch of a decoded mono test tone. */
export function toneFacts(channel: Float32Array, sampleRate: number): ToneFacts {
  const from = Math.floor(channel.length / 4)
  const to = Math.max(from, Math.floor((channel.length * 3) / 4))
  let sum = 0
  let crossings = 0
  let first = -1
  let last = -1
  for (let i = from; i < to; i++) {
    sum += channel[i] * channel[i]
    // Rising crossings only: one per period, whatever the waveform's symmetry.
    if (i > from && channel[i - 1] < 0 && channel[i] >= 0) {
      crossings++
      if (first < 0) first = i
      last = i
    }
  }
  const count = to - from
  const frequencyHz = crossings >= 2 ? ((crossings - 1) * sampleRate) / (last - first) : 0
  return { durationSec: sampleRate > 0 ? channel.length / sampleRate : 0, rms: count > 0 ? Math.sqrt(sum / count) : 0, frequencyHz }
}

/**
 * What is wrong with a decoded tone, if anything: the right length (lossy codecs add priming and padding, which a
 * decoder that honours gapless metadata removes and one that does not keeps; up to 60 ms either way is allowed), a
 * level near the source's (ffmpeg's sine, amplitude 1/8: RMS 0.088; lossy codecs at a low bit rate stay within 3 dB),
 * and the pitch within 2% (a decoder at the wrong rate would be off by 9% or more: 44.1 against 48 kHz).
 */
export function toneProblems(facts: ToneFacts, expected: { hz: number; seconds: number; rms?: number }): string[] {
  const problems: string[] = []
  const rms = expected.rms ?? 0.125 / Math.SQRT2
  if (Math.abs(facts.durationSec - expected.seconds) > 0.06) problems.push(`${facts.durationSec.toFixed(3)} s long, expected ${expected.seconds} s`)
  const db = 20 * Math.log10(Math.max(1e-9, facts.rms) / rms)
  if (!(Math.abs(db) <= 3)) problems.push(`level ${db.toFixed(1)} dB off the source`)
  if (!(Math.abs(facts.frequencyHz / expected.hz - 1) <= 0.02)) problems.push(`pitch ${facts.frequencyHz.toFixed(1)} Hz, expected ${expected.hz} Hz`)
  return problems
}

/** Base64 to bytes, without a data: URL fetch (the smoke check must not depend on the page's network policy). */
export function bytesFromBase64(base64: string): ArrayBuffer {
  const text = atob(base64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes.buffer
}
