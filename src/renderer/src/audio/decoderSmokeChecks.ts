/**
 * Smoke check of the decode helper (issue #16, step 4b), in the built app: a record imported into the library is
 * decoded and prepared in the helper byte for byte as the app window does it itself; the helper runs in a process
 * other than the app window's; a record without audio and a helper that crashes mid-job are errors for the caller,
 * and the app (and the next job) carry on; an MP3 is decoded in the helper by the streaming decoder (WebCodecs on the
 * helper's own thread, issue #16 step 5), to the same samples as the app window's. The full golden check over every format of the reference crate is in
 * scripts/verify-memory.mjs, which has ffmpeg to encode them.
 */
import { analyzeRecord } from '@dsp/analyze'
import { decodeWav, encodeWav } from '@dsp/decode'
import { synthesizeDemoTrack } from '@dsp/synth'
import type { SelectorRecord } from '@shared/types'
import { registerSmokeCheck, smokeAssert } from '../smoke'
import { useLibrary } from '../state/library'
import { loadRecordAudioHere } from './decode'
import { compareHelperWithRenderer, hashAudio } from './decoderGolden'
import { getDecoderClient } from './decoderClient'

registerSmokeCheck(
  'decoder-helper',
  async () => {
    const client = getDecoderClient()
    smokeAssert(client.available, 'the app window has no decoder bridge')
    const api = window.selector.library
    await useLibrary.getState().init()

    const track = synthesizeDemoTrack({
      bpm: 124,
      bars: 0,
      keyTonic: 2,
      mode: 'minor',
      seed: 11,
      structure: [
        { kind: 'intro', bars: 4 },
        { kind: 'break', bars: 4 },
        { kind: 'drop', bars: 8, prime: true },
        { kind: 'break', bars: 8 },
        { kind: 'outro', bars: 4 },
      ],
    })
    // 24-bit, so the WAV goes through the app's own decoder in both paths: the same decoder, run in two places.
    const wav = encodeWav(track.channels, track.sampleRate, 24)
    const playlist = await api.createLocalPlaylist(`Smoke decoder ${Date.now()}`)
    let recordId: string | undefined
    let mp3Id: string | undefined
    try {
      const imported = await api.importBuffer(playlist.id, { fileName: 'Smoke Decoder.wav', data: wav, title: 'Smoke Decoder', artists: ['Selector'] })
      recordId = imported.id
      const decoded = decodeWav(wav.slice(0))
      const { analysis } = analyzeRecord({ recordId: imported.id, channels: decoded.channels, sampleRate: decoded.sampleRate, grid: track.grid })
      await api.setAudioInfo(imported.id, { durationSec: analysis.durationSec, sampleRate: decoded.sampleRate, channels: decoded.channels.length })
      const markers = track.markers.map((marker, index) => ({ id: `m${index}`, beat: marker.beat, kind: marker.kind }))
      const prime = markers.find((marker) => marker.kind === 'drop' && marker.beat === track.primeDropBeat)
      smokeAssert(prime, 'the synthesized track has no Prime Drop')
      const record: SelectorRecord = await api.savePrep(imported.id, {
        grid: track.grid,
        meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
        markers,
        primeDropMarkerId: prime.id,
        confirmed: true,
      })

      // Byte for byte, at a context rate other than the file's (the WAV stays at its own rate, as it always has).
      const golden = await compareHelperWithRenderer(record, 126, 44100)
      smokeAssert(golden.decode.same, `the helper decoded ${golden.decode.helper.sha256.slice(0, 12)}…, the app window ${golden.decode.here.sha256.slice(0, 12)}…`)
      smokeAssert(golden.prepare.same, `the helper prepared ${golden.prepare.helper.sha256.slice(0, 12)}…, the app window ${golden.prepare.here.sha256.slice(0, 12)}…`)
      smokeAssert(golden.prepare.helper.frames > 0 && golden.prepare.helper.channels === 2, 'the prepared deck is empty')
      smokeAssert(golden.stages.join(',') === 'decoding,stretching', `the helper reported the stages ${golden.stages.join(',') || 'none'}`)

      // A helper is a process of its own: the idle one started after the last job is listed apart from the app window.
      let processes = await window.selector.diagnostics.getMemory()
      for (let tries = 0; tries < 50 && !processes.some((process) => process.decoderHelper); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        processes = await window.selector.diagnostics.getMemory()
      }
      smokeAssert(processes.some((process) => process.decoderHelper), 'no decode helper appeared in the memory figures within 5 s')
      const app = processes.find((process) => process.appWindow)
      const helpers = processes.filter((process) => process.decoderHelper)
      smokeAssert(app, 'the app window is not in the memory figures')
      smokeAssert(
        helpers.every((helper) => helper.pid !== app.pid && !helper.appWindow),
        `a decode helper shares the app window's process (pid ${app.pid})`,
      )

      // A record without audio: the helper's error, in the library's words.
      const missing = await client
        .run({ kind: 'decode', recordId: 'no-such-record', title: 'Nothing Here', contextRate: 48000, priority: 'analysis' })
        .then(
          () => 'decoded',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
      smokeAssert(missing.startsWith('"Nothing Here" has no audio file that can be read right now'), `a missing file gave: ${missing}`)

      // A helper that crashes mid-job: an error for the caller, and the next job runs in a new helper.
      const crashed = await client
        .run({ kind: 'decode', recordId: record.id, title: record.title, contextRate: 48000, priority: 'analysis' }, { crashForTest: true })
        .then(
          () => 'decoded',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
      smokeAssert(/^The decoder stopped while reading "Smoke Decoder"/.test(crashed), `a crashed helper gave: ${crashed}`)
      const after = await client.run({ kind: 'decode', recordId: record.id, title: record.title, contextRate: 48000, priority: 'analysis' })
      smokeAssert(after.type === 'decoded' && after.channels.length === 2 && after.channels[0].length === decoded.channels[0].length, 'the job after a crash did not decode the record')

      // Cancelled while it runs: an AbortError, and the queue goes on.
      const abort = new AbortController()
      const cancelled = client.run({ kind: 'decode', recordId: record.id, title: record.title, contextRate: 48000, priority: 'analysis' }, { signal: abort.signal })
      abort.abort()
      const cancelError = await cancelled.then(
        () => null,
        (error: unknown) => error,
      )
      smokeAssert(cancelError instanceof DOMException && cancelError.name === 'AbortError', 'a cancelled job did not end in an AbortError')
      const last = await client.run({ kind: 'decode', recordId: record.id, title: record.title, contextRate: 48000, priority: 'analysis' })
      smokeAssert(last.type === 'decoded' && last.channels[0].length === decoded.channels[0].length, 'the job after a cancelled one did not decode the record')

      // An MP3: streamed in the helper (WebCodecs is there), not handed to Chromium's decoder, and the same samples as
      // the app window's own streaming decode (the deck worker's).
      const { MP3_FIXTURES } = await import('@dsp/demux/testing/mp3Fixtures')
      const fixture = MP3_FIXTURES[0]
      const mp3 = Uint8Array.from(atob(fixture.base64), (c) => c.charCodeAt(0)).buffer
      const importedMp3 = await api.importBuffer(playlist.id, { fileName: 'Smoke Stream.mp3', data: mp3, title: 'Smoke Stream', artists: ['Selector'] })
      mp3Id = importedMp3.id
      const streamed = await client.run({ kind: 'decode', recordId: mp3Id, title: 'Smoke Stream', contextRate: 48000, priority: 'analysis', facts: { format: 'mp3' } })
      smokeAssert(streamed.type === 'decoded', 'the helper answered the MP3 with Int16 audio')
      smokeAssert(streamed.decoder === 'stream', `the helper decoded the MP3 with ${streamed.decoder ?? 'an unknown decoder'}${streamed.fallback ? ` (${streamed.fallback})` : ''}`)
      smokeAssert(
        streamed.sampleRate === fixture.sampleRate && streamed.channels[0]?.length === fixture.ffmpegFrames,
        `the helper streamed ${streamed.channels[0]?.length ?? 0} frames at ${streamed.sampleRate} Hz, expected ${fixture.ffmpegFrames} at ${fixture.sampleRate}`,
      )
      const streamedHash = await hashAudio(streamed.channels, streamed.sampleRate)
      const here = await loadRecordAudioHere(mp3Id, importedMp3.audio?.importedAt, 'Smoke Stream')
      smokeAssert(here.decoder === 'stream', `the app window decoded the MP3 with ${here.decoder ?? 'an unknown decoder'}`)
      const hereHash = await hashAudio(here.channels.slice(0, 2), here.sampleRate)
      smokeAssert(streamedHash.sha256 === hereHash.sha256, `the helper streamed ${streamedHash.sha256.slice(0, 12)}…, the app window ${hereHash.sha256.slice(0, 12)}…`)
    } finally {
      if (recordId) await api.deleteRecord(recordId).catch(() => undefined)
      if (mp3Id) await api.deleteRecord(mp3Id).catch(() => undefined)
      await api.deletePlaylist(playlist.id).catch(() => undefined)
    }
  },
  60000,
)
