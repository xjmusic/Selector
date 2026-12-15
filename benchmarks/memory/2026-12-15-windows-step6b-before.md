# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit ca376fe, main), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,915 samples over 900.6 s of session (largest gap between samples: 327 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 420 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 447 MB | | |
| peak | 900 MB at 7:35 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 4.2% (37.4 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 86 MB median.
Whole app (every Electron process), private bytes: median 889 MB, peak 2,169 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 420 MB | 447 MB | 900 MB |
| decode helper, while one was running or waiting (98.0% of samples) | 26 MB | 499 MB | 1,187 MB |
| whole app | 889 MB | 1,232 MB | 2,169 MB |

Helper isolation: **held**. 60 distinct helper pids over 17,758 samples, none of them the app window's (pid 38840).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 132 MB |
| Decoder helper | 26 MB | 1,187 MB |
| GPU | 284 MB | 751 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 13,478 samples in which nothing was being decoded or prepared: renderer 424 MB (median), of which audio on the decks 275 MB (median 2 decks; at most 395 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 145 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 736 MB |
| ledger peak (every change, since the app started) | 736 MB (within the limit) |
| loads admitted | 55 |
| loads that waited | 4 (total 33.6 s, longest 14.4 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 43 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:35, 900 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Deck (scheduled) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 141 MB |
| **Audio the app holds (sum of the above)** | | **275 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 624 MB |

Against the 86 MB the renderer held before the session, "everything else" is 539 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 4:03: 567 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 129 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Deck (scheduled) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| **Audio the app holds (sum of the above)** | | **395 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 171 MB |

Against the 86 MB the renderer held before the session, "everything else" is 86 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 24 | flac | — | no | yes | 97 MB | 97 MB | 240 MB | 143 MB | 1.3 s | helper | 610 MB |
| 0:01 | Ten Minutes FLAC 16 | flac | — | no | no | 99 MB | 99 MB | 401 MB | 302 MB | 2.0 s | helper | 701 MB |
| 0:15 | Ten Minutes MP3 320 | mp3 | — | no | no | 401 MB | 257 MB | 410 MB | 153 MB | 2.3 s | helper | 593 MB |
| 0:30 | Ten Minutes Opus | ogg | — | no | no | 404 MB | 255 MB | 409 MB | 154 MB | 1.9 s | helper | 568 MB |
| 0:45 | Ten Minutes M4A | m4a | — | no | no | 411 MB | 411 MB | 413 MB | 2 MB | 4.1 s | helper | 1,187 MB |
| 1:00 | Ten Minutes Vorbis | ogg | — | no | no | 410 MB | 263 MB | 410 MB | 147 MB | 2.7 s | helper | 611 MB |
| 1:15 | Ten Minutes AIFF | aiff | — | no | no | 390 MB | 390 MB | 391 MB | 1 MB | 0.7 s | helper | 340 MB |
| 1:30 | Ten Minutes MP3 V0 | mp3 | — | no | no | 388 MB | 254 MB | 405 MB | 150 MB | 2.3 s | helper | 586 MB |
| 1:45 | Ten Minutes WAV | wav | — | no | no | 401 MB | 257 MB | 400 MB | 143 MB | 0.7 s | helper | 357 MB |
| 2:00 | Ten Minutes FLAC 16 | flac | — | no | no | 406 MB | 262 MB | 419 MB | 158 MB | 2.0 s | helper | 622 MB |
| 2:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 415 MB | 263 MB | 418 MB | 155 MB | 2.2 s | helper | 586 MB |
| 2:30 | Ten Minutes Vorbis | ogg | — | no | no | 415 MB | 274 MB | 419 MB | 145 MB | 2.2 s | helper | 609 MB |
| 2:45 | Ten Minutes Opus | ogg | — | no | no | 413 MB | 266 MB | 417 MB | 151 MB | 2.0 s | helper | 567 MB |
| 3:00 | Ten Minutes WAV | wav | — | no | no | 422 MB | 422 MB | 426 MB | 3 MB | 0.8 s | helper | 352 MB |
| 3:15 | Ten Minutes FLAC 16 | flac | — | no | no | 421 MB | 286 MB | 440 MB | 154 MB | 1.9 s | helper | 619 MB |
| 3:30 | Ten Minutes WAV | wav | — | no | no | 432 MB | 431 MB | 431 MB | 0 MB | 0.7 s | helper | 347 MB |
| 4:00 | Ten Minutes AIFF | aiff | — | yes | no | 419 MB | 419 MB | 565 MB | 146 MB | 0.7 s | helper | 338 MB |
| 4:37 | Ten Minutes M4A | m4a | — | no | no | 421 MB | 297 MB | 445 MB | 149 MB | 1.9 s | helper | 1,186 MB |
| 4:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 439 MB | 296 MB | 445 MB | 149 MB | 3.3 s | helper | 591 MB |
| 5:00 | Ten Minutes Opus | ogg | — | no | no | 440 MB | 289 MB | 443 MB | 154 MB | 2.1 s | helper | 569 MB |
| 5:15 | Ten Minutes FLAC 16 | flac | — | no | no | 439 MB | 297 MB | 448 MB | 151 MB | 1.9 s | helper | 619 MB |
| 5:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 444 MB | 444 MB | 444 MB | 0 MB | 2.6 s | helper | 593 MB |
| 5:45 | Ten Minutes AIFF | aiff | — | no | no | 439 MB | 439 MB | 440 MB | 1 MB | 0.7 s | helper | 336 MB |
| 6:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 426 MB | 295 MB | 446 MB | 151 MB | 2.1 s | helper | 586 MB |
| 6:15 | Ten Minutes FLAC 16 | flac | — | no | no | 437 MB | 295 MB | 453 MB | 158 MB | 1.9 s | helper | 620 MB |
| 6:30 | Ten Minutes Opus | ogg | — | no | no | 449 MB | 297 MB | 446 MB | 149 MB | 1.9 s | helper | 566 MB |
| 6:45 | Ten Minutes AIFF | aiff | — | no | no | 443 MB | 300 MB | 437 MB | 137 MB | 0.7 s | helper | 352 MB |
| 7:00 | Ten Minutes MP3 320 | mp3 | — | no | no | 428 MB | 294 MB | 447 MB | 153 MB | 2.1 s | helper | 590 MB |
| 7:15 | Ten Minutes AIFF | aiff | — | no | no | 440 MB | 299 MB | 437 MB | 137 MB | 0.6 s | helper | 353 MB |
| 7:31 | Ten Minutes MP3 320 | mp3 | — | no | yes | 427 MB | 299 MB | 447 MB | 148 MB | 2.2 s | helper | 591 MB |
| 7:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 634 MB | 488 MB | 637 MB | 149 MB | 2.1 s | helper | 586 MB |
| 8:00 | Ten Minutes Vorbis | ogg | — | no | no | 649 MB | 272 MB | 422 MB | 150 MB | 2.3 s | helper | 610 MB |
| 9:10 | Ten Minutes FLAC 16 | flac | — | no | no | 414 MB | 281 MB | 436 MB | 155 MB | 2.1 s | helper | 700 MB |
| 9:15 | Ten Minutes AIFF | aiff | — | no | no | 428 MB | 428 MB | 429 MB | 1 MB | 0.7 s | helper | 453 MB |
| 9:30 | Ten Minutes Opus | ogg | — | no | no | 411 MB | 281 MB | 430 MB | 150 MB | 2.5 s | helper | 566 MB |
| 9:46 | Ten Minutes AIFF | aiff | — | no | no | 427 MB | 427 MB | 429 MB | 2 MB | 0.9 s | helper | 338 MB |
| 10:00 | Ten Minutes FLAC 16 | flac | — | no | no | 416 MB | 276 MB | 433 MB | 157 MB | 4.3 s | helper | 619 MB |
| 10:15 | Ten Minutes M4A | m4a | — | no | no | 429 MB | 283 MB | 432 MB | 149 MB | 1.9 s | helper | 1,185 MB |
| 10:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 424 MB | 276 MB | 429 MB | 153 MB | 3.0 s | helper | 593 MB |
| 10:45 | Ten Minutes FLAC 16 | flac | — | no | no | 425 MB | 281 MB | 434 MB | 153 MB | 2.1 s | helper | 619 MB |
| 11:00 | Ten Minutes AIFF | aiff | — | no | no | 430 MB | 430 MB | 432 MB | 2 MB | 0.7 s | helper | 334 MB |
| 11:15 | Ten Minutes FLAC 16 | flac | — | no | no | 416 MB | 276 MB | 435 MB | 159 MB | 3.6 s | helper | 624 MB |
| 11:30 | Ten Minutes MP3 V0 | mp3 | — | no | no | 432 MB | 432 MB | 434 MB | 1 MB | 2.5 s | helper | 586 MB |
| 11:45 | Ten Minutes FLAC 16 | flac | — | no | no | 424 MB | 282 MB | 436 MB | 154 MB | 2.0 s | helper | 622 MB |
| 12:00 | Ten Minutes M4A | m4a | — | no | no | 434 MB | 434 MB | 435 MB | 1 MB | 1.8 s | helper | 1,186 MB |
| 12:15 | Ten Minutes Opus | ogg | — | no | no | 427 MB | 284 MB | 432 MB | 148 MB | 2.1 s | helper | 567 MB |
| 12:30 | Ten Minutes AIFF | aiff | — | no | no | 423 MB | 423 MB | 426 MB | 3 MB | 0.8 s | helper | 336 MB |
| 13:29 | Ten Minutes MP3 320 | mp3 | — | no | yes | 420 MB | 279 MB | 280 MB | 0 MB | 0.8 s | helper | 497 MB |
| 13:30 | Ten Minutes M4A | m4a | — | no | no | 280 MB | 272 MB | 423 MB | 151 MB | 1.7 s | helper | 1,185 MB |
| 13:45 | Ten Minutes FLAC 16 | flac | — | no | no | 423 MB | 280 MB | 431 MB | 151 MB | 2.0 s | helper | 623 MB |
| 14:00 | Ten Minutes M4A | m4a | — | no | no | 426 MB | 281 MB | 429 MB | 148 MB | 1.6 s | helper | 1,186 MB |
| 14:15 | Ten Minutes MP3 320 | mp3 | — | no | no | 421 MB | 271 MB | 424 MB | 153 MB | 2.4 s | helper | 590 MB |
| 14:30 | Ten Minutes MP3 V0 | mp3 | — | no | no | 419 MB | 278 MB | 426 MB | 148 MB | 2.1 s | helper | 586 MB |
| 14:45 | Ten Minutes Opus | ogg | — | no | no | 421 MB | 279 MB | 428 MB | 149 MB | 2.1 s | helper | 567 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 9 (9) | 2 MB | 146 MB | 565 MB | 565 MB | 338 MB | 453 MB |
| flac | 12 (11) | 155 MB | 302 MB | 453 MB | — | 620 MB | 701 MB |
| m4a | 6 (6) | 148 MB | 151 MB | 445 MB | — | 1,186 MB | 1,187 MB |
| mp3 | 14 (12) | 150 MB | 155 MB | 637 MB | — | 586 MB | 593 MB |
| ogg | 10 (10) | 149 MB | 154 MB | 446 MB | — | 567 MB | 611 MB |
| wav | 3 (3) | 3 MB | 143 MB | 431 MB | — | 352 MB | 357 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:31 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 900 MB |
| 15:00 | Stop | 432 MB |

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
- Audio-memory lines in the session log: 4 (3 waits, longest 14.4 s). "engine: Loading "Ten Minutes M4A" waited 6.7 s for the transition to finish."; "engine: Prepare waited 2.4 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes FLAC 16" waited 10.2 s for the transition to finish."; "engine: Loading "Ten Minutes MP3 320" waited 14.4 s for the transition to finish."

