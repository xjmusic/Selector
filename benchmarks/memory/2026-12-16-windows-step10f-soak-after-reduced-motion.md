# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 6ce9583), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2.5 hours (150 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 274 accepted, refused: 3 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 7 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 3 beats, too soon to load another record before it."; 6 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 900 samples over 8990.0 s of session (largest gap between samples: 10062 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 204 MB | ≤ 400 MB | met |
| 95th percentile | 279 MB | | |
| peak | 449 MB at 120:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 564 MB, peak 1,145 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 204 MB | 279 MB | 449 MB |
| decode helper, while one was running or waiting (30.8% of samples) | 24 MB | 28 MB | 621 MB |
| whole app | 564 MB | 748 MB | 1,145 MB |

Helper isolation: **held**. 77 distinct helper pids over 278 samples, none of them the app window's (pid 37192).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 131 MB |
| Decoder helper | 24 MB | 621 MB |
| GPU | 209 MB | 444 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 892 samples in which nothing was being decoded or prepared: renderer 204 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 131 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 78 |
| loads that waited | 3 (total 15.8 s, longest 11.2 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 62 |

Lock-in: 33 of 33 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 3, longest 11.2 s (**over the 10 s limit**).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2.5 hours (session 9000.0 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 0.05 ± 5.53 MB/h | 120 | met |
| app renderer less the audio the app holds (no deck-to-deck noise) | 2.94 ± 0.29 MB/h | 120 | reported |
| decode helper (minutes with one) | -10.52 ± 7.07 MB/h | 59 | reported |
| whole app | 39.29 ± 13.76 MB/h | 120 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 201 MB | 441 MB | 360 |
| 1–2 | 204 MB | 376 MB | 360 |
| 2–3 | 206 MB | 449 MB | 180 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 120:14, 449 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 131 MB |

The highest point during a blend, at 125:55: 280 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 136 MB |

## Each preparation

6 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:05 | Ten Minutes MP3 320 | mp3 | — | no | no | 86 MB | 86 MB | 178 MB | 91 MB | 0.0 s | helper | 484 MB |
| 7:24 | Ten Minutes Vorbis | ogg | — | no | no | 187 MB | 183 MB | 183 MB | 0 MB | 0.0 s | helper | 169 MB |
| 38:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 196 MB | 189 MB | 189 MB | 0 MB | 0.0 s | helper | 266 MB |
| 70:24 | Ten Minutes MP3 320 | mp3 | — | no | no | 204 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 591 MB |
| 124:14 | Ten Minutes FLAC 16 | flac | — | no | no | 199 MB | 199 MB | 200 MB | 0 MB | 0.0 s | helper | 621 MB |
| 133:14 | Ten Minutes FLAC 24 | flac | — | no | no | 200 MB | 200 MB | 200 MB | 0 MB | 0.0 s | helper | 31 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 2 (2) | 0 MB | 0 MB | 200 MB | — | 31 MB | 621 MB |
| mp3 | 3 (3) | 0 MB | 91 MB | 204 MB | — | 484 MB | 591 MB |
| ogg | 1 (1) | 0 MB | 0 MB | 183 MB | — | 169 MB | 169 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| flac | 2 | 230 MB | 31 MB / 621 MB | 663 MB | 0.13 / 2.69 | 2.88 | -95% / -6% | **FLAGGED** |
| mp3 | 3 | 230 MB | 484 MB / 591 MB | 634 MB | 2.10 / 2.57 | 2.75 | -24% / -7% | **FLAGGED** |
| ogg | 1 | 230 MB | 169 MB / 169 MB | 674 MB | 0.74 / 0.74 | 2.93 | -75% / -75% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 441 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 372 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 376 MB |
| 120:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 449 MB |
| 150:00 | Stop | 126 MB |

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
- Prepare's audition loaded during the set: 14.0 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 3. "engine: Prepare waited 2.1 s to load "Ten Minutes MP3 320" while the set needed the memory."; "engine: Prepare waited 11.2 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 2.5 s to load "Ten Minutes M4A" while the set needed the memory."

