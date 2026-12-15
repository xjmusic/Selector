# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 5a, before: main (de4c961), every compressed format through Chromium's decodeAudioData. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit de4c961), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,966 samples over 900.0 s of session (largest gap between samples: 258 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 419 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 645 MB | | |
| peak | 1,571 MB at 7:34 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 10.4% (93.7 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 81 MB median.
Whole app (every Electron process), private bytes: median 862 MB, peak 2,089 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 81 MB | 137 MB |
| GPU | 299 MB | 726 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 13,690 samples in which nothing was being decoded or prepared: renderer 418 MB (median), of which audio on the decks 278 MB (median 2 decks; at most 393 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 142 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 793 MB |
| ledger peak (every change, since the app started) | 933 MB (within the limit) |
| loads admitted | 55 |
| loads that waited | 4 (total 29.3 s, longest 14.9 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 42 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:34, 1,571 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Deck (scheduled) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 141 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **275 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,296 MB |

Against the 81 MB the renderer held before the session, "everything else" is 1,215 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 4:01: 750 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 126 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Preparing (stretching, aiff) | Ten Minutes AIFF (AIFF 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **472 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 278 MB |

Against the 81 MB the renderer held before the session, "everything else" is 196 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 89 MB | 89 MB | 721 MB | 632 MB | 2.5 s |
| 0:02 | Ten Minutes M4A | m4a | 230 MB | no | no | 360 MB | 233 MB | 1,394 MB | 1,161 MB | 1.9 s |
| 0:16 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 394 MB | 276 MB | 812 MB | 536 MB | 2.5 s |
| 0:30 | Ten Minutes WAV | wav | 212 MB | no | no | 403 MB | 276 MB | 606 MB | 330 MB | 0.9 s |
| 0:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 387 MB | 269 MB | 818 MB | 549 MB | 2.7 s |
| 1:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 391 MB | 288 MB | 847 MB | 559 MB | 2.1 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 396 MB | 282 MB | 569 MB | 286 MB | 0.9 s |
| 1:31 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 386 MB | 274 MB | 838 MB | 564 MB | 1.5 s |
| 1:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 397 MB | 264 MB | 785 MB | 521 MB | 2.8 s |
| 2:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 395 MB | 263 MB | 816 MB | 553 MB | 4.6 s |
| 2:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 401 MB | 279 MB | 1,407 MB | 1,128 MB | 1.7 s |
| 2:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 401 MB | 290 MB | 854 MB | 564 MB | 2.3 s |
| 2:46 | Ten Minutes WAV | wav | 212 MB | no | no | 398 MB | 287 MB | 670 MB | 383 MB | 0.8 s |
| 3:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 393 MB | 276 MB | 818 MB | 543 MB | 2.6 s |
| 3:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 394 MB | 290 MB | 602 MB | 312 MB | 0.9 s |
| 3:30 | Ten Minutes WAV | wav | 212 MB | no | no | 392 MB | 272 MB | 578 MB | 306 MB | 1.0 s |
| 4:00 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 397 MB | 397 MB | 750 MB | 353 MB | 0.9 s |
| 4:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 405 MB | 293 MB | 841 MB | 548 MB | 2.5 s |
| 4:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 420 MB | 300 MB | 809 MB | 509 MB | 2.1 s |
| 5:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 408 MB | 285 MB | 862 MB | 577 MB | 2.0 s |
| 5:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 411 MB | 296 MB | 847 MB | 552 MB | 1.5 s |
| 5:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 412 MB | 283 MB | 833 MB | 550 MB | 2.2 s |
| 5:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 405 MB | 285 MB | 828 MB | 543 MB | 2.6 s |
| 6:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 411 MB | 285 MB | 849 MB | 563 MB | 1.7 s |
| 6:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 411 MB | 291 MB | 829 MB | 539 MB | 2.3 s |
| 6:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 415 MB | 297 MB | 1,422 MB | 1,124 MB | 2.0 s |
| 6:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 408 MB | 283 MB | 585 MB | 302 MB | 0.9 s |
| 7:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 398 MB | 284 MB | 830 MB | 546 MB | 2.5 s |
| 7:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 415 MB | 287 MB | 681 MB | 394 MB | 1.1 s |
| 7:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | yes | 403 MB | 299 MB | 908 MB | 609 MB | 2.7 s |
| 7:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 632 MB | 515 MB | 1,092 MB | 577 MB | 3.7 s |
| 8:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 654 MB | 304 MB | 841 MB | 536 MB | 2.4 s |
| 9:11 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 416 MB | 316 MB | 850 MB | 535 MB | 2.2 s |
| 9:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 428 MB | 303 MB | 821 MB | 518 MB | 2.1 s |
| 9:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 429 MB | 319 MB | 700 MB | 381 MB | 0.9 s |
| 9:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 418 MB | 309 MB | 724 MB | 415 MB | 1.9 s |
| 10:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 430 MB | 318 MB | 867 MB | 549 MB | 1.3 s |
| 10:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 433 MB | 307 MB | 604 MB | 298 MB | 0.9 s |
| 10:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 411 MB | 318 MB | 877 MB | 560 MB | 1.9 s |
| 10:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 427 MB | 309 MB | 844 MB | 535 MB | 2.3 s |
| 11:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 434 MB | 318 MB | 700 MB | 382 MB | 0.9 s |
| 11:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 418 MB | 314 MB | 1,438 MB | 1,124 MB | 1.6 s |
| 11:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 427 MB | 297 MB | 818 MB | 521 MB | 2.0 s |
| 11:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 432 MB | 323 MB | 883 MB | 560 MB | 2.1 s |
| 12:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 433 MB | 311 MB | 848 MB | 538 MB | 2.1 s |
| 12:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 425 MB | 305 MB | 822 MB | 517 MB | 1.9 s |
| 12:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 433 MB | 325 MB | 881 MB | 556 MB | 1.8 s |
| 13:30 | Ten Minutes Opus | ogg | — | no | no | 436 MB | 436 MB | 437 MB | 1 MB | 0.3 s |
| 13:32 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 819 MB | 316 MB | 856 MB | 540 MB | 2.4 s |
| 13:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 442 MB | 320 MB | 639 MB | 319 MB | 1.0 s |
| 14:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 433 MB | 326 MB | 830 MB | 504 MB | 2.2 s |
| 14:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 442 MB | 334 MB | 881 MB | 547 MB | 1.4 s |
| 14:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 440 MB | 319 MB | 833 MB | 514 MB | 2.0 s |
| 14:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 441 MB | 316 MB | 712 MB | 396 MB | 0.9 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 10 (10) | 319 MB | 396 MB | 750 MB | 750 MB |
| flac | 12 (12) | 560 MB | 577 MB | 1,092 MB | — |
| m4a | 4 (4) | 1,124 MB | 1,161 MB | 1,438 MB | — |
| mp3 | 15 (14) | 540 MB | 553 MB | 908 MB | — |
| ogg | 10 (9) | 514 MB | 521 MB | 833 MB | — |
| wav | 3 (3) | 330 MB | 383 MB | 670 MB | — |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,571 MB |
| 15:00 | Stop | 847 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 4 (3 waits, longest 14.9 s). "engine: Loading "Ten Minutes MP3 320" waited 0.3 s for the transition to finish."; "engine: Prepare waited 2.7 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes MP3 V0" waited 11.4 s for the transition to finish."; "engine: Loading "Ten Minutes Opus" waited 14.9 s for the transition to finish."

