# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 3b46fc8), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 56 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it."; 13 preparations
- **Memory tier:** forced to standard (SELECTOR_MEMORY_TIER)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 18,000 samples over 900.4 s of session (largest gap between samples: 133 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 209 MB | ≤ 400 MB | met |
| 95th percentile | 291 MB | | |
| peak | 463 MB at 7:35 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 88 MB median.
Whole app (every Electron process), private bytes: median 665 MB, peak 2,045 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 209 MB | 291 MB | 463 MB |
| decode helper, while one was running or waiting (38.0% of samples) | 24 MB | 322 MB | 1,187 MB |
| whole app | 665 MB | 882 MB | 2,045 MB |

Helper isolation: **held**. 20 distinct helper pids over 7,043 samples, none of them the app window's (pid 57820).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 135 MB |
| Decoder helper | 24 MB | 1,187 MB |
| GPU | 327 MB | 779 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 17,447 samples in which nothing was being decoded or prepared: renderer 209 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 137 MB.

## Audio-memory ledger

Standard tier (forced with SELECTOR_MEMORY_TIER), limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 391 MB (within the limit) |
| loads admitted | 14 |
| loads that waited | 1 (total 2.2 s, longest 2.2 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 11 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:35, 463 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (scheduled) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **319 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 145 MB |

Against the 88 MB the renderer held before the session, "everything else" is 57 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 9:00: 298 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (audible) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 153 MB |

Against the 88 MB the renderer held before the session, "everything else" is 66 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

13 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Opus | ogg | — | no | yes | 97 MB | 97 MB | 173 MB | 76 MB | 2.4 s | helper | 568 MB |
| 0:02 | Ten Minutes FLAC 24 | flac | — | no | no | 97 MB | 97 MB | 261 MB | 164 MB | 1.9 s | helper | 627 MB |
| 2:42 | Ten Minutes AIFF | aiff | — | no | no | 192 MB | 192 MB | 270 MB | 78 MB | 0.9 s | helper | 389 MB |
| 2:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 262 MB | 195 MB | 276 MB | 81 MB | 2.5 s | helper | 595 MB |
| 3:00 | Ten Minutes FLAC 16 | flac | — | no | no | 265 MB | 186 MB | 271 MB | 85 MB | 2.3 s | helper | 623 MB |
| 3:15 | Ten Minutes FLAC 24 | flac | — | no | no | 273 MB | 201 MB | 283 MB | 81 MB | 1.6 s | helper | 609 MB |
| 7:17 | Ten Minutes WAV | wav | — | no | no | 208 MB | 208 MB | 284 MB | 76 MB | 0.9 s | helper | 388 MB |
| 7:30 | Ten Minutes FLAC 16 | flac | — | no | yes | 285 MB | 209 MB | 293 MB | 84 MB | 2.1 s | helper | 620 MB |
| 7:45 | Ten Minutes M4A | m4a | — | no | no | 447 MB | 368 MB | 447 MB | 79 MB | 2.3 s | helper | 1,187 MB |
| 11:43 | Ten Minutes MP3 V0 | mp3 | — | no | yes | 210 MB | 208 MB | 216 MB | 8 MB | 2.0 s | helper | 592 MB |
| 11:45 | Ten Minutes WAV | wav | — | no | no | 211 MB | 211 MB | 291 MB | 80 MB | 0.9 s | helper | 390 MB |
| 12:01 | Ten Minutes FLAC 16 | flac | — | no | no | 284 MB | 210 MB | 294 MB | 84 MB | 2.1 s | helper | 622 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 292 MB | 216 MB | 294 MB | 78 MB | 2.5 s | helper | 586 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (1) | 78 MB | 78 MB | 270 MB | — | 389 MB | 389 MB |
| flac | 5 (4) | 84 MB | 164 MB | 294 MB | — | 622 MB | 627 MB |
| m4a | 1 (1) | 79 MB | 79 MB | 447 MB | — | 1,187 MB | 1,187 MB |
| mp3 | 3 (2) | 78 MB | 81 MB | 294 MB | — | 592 MB | 595 MB |
| ogg | 1 (0) | — | — | 173 MB | — | 568 MB | 568 MB |
| wav | 2 (2) | 76 MB | 80 MB | 291 MB | — | 388 MB | 390 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 463 MB |
| 15:00 | Stop | 277 MB |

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
- Prepare's audition loaded during the set: 4.9 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.2 s to load "Ten Minutes M4A" while the set needed the memory."

