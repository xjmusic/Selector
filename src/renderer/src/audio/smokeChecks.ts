/**
 * Smoke check of the streaming decoder (issue #16, step 5), run inside the built app by `pnpm smoke`. (Whether this
 * build's WebCodecs has the codecs at all is main's `codec-support` check, diagnostics/codecSupportSmokeCheck.ts.)
 *
 * - `mp3-stream`: the golden test on the small fixtures (src/dsp/demux/testing/mp3Fixtures.ts): the same samples
 *   as `decodeAudioData`, at 0 offset, for whole files and for windows; and a file the demuxer refuses comes back
 *   intact for the slow path.
 */
import { registerSmokeCheck, smokeAssert } from '../smoke'
import { getDeckDspClient } from './dspClient'

registerSmokeCheck(
  'mp3-stream',
  async () => {
    // Loaded only here: the fixtures are some 60 KB of base64 a normal run has no use for.
    const [{ MP3_FIXTURES }, { compareWithPlatform, goldenFailures }] = await Promise.all([import('@dsp/demux/testing/mp3Fixtures'), import('./streamGolden')])
    const failures: string[] = []
    for (const fixture of MP3_FIXTURES) {
      const bytes = Uint8Array.from(atob(fixture.base64), (c) => c.charCodeAt(0)).buffer
      const result = await compareWithPlatform(bytes, 'mp3', { windows: 5, seed: fixture.base64.length })
      console.info(
        `[stream-smoke] mp3-stream ${fixture.name}: ${result.streamFrames}/${result.platformFrames} frames, lag ${result.lagSamples}, level ${result.levelDiffDb.toFixed(5)} dB, max diff ${result.maxAbsDiff}, windows ${result.windows.map((w) => w.maxAbsDiff).join('/')} (${result.notes.join('; ')})`,
      )
      for (const failure of goldenFailures(result)) failures.push(`${fixture.name}: ${failure}`)
    }
    smokeAssert(failures.length === 0, failures.join('; '))

    // A file the demuxer will not stream comes back untouched, for Chromium's decoder.
    const page = new TextEncoder().encode('<html><body>403 Forbidden</body></html>'.repeat(50))
    const refused = await getDeckDspClient().decodeStream({ bytes: page.slice().buffer, format: 'mp3' })
    smokeAssert(refused.kind === 'refused', 'a web page was streamed as MP3')
    smokeAssert(refused.kind === 'refused' && refused.bytes.byteLength === page.byteLength, 'a refused file did not come back whole')
  },
  60_000,
)
