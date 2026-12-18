# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit a74ada0), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 18,004 samples over 900.6 s of session (largest gap between samples: 133 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 211 MB | ≤ 400 MB | met |
| 95th percentile | 286 MB | | |
| peak | 454 MB at 7:41 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 88 MB median.
Whole app (every Electron process), private bytes: median 593 MB, peak 2,073 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 211 MB | 286 MB | 454 MB |
| decode helper, while one was running or waiting (40.6% of samples) | 24 MB | 388 MB | 1,185 MB |
| whole app | 593 MB | 977 MB | 2,073 MB |

Helper isolation: **held**. 19 distinct helper pids over 7,402 samples, none of them the app window's (pid 51204).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 133 MB |
| Decoder helper | 24 MB | 1,185 MB |
| GPU | 257 MB | 726 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,375 samples in which nothing was being decoded or prepared: renderer 211 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 138 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 385 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 1.0 s, longest 1.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 10 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 1.0 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## What the renderer held at its peak

At 7:41, 454 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (scheduled) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **313 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 141 MB |

Against the 88 MB the renderer held before the session, "everything else" is 53 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 8:46: 293 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **139 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 154 MB |

Against the 88 MB the renderer held before the session, "everything else" is 65 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 16 | flac | — | no | yes | 96 MB | 96 MB | 178 MB | 82 MB | 2.5 s | helper | 624 MB |
| 0:02 | Ten Minutes MP3 320 | mp3 | — | no | no | 99 MB | 99 MB | 261 MB | 162 MB | 2.9 s | helper | 593 MB |
| 2:50 | Ten Minutes M4A | m4a | — | no | no | 212 MB | 212 MB | 292 MB | 80 MB | 2.6 s | helper | 1,185 MB |
| 3:00 | Ten Minutes WAV | wav | — | no | no | 273 MB | 202 MB | 274 MB | 72 MB | 0.8 s | helper | 285 MB |
| 3:15 | Ten Minutes AIFF | aiff | — | no | no | 259 MB | 193 MB | 269 MB | 76 MB | 0.9 s | helper | 358 MB |
| 3:30 | Ten Minutes FLAC 24 | flac | — | no | no | 266 MB | 198 MB | 279 MB | 81 MB | 1.7 s | helper | 610 MB |
| 7:24 | Ten Minutes Vorbis | ogg | — | no | no | 205 MB | 204 MB | 289 MB | 85 MB | 2.6 s | helper | 614 MB |
| 7:30 | Ten Minutes AIFF | aiff | — | no | yes | 282 MB | 211 MB | 283 MB | 72 MB | 1.0 s | helper | 391 MB |
| 7:45 | Ten Minutes M4A | m4a | — | no | no | 442 MB | 370 MB | 450 MB | 79 MB | 2.0 s | helper | 1,184 MB |
| 8:00 | Ten Minutes AIFF | aiff | — | no | no | 283 MB | 207 MB | 280 MB | 73 MB | 0.9 s | helper | 288 MB |
| 11:51 | Ten Minutes MP3 V0 | mp3 | — | no | no | 203 MB | 203 MB | 287 MB | 83 MB | 2.9 s | helper | 592 MB |
| 12:00 | Ten Minutes WAV | wav | — | no | no | 281 MB | 209 MB | 284 MB | 75 MB | 0.9 s | helper | 388 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 272 MB | 207 MB | 289 MB | 83 MB | 2.8 s | helper | 586 MB |
| 12:30 | Ten Minutes Vorbis | ogg | — | no | no | 285 MB | 208 MB | 292 MB | 84 MB | 2.9 s | helper | 610 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 3 (2) | 73 MB | 76 MB | 283 MB | — | 358 MB | 391 MB |
| flac | 2 (1) | 81 MB | 81 MB | 279 MB | — | 610 MB | 624 MB |
| m4a | 2 (2) | 79 MB | 80 MB | 450 MB | — | 1,184 MB | 1,185 MB |
| mp3 | 3 (3) | 83 MB | 162 MB | 289 MB | — | 592 MB | 593 MB |
| ogg | 2 (2) | 84 MB | 85 MB | 292 MB | — | 610 MB | 614 MB |
| wav | 2 (2) | 72 MB | 75 MB | 284 MB | — | 285 MB | 388 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| aiff | 2 | 212 MB | 288 MB | 516 MB | 1.36 | 2.44 | -44% | **FLAGGED** |
| flac | 1 | 230 MB | 610 MB | 716 MB | 2.65 | 3.11 | -15% | within 20% |
| m4a | 2 | 230 MB | 1,184 MB | 1,281 MB | 5.14 | 5.56 | -8% | within 20% |
| mp3 | 3 | 230 MB | 592 MB | 680 MB | 2.57 | 2.95 | -13% | within 20% |
| ogg | 2 | 230 MB | 610 MB | 674 MB | 2.65 | 2.93 | -9% | within 20% |
| wav | 2 | 212 MB | 285 MB | 516 MB | 1.35 | 2.44 | -45% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 454 MB |
| 15:00 | Stop | 142 MB |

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

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 4.4 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 1.0 s to load "Ten Minutes M4A" while the set needed the memory."

