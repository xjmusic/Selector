# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 45726e2), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 1.5 hours (90 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 168 accepted, refused: 1 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it."; 5 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 540 samples over 5390.0 s of session (largest gap between samples: 10015 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 208 MB | ≤ 400 MB | met |
| 95th percentile | 286 MB | | |
| peak | 442 MB at 30:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 618 MB, peak 1,133 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 208 MB | 286 MB | 442 MB |
| decode helper, while one was running or waiting (32.2% of samples) | 24 MB | 29 MB | 583 MB |
| whole app | 618 MB | 783 MB | 1,133 MB |

Helper isolation: **held**. 50 distinct helper pids over 175 samples, none of them the app window's (pid 52368).

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 132 MB |
| Decoder helper | 24 MB | 583 MB |
| GPU | 233 MB | 489 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 15 MB |

## Steady state

Over the 534 samples in which nothing was being decoded or prepared: renderer 208 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 132 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 314 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 50 |
| loads that waited | 1 (total 2.2 s, longest 2.2 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 41 |

Lock-in: 20 of 20 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 2.2 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

1.5 hours (session 5400.0 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 9.05 ± 16.28 MB/h | 60 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 15.39 ± 1.09 MB/h | 60 | reported |
| decode helper (minutes with one) | -0.17 ± 0.96 MB/h | 29 | reported |
| whole app | -55.33 ± 42.42 MB/h | 60 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 200 MB | 442 MB | 360 |
| 1–2 | 213 MB | 384 MB | 180 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 30:14, 442 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **313 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 129 MB |

The highest point during a blend, at 71:34: 288 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 143 MB |

## Each preparation

5 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 7:24 | Ten Minutes FLAC 16 | flac | — | no | no | 184 MB | 184 MB | 185 MB | 1 MB | 0.0 s | helper | 59 MB |
| 29:54 | Ten Minutes Vorbis | ogg | — | no | no | 191 MB | 191 MB | 191 MB | 0 MB | 0.0 s | helper | 583 MB |
| 61:24 | Ten Minutes Vorbis | ogg | — | no | no | 207 MB | 207 MB | 209 MB | 2 MB | 0.0 s | helper | 510 MB |
| 70:24 | Ten Minutes Opus | ogg | — | no | no | 210 MB | 209 MB | 209 MB | 0 MB | 0.0 s | helper | 210 MB |
| 79:24 | Ten Minutes M4A | m4a | — | no | no | 206 MB | 206 MB | 206 MB | 0 MB | 0.0 s | helper | 96 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 1 (1) | 1 MB | 1 MB | 185 MB | — | 59 MB | 59 MB |
| m4a | 1 (1) | 0 MB | 0 MB | 206 MB | — | 96 MB | 96 MB |
| ogg | 3 (3) | 0 MB | 2 MB | 209 MB | — | 510 MB | 583 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| flac | 1 | 230 MB | 59 MB / 59 MB | 663 MB | 0.26 / 0.26 | 2.88 | -91% / -91% | **FLAGGED** |
| m4a | 1 | 230 MB | 96 MB / 96 MB | 1,231 MB | 0.42 / 0.42 | 5.34 | -92% / -92% | **FLAGGED** |
| ogg | 3 | 230 MB | 510 MB / 583 MB | 674 MB | 2.21 / 2.53 | 2.93 | -24% / -13% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 442 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 384 MB |
| 90:00 | Stop | 137 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 5a5b92478ab8… 2 × 28,800,000 at 48000 Hz | yes | 17d47463bc6e… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 56ac8bde6529… 2 × 28,800,000 at 48000 Hz | yes | 76178ccd555d… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 6e2354a078f8… 2 × 28,800,000 at 48000 Hz | yes | 4e218129388a… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | 3ab29a64c0bc… 2 × 28,800,000 at 48000 Hz | yes | 1ffca13ef726… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | dbddc3a0429a… 2 × 28,800,000 at 48000 Hz | yes | 400917d67dca… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | bf2b281c1882… 2 × 28,800,000 at 48000 Hz | yes | 98b31a62781d… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- The page prefers reduced motion (emulated: --reduced-motion).
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 14.4 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.2 s to load "Ten Minutes M4A" while the set needed the memory."

