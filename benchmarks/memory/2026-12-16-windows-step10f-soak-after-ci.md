# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 6ce9583), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 7763 64-Core Processor (4 threads), 16 GiB RAM, win32 10.0.26100
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 5 hours (300 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 547 accepted, refused: 33 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 3 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it."; 16 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** none on this machine; Prepare not opened
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 1,800 samples over 17990.3 s of session (largest gap between samples: 10007 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 194 MB | ≤ 400 MB | met |
| 95th percentile | 262 MB | | |
| peak | 266 MB at 254:05 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 334 MB, peak 979 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 194 MB | 262 MB | 266 MB |
| decode helper, while one was running or waiting (30.7% of samples) | 24 MB | 28 MB | 623 MB |
| whole app | 334 MB | 440 MB | 979 MB |

Helper isolation: **held**. 139 distinct helper pids over 554 samples, none of them the app window's (pid 5372).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 133 MB |
| Decoder helper | 24 MB | 623 MB |
| GPU | 20 MB | 20 MB |
| Utility: audio.mojom.AudioService | 10 MB | 10 MB |
| Utility: network.mojom.NetworkService | 12 MB | 12 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 1,784 samples in which nothing was being decoded or prepared: renderer 194 MB (median), of which audio on the decks 67 MB (median 1 decks; at most 134 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 126 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 140 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 150 |
| loads that waited | 0 (total 0.0 s, longest 0.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 119 |

Lock-in: 67 of 67 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: none.

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

5 hours (session 18000.1 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 1.69 ± 1.48 MB/h | 270 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 0.77 ± 0.07 MB/h | 270 | reported |
| decode helper (minutes with one) | 4.47 ± 3.05 MB/h | 123 | reported |
| whole app | 1.94 ± 1.91 MB/h | 270 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 190 MB | 260 MB | 360 |
| 1–2 | 194 MB | 264 MB | 360 |
| 2–3 | 194 MB | 263 MB | 360 |
| 3–4 | 195 MB | 265 MB | 360 |
| 4–5 | 196 MB | 266 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 254:05, 266 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 67 MB |
| **Audio the app holds (sum of the above)** | | **134 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 132 MB |

The highest point during a blend, at 291:35: 265 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 67 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 132 MB |

## Each preparation

16 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes FLAC 24 | flac | — | no | no | 84 MB | 84 MB | 163 MB | 80 MB | 0.0 s | helper | 369 MB |
| 2:44 | Ten Minutes MP3 V0 | mp3 | — | no | no | 174 MB | 173 MB | 173 MB | 0 MB | 0.0 s | helper | 179 MB |
| 34:15 | Ten Minutes FLAC 24 | flac | — | no | no | 189 MB | 183 MB | 183 MB | 0 MB | 0.0 s | helper | 622 MB |
| 43:15 | Ten Minutes Opus | ogg | — | no | no | 189 MB | 189 MB | 190 MB | 1 MB | 0.0 s | helper | 77 MB |
| 56:35 | Ten Minutes MP3 V0 | mp3 | — | no | no | 190 MB | 190 MB | 190 MB | 0 MB | 0.0 s | helper | 121 MB |
| 79:05 | Ten Minutes FLAC 24 | flac | — | no | no | 192 MB | 192 MB | 192 MB | 0 MB | 0.0 s | helper | 623 MB |
| 101:25 | Ten Minutes FLAC 16 | flac | — | no | no | 192 MB | 186 MB | 186 MB | 0 MB | 0.0 s | helper | 328 MB |
| 146:15 | Ten Minutes FLAC 16 | flac | — | no | no | 193 MB | 193 MB | 193 MB | 0 MB | 0.0 s | helper | 519 MB |
| 159:35 | Ten Minutes FLAC 24 | flac | — | no | no | 192 MB | 192 MB | 192 MB | 0 MB | 0.0 s | helper | 623 MB |
| 168:35 | Ten Minutes AIFF | aiff | — | no | no | 193 MB | 193 MB | 194 MB | 1 MB | 0.0 s | helper | 316 MB |
| 191:05 | Ten Minutes M4A | m4a | — | no | no | 196 MB | 189 MB | 189 MB | 0 MB | 0.0 s | helper | 468 MB |
| 204:25 | Ten Minutes MP3 320 | mp3 | — | no | no | 192 MB | 188 MB | 188 MB | 0 MB | 0.0 s | helper | 446 MB |
| 213:25 | Ten Minutes FLAC 16 | flac | — | no | no | 193 MB | 186 MB | 186 MB | 0 MB | 0.0 s | helper | 329 MB |
| 244:55 | Ten Minutes MP3 320 | mp3 | — | no | no | 194 MB | 194 MB | 194 MB | 0 MB | 0.0 s | helper | 423 MB |
| 253:55 | Ten Minutes AIFF | aiff | — | no | no | 194 MB | 194 MB | 194 MB | 0 MB | 0.0 s | helper | 315 MB |
| 267:15 | Ten Minutes Vorbis | ogg | — | no | no | 196 MB | 196 MB | 196 MB | 0 MB | 0.0 s | helper | 128 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 0 MB | 1 MB | 194 MB | — | 315 MB | 316 MB |
| flac | 7 (7) | 0 MB | 80 MB | 193 MB | — | 519 MB | 623 MB |
| m4a | 1 (1) | 0 MB | 0 MB | 189 MB | — | 468 MB | 468 MB |
| mp3 | 4 (4) | 0 MB | 0 MB | 194 MB | — | 179 MB | 446 MB |
| ogg | 2 (2) | 0 MB | 1 MB | 196 MB | — | 77 MB | 128 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| aiff | 2 | 212 MB | 315 MB / 316 MB | 416 MB | 1.49 / 1.49 | 1.96 | -24% / -24% | **FLAGGED** |
| flac | 7 | 212 MB | 519 MB / 623 MB | 665 MB | 2.45 / 2.94 | 3.14 | -22% / -6% | **FLAGGED** |
| m4a | 1 | 212 MB | 468 MB / 468 MB | 1,229 MB | 2.21 / 2.21 | 5.81 | -62% / -62% | **FLAGGED** |
| mp3 | 4 | 212 MB | 179 MB / 446 MB | 630 MB | 0.85 / 2.11 | 2.97 | -72% / -30% | **FLAGGED** |
| ogg | 2 | 212 MB | 77 MB / 128 MB | 674 MB | 0.36 / 0.61 | 3.18 | -89% / -81% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 300:00 | Stop |  |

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
- The page prefers reduced motion.
- No alert was shown during the session (no late deck, no record running out).

