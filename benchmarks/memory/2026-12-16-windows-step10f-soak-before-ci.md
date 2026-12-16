# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 44e7721), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 9V45 96-Core Processor (4 threads), 16 GiB RAM, win32 10.0.26100
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2 hours (120 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 220 accepted, refused: 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 15 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it."; 3 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** none on this machine; Prepare not opened
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 721 samples over 7200.1 s of session (largest gap between samples: 10009 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 206 MB | ≤ 400 MB | met |
| 95th percentile | 279 MB | | |
| peak | 288 MB at 119:35 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 94 MB median.
Whole app (every Electron process), private bytes: median 370 MB, peak 813 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 206 MB | 279 MB | 288 MB |
| decode helper, while one was running or waiting (31.5% of samples) | 24 MB | 27 MB | 448 MB |
| whole app | 370 MB | 472 MB | 813 MB |

Helper isolation: **held**. 60 distinct helper pids over 228 samples, none of them the app window's (pid 1800).

| other processes | median | peak |
|---|---|---|
| Browser | 89 MB | 136 MB |
| Decoder helper | 24 MB | 448 MB |
| GPU | 20 MB | 20 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 14 MB |
| Utility: tracing.mojom.TracingService | 14 MB | 19 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 16 MB |

## Steady state

Over the 718 samples in which nothing was being decoded or prepared: renderer 206 MB (median), of which audio on the decks 67 MB (median 1 decks; at most 134 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 133 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 140 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 62 |
| loads that waited | 0 (total 0.0 s, longest 0.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 45 |

Lock-in: 26 of 26 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: none.

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2 hours (session 7206.6 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 16.52 ± 8.20 MB/h | 91 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 13.50 ± 0.61 MB/h | 91 | reported |
| decode helper (minutes with one) | 0.80 ± 0.45 MB/h | 41 | reported |
| whole app | 22.07 ± 10.41 MB/h | 91 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 195 MB | 270 MB | 360 |
| 1–2 | 209 MB | 288 MB | 360 |
| 2–3 | 281 MB | 281 MB | 1 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 119:35, 288 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Deck (scheduled) | Ten Minutes FLAC 24 (FLAC 24/48) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 155 MB |

Against the 94 MB the renderer held before the session, "everything else" is 62 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 111:25: 284 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 66 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 151 MB |

Against the 94 MB the renderer held before the session, "everything else" is 57 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

3 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 29:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 192 MB | 192 MB | 192 MB | 0 MB | 0.0 s | helper | 448 MB |
| 52:05 | Ten Minutes WAV | wav | — | no | no | 195 MB | 195 MB | 197 MB | 2 MB | 0.0 s | helper | 318 MB |
| 83:35 | Ten Minutes AIFF | aiff | — | no | no | 204 MB | 204 MB | 208 MB | 4 MB | 0.0 s | helper | 352 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (1) | 4 MB | 4 MB | 208 MB | — | 352 MB | 352 MB |
| mp3 | 1 (1) | 0 MB | 0 MB | 192 MB | — | 448 MB | 448 MB |
| wav | 1 (1) | 2 MB | 2 MB | 197 MB | — | 318 MB | 318 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| aiff | 1 | 212 MB | 352 MB | 516 MB | 1.66 | 2.44 | -32% | **FLAGGED** |
| mp3 | 1 | 212 MB | 448 MB | 680 MB | 2.12 | 3.21 | -34% | **FLAGGED** |
| wav | 1 | 212 MB | 318 MB | 516 MB | 1.50 | 2.44 | -38% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 120:06 | Stop |  |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 44100 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 8fbee2a78e25… 2 × 26,460,000 at 44100 Hz | yes | 9b24d953b66f… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | c99b02c4232a… 2 × 26,460,000 at 44100 Hz | yes | f8c8f3ac009a… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 02f28e5f2593… 2 × 26,460,000 at 44100 Hz | yes | 53e89c33e6e9… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | d780446d8793… 2 × 26,460,000 at 44100 Hz | yes | 87211f887749… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 8db962a86ff2… 2 × 26,459,999 at 44100 Hz | yes | a803d06cdcf2… 2 × 16,826,250 at 44100 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | 191fc42843e0… 2 × 26,460,000 at 44100 Hz | yes | b2752ca50cd5… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | 9f8558f7f587… 2 × 26,459,999 at 44100 Hz | yes | 65f3b3ef0935… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- This machine has no second audio output (1 listed), so Prepare was not opened with a cue output mid-set.
- No alert was shown during the session (no late deck, no record running out).

