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

Renderer of the app window, private bytes, 18,008 samples over 900.8 s of session (largest gap between samples: 261 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 205 MB | ≤ 400 MB | met |
| 95th percentile | 284 MB | | |
| peak | 459 MB at 7:35 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 84 MB median.
Whole app (every Electron process), private bytes: median 711 MB, peak 1,952 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 205 MB | 284 MB | 459 MB |
| decode helper, while one was running or waiting (41.3% of samples) | 24 MB | 282 MB | 1,188 MB |
| whole app | 711 MB | 941 MB | 1,952 MB |

Helper isolation: **held**. 22 distinct helper pids over 7,628 samples, none of them the app window's (pid 51232).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 131 MB |
| Decoder helper | 24 MB | 1,188 MB |
| GPU | 322 MB | 808 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,395 samples in which nothing was being decoded or prepared: renderer 206 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 134 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 379 MB |
| ledger peak (every change, since the app started) | 379 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 1.0 s, longest 1.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 11 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:35, 459 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (scheduled) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **139 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 319 MB |

Against the 84 MB the renderer held before the session, "everything else" is 235 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:19: 291 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| **Audio the app holds (sum of the above)** | | **140 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 151 MB |

Against the 84 MB the renderer held before the session, "everything else" is 67 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes MP3 320 | mp3 | — | no | yes | 93 MB | 92 MB | 172 MB | 80 MB | 2.4 s | helper | 590 MB |
| 0:02 | Ten Minutes FLAC 16 | flac | — | no | no | 92 MB | 92 MB | 261 MB | 169 MB | 2.3 s | helper | 627 MB |
| 2:50 | Ten Minutes M4A | m4a | — | no | no | 188 MB | 188 MB | 271 MB | 83 MB | 1.9 s | helper | 1,185 MB |
| 3:00 | Ten Minutes Opus | ogg | — | no | no | 271 MB | 193 MB | 272 MB | 79 MB | 2.3 s | helper | 568 MB |
| 3:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 259 MB | 187 MB | 268 MB | 81 MB | 2.2 s | helper | 586 MB |
| 3:30 | Ten Minutes Opus | ogg | — | no | no | 272 MB | 193 MB | 280 MB | 87 MB | 2.1 s | helper | 570 MB |
| 7:17 | Ten Minutes MP3 V0 | mp3 | — | no | no | 202 MB | 201 MB | 281 MB | 80 MB | 3.1 s | helper | 592 MB |
| 7:30 | Ten Minutes WAV | wav | — | no | yes | 284 MB | 284 MB | 286 MB | 3 MB | 0.9 s | helper | 325 MB |
| 7:45 | Ten Minutes AIFF | aiff | — | no | no | 437 MB | 370 MB | 440 MB | 70 MB | 1.0 s | helper | 284 MB |
| 8:00 | Ten Minutes WAV | wav | — | no | no | 270 MB | 205 MB | 278 MB | 73 MB | 0.9 s | helper | 283 MB |
| 11:51 | Ten Minutes M4A | m4a | — | no | no | 200 MB | 200 MB | 279 MB | 79 MB | 2.1 s | helper | 1,188 MB |
| 12:00 | Ten Minutes FLAC 24 | flac | — | no | no | 279 MB | 205 MB | 284 MB | 80 MB | 1.8 s | helper | 610 MB |
| 12:15 | Ten Minutes AIFF | aiff | — | no | no | 282 MB | 282 MB | 283 MB | 0 MB | 0.9 s | helper | 361 MB |
| 12:30 | Ten Minutes MP3 V0 | mp3 | — | no | no | 269 MB | 204 MB | 288 MB | 83 MB | 2.6 s | helper | 588 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 0 MB | 70 MB | 440 MB | — | 284 MB | 361 MB |
| flac | 2 (2) | 80 MB | 169 MB | 284 MB | — | 610 MB | 627 MB |
| m4a | 2 (2) | 79 MB | 83 MB | 279 MB | — | 1,185 MB | 1,188 MB |
| mp3 | 4 (3) | 81 MB | 83 MB | 288 MB | — | 588 MB | 592 MB |
| ogg | 2 (2) | 79 MB | 87 MB | 280 MB | — | 568 MB | 570 MB |
| wav | 2 (1) | 73 MB | 73 MB | 286 MB | — | 283 MB | 325 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 459 MB |
| 15:00 | Stop | 269 MB |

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
- Prepare's audition loaded during the set: 4.5 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 1.0 s to load "Ten Minutes M4A" while the set needed the memory."

