# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 3b46fc8), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 56 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it."; 13 preparations
- **Memory tier:** forced to low (SELECTOR_MEMORY_TIER)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 18,004 samples over 900.6 s of session (largest gap between samples: 159 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 210 MB | ≤ 400 MB | met |
| 95th percentile | 291 MB | | |
| peak | 464 MB at 7:38 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 89 MB median.
Whole app (every Electron process), private bytes: median 691 MB, peak 1,972 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 210 MB | 291 MB | 464 MB |
| decode helper, while one was running or waiting (38.3% of samples) | 26 MB | 471 MB | 1,185 MB |
| whole app | 691 MB | 950 MB | 1,972 MB |

Helper isolation: **held**. 21 distinct helper pids over 7,091 samples, none of them the app window's (pid 49616).

| other processes | median | peak |
|---|---|---|
| Browser | 89 MB | 134 MB |
| Decoder helper | 26 MB | 1,185 MB |
| GPU | 348 MB | 751 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 14 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,348 samples in which nothing was being decoded or prepared: renderer 210 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 137 MB.

## Audio-memory ledger

Low tier (forced with SELECTOR_MEMORY_TIER), limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 390 MB (within the limit) |
| loads admitted | 14 |
| loads that waited | 1 (total 2.5 s, longest 2.5 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 13 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:38, 464 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 146 MB |

Against the 89 MB the renderer held before the session, "everything else" is 58 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:02: 297 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 152 MB |

Against the 89 MB the renderer held before the session, "everything else" is 63 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

13 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes M4A | m4a | — | no | yes | 98 MB | 98 MB | 179 MB | 81 MB | 2.6 s | helper | 1,184 MB |
| 0:02 | Ten Minutes Vorbis | ogg | — | no | no | 100 MB | 100 MB | 266 MB | 165 MB | 4.1 s | helper | 611 MB |
| 2:42 | Ten Minutes FLAC 24 | flac | — | no | no | 194 MB | 194 MB | 278 MB | 84 MB | 1.7 s | helper | 631 MB |
| 2:45 | Ten Minutes FLAC 16 | flac | — | no | no | 275 MB | 201 MB | 282 MB | 81 MB | 2.2 s | helper | 627 MB |
| 3:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 276 MB | 194 MB | 278 MB | 84 MB | 2.6 s | helper | 589 MB |
| 3:15 | Ten Minutes FLAC 24 | flac | — | no | no | 273 MB | 199 MB | 288 MB | 89 MB | 1.6 s | helper | 612 MB |
| 7:17 | Ten Minutes MP3 320 | mp3 | — | no | no | 208 MB | 204 MB | 287 MB | 83 MB | 2.5 s | helper | 593 MB |
| 7:30 | Ten Minutes Opus | ogg | — | no | yes | 289 MB | 211 MB | 293 MB | 82 MB | 2.4 s | helper | 566 MB |
| 7:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 449 MB | 370 MB | 449 MB | 79 MB | 2.4 s | helper | 590 MB |
| 11:43 | Ten Minutes Opus | ogg | — | no | yes | 208 MB | 207 MB | 212 MB | 5 MB | 1.0 s | helper | 326 MB |
| 11:45 | Ten Minutes WAV | wav | — | no | no | 209 MB | 209 MB | 286 MB | 77 MB | 0.9 s | helper | 391 MB |
| 12:00 | Ten Minutes Vorbis | ogg | — | no | no | 282 MB | 217 MB | 294 MB | 77 MB | 2.7 s | helper | 608 MB |
| 12:15 | Ten Minutes FLAC 16 | flac | — | no | no | 290 MB | 212 MB | 297 MB | 85 MB | 2.3 s | helper | 619 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 4 (4) | 84 MB | 89 MB | 297 MB | — | 619 MB | 631 MB |
| m4a | 1 (0) | — | — | 179 MB | — | 1,184 MB | 1,184 MB |
| mp3 | 3 (3) | 83 MB | 84 MB | 449 MB | — | 590 MB | 593 MB |
| ogg | 4 (2) | 77 MB | 165 MB | 294 MB | — | 566 MB | 611 MB |
| wav | 1 (1) | 77 MB | 77 MB | 286 MB | — | 391 MB | 391 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 464 MB |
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
- Prepare's audition loaded during the set: 5.7 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.5 s to load "Ten Minutes M4A" while the set needed the memory."

