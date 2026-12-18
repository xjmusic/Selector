/**
 * Smoke check `codec-support` (issue #16, test plan; step 10b): the codecs the app's crate formats need are in this
 * build of Electron, on this OS. It runs in every `pnpm smoke` (CI's pull-request job and the nightly job on Windows,
 * macOS and Linux), so an Electron upgrade that drops a codec fails a build instead of a DJ's crate.
 *
 * Two halves, both fast (a quarter of a second of audio per format, decoded in the app window; under 1 MB in all):
 * - WebCodecs: `AudioDecoder.isConfigSupported` is true for mp3, mp4a.40.2, flac, vorbis and opus. MP3 decodes
 *   through WebCodecs since 0.1.3 (#16 step 5, src/renderer/src/audio/streamDecode.ts); the other formats are #28's,
 *   for which this is the precondition.
 * - What the app actually uses: a tiny file of each crate format (WAV, AIFF, MP3, M4A, FLAC, Ogg Vorbis, Ogg Opus;
 *   scripts/gen-codec-fixtures.mjs) decodes through the app's own decode path (`decodeAudioBytes`: the pure decoders
 *   for WAV and AIFF, the streaming decoder in the deck worker for MP3, Chromium's `decodeAudioData` for the rest) to a tone of the right length, level and pitch, and
 *   every format Chromium can read also decodes through a bare `decodeAudioData` (AIFF is the app's alone).
 */
import { decodeAudioBytes, decodePcmInline } from '../audio/decode'
import { registerSmokeCheck, smokeAssert } from '../smoke'
import { WEBCODECS_AUDIO_CODECS, bytesFromBase64, toneFacts, toneProblems } from './codecSupport'

registerSmokeCheck('codec-support', async () => {
  const problems: string[] = []

  smokeAssert(typeof AudioDecoder === 'function', 'WebCodecs AudioDecoder is not available in the app window')
  for (const { codec, what } of WEBCODECS_AUDIO_CODECS) {
    try {
      const support = await AudioDecoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2 })
      if (!support.supported) problems.push(`AudioDecoder does not support ${what} ("${codec}")`)
    } catch (error) {
      problems.push(`AudioDecoder.isConfigSupported threw for ${what} ("${codec}"): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // A chunk of its own: only this check ever loads the fixtures.
  const { CODEC_FIXTURES, TONE_HZ, TONE_SECONDS } = await import('./codecFixtures')
  const bare = new OfflineAudioContext(1, 1, 48000)
  for (const fixture of CODEC_FIXTURES) {
    try {
      const loaded = await decodeAudioBytes(bytesFromBase64(fixture.base64), `${fixture.format} test tone`, decodePcmInline)
      const found = toneProblems(toneFacts(loaded.channels[0], loaded.sampleRate), { hz: TONE_HZ, seconds: TONE_SECONDS })
      if (found.length > 0) problems.push(`${fixture.format} through the app's decoder: ${found.join(', ')}`)
    } catch (error) {
      problems.push(`${fixture.format} through the app's decoder: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (fixture.format === 'aiff') continue
    try {
      const buffer = await bare.decodeAudioData(bytesFromBase64(fixture.base64))
      const found = toneProblems(toneFacts(buffer.getChannelData(0), buffer.sampleRate), { hz: TONE_HZ, seconds: TONE_SECONDS })
      if (found.length > 0) problems.push(`${fixture.format} through decodeAudioData: ${found.join(', ')}`)
    } catch (error) {
      // Chromium rejects an unsupported file with a DOMException whose message may be empty: still say what happened.
      problems.push(`${fixture.format} through decodeAudioData: ${(error instanceof Error ? error.message : String(error)) || 'rejected'}`)
    }
  }
  smokeAssert(problems.length === 0, problems.join('; '))
})
