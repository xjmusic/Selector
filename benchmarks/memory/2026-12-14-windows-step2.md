# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 7d5f54e), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 56 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,963 samples over 900.4 s of session (largest gap between samples: 154 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 529 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 761 MB | | |
| peak | 1,690 MB at 7:33 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 85.9% (773.2 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 1,064 MB, peak 2,279 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 81 MB | 136 MB |
| GPU | 403 MB | 698 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 15 MB |

## Steady state

Over the 14,057 samples in which nothing was being decoded or prepared: renderer 528 MB (median), of which audio on the decks 389 MB (median 2 decks; at most 573 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 143 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 874 MB |
| ledger peak (every change, since the app started) | 1,045 MB (within the limit) |
| loads admitted | 57 |
| loads that waited | 3 (total 28.1 s, longest 14.6 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 41 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:33, 1,690 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 199 MB |
| Deck (scheduled) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 193 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **392 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,298 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,216 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 8:26: 951 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 199 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 193 MB |
| Deck (scheduled) | Ten Minutes WAV (WAV 16/44.1) | 181 MB |
| **Audio the app holds (sum of the above)** | | **573 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 378 MB |

Against the 82 MB the renderer held before the session, "everything else" is 296 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

56 preparations ran (5 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 88 MB | 88 MB | 824 MB | 737 MB | 2.4 s |
| 0:02 | Ten Minutes M4A | m4a | 230 MB | no | no | 509 MB | 305 MB | 1,441 MB | 1,135 MB | 1.9 s |
| 0:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 494 MB | 330 MB | 864 MB | 534 MB | 2.7 s |
| 0:30 | Ten Minutes WAV | wav | 212 MB | no | no | 503 MB | 339 MB | 714 MB | 375 MB | 1.2 s |
| 0:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 482 MB | 329 MB | 870 MB | 541 MB | 2.4 s |
| 1:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 492 MB | 324 MB | 898 MB | 574 MB | 2.0 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 498 MB | 346 MB | 704 MB | 358 MB | 1.0 s |
| 1:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 484 MB | 322 MB | 888 MB | 566 MB | 1.6 s |
| 1:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 501 MB | 325 MB | 837 MB | 513 MB | 1.8 s |
| 2:00 | Ten Minutes M4A | m4a | — | no | no | 497 MB | 331 MB | 1,452 MB | 1,121 MB | 1.6 s |
| 2:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 503 MB | 330 MB | 848 MB | 518 MB | 1.9 s |
| 2:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 500 MB | 328 MB | 704 MB | 376 MB | 1.1 s |
| 2:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 487 MB | 332 MB | 839 MB | 508 MB | 1.9 s |
| 3:00 | Ten Minutes WAV | wav | 212 MB | no | no | 498 MB | 340 MB | 727 MB | 387 MB | 1.0 s |
| 3:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 494 MB | 339 MB | 1,464 MB | 1,124 MB | 1.9 s |
| 3:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 508 MB | 333 MB | 896 MB | 563 MB | 1.5 s |
| 4:30 | Ten Minutes Opus | ogg | — | no | no | 518 MB | 365 MB | 502 MB | 137 MB | 0.5 s |
| 4:32 | Ten Minutes M4A | m4a | 230 MB | no | no | 747 MB | 353 MB | 1,492 MB | 1,139 MB | 1.8 s |
| 4:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 530 MB | 363 MB | 732 MB | 369 MB | 0.9 s |
| 5:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 516 MB | 362 MB | 900 MB | 539 MB | 2.2 s |
| 5:15 | Ten Minutes WAV | wav | 212 MB | no | no | 522 MB | 354 MB | 738 MB | 384 MB | 1.1 s |
| 5:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 516 MB | 359 MB | 927 MB | 568 MB | 2.1 s |
| 5:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 529 MB | 355 MB | 870 MB | 515 MB | 1.9 s |
| 6:00 | Ten Minutes WAV | wav | 212 MB | no | no | 525 MB | 374 MB | 741 MB | 367 MB | 1.0 s |
| 6:15 | Ten Minutes Opus | ogg | — | no | no | 517 MB | 355 MB | 870 MB | 515 MB | 1.8 s |
| 6:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 526 MB | 352 MB | 897 MB | 544 MB | 2.4 s |
| 6:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 525 MB | 366 MB | 924 MB | 558 MB | 2.2 s |
| 7:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 532 MB | 366 MB | 907 MB | 540 MB | 2.5 s |
| 7:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 521 MB | 349 MB | 870 MB | 521 MB | 1.9 s |
| 7:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | yes | 527 MB | 352 MB | 1,166 MB | 814 MB | 2.4 s |
| 7:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 753 MB | 587 MB | 1,128 MB | 541 MB | 2.5 s |
| 8:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 759 MB | 349 MB | 905 MB | 556 MB | 2.3 s |
| 8:25 | Ten Minutes WAV | wav | 212 MB | yes | no | 536 MB | 536 MB | 951 MB | 415 MB | 1.1 s |
| 8:31 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 725 MB | 580 MB | 940 MB | 360 MB | 1.0 s |
| 9:11 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 544 MB | 370 MB | 913 MB | 542 MB | 2.5 s |
| 9:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 531 MB | 369 MB | 934 MB | 565 MB | 2.1 s |
| 9:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 546 MB | 367 MB | 884 MB | 517 MB | 2.0 s |
| 9:46 | Ten Minutes M4A | m4a | 230 MB | no | no | 538 MB | 369 MB | 1,493 MB | 1,123 MB | 1.8 s |
| 10:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 536 MB | 370 MB | 933 MB | 563 MB | 2.1 s |
| 10:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 536 MB | 364 MB | 904 MB | 540 MB | 2.4 s |
| 10:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 531 MB | 362 MB | 1,489 MB | 1,126 MB | 1.8 s |
| 10:45 | Ten Minutes Opus | ogg | — | no | no | 533 MB | 359 MB | 876 MB | 517 MB | 1.9 s |
| 11:01 | Ten Minutes M4A | m4a | — | no | no | 528 MB | 368 MB | 1,484 MB | 1,116 MB | 1.6 s |
| 11:15 | Ten Minutes Opus | ogg | — | no | no | 536 MB | 360 MB | 867 MB | 507 MB | 1.9 s |
| 11:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 535 MB | 382 MB | 738 MB | 355 MB | 1.0 s |
| 11:45 | Ten Minutes Opus | ogg | — | no | no | 516 MB | 361 MB | 878 MB | 517 MB | 1.9 s |
| 12:00 | Ten Minutes WAV | wav | 212 MB | no | no | 539 MB | 371 MB | 740 MB | 369 MB | 1.4 s |
| 12:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 518 MB | 358 MB | 740 MB | 382 MB | 1.0 s |
| 12:30 | Ten Minutes Opus | ogg | — | no | no | 513 MB | 358 MB | 873 MB | 515 MB | 1.9 s |
| 12:52 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 534 MB | 534 MB | 943 MB | 409 MB | 1.1 s |
| 13:30 | Ten Minutes WAV | wav | 212 MB | yes | no | 542 MB | 542 MB | 948 MB | 407 MB | 1.0 s |
| 13:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 529 MB | 386 MB | 1,493 MB | 1,107 MB | 1.7 s |
| 14:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 539 MB | 373 MB | 910 MB | 537 MB | 2.4 s |
| 14:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 537 MB | 380 MB | 740 MB | 360 MB | 1.0 s |
| 14:30 | Ten Minutes WAV | wav | 212 MB | no | no | 523 MB | 363 MB | 744 MB | 381 MB | 1.1 s |
| 14:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 525 MB | 370 MB | 1,494 MB | 1,124 MB | 1.7 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 8 (8) | 360 MB | 409 MB | 943 MB | 943 MB |
| flac | 7 (7) | 565 MB | 574 MB | 934 MB | — |
| m4a | 9 (9) | 1,124 MB | 1,139 MB | 1,494 MB | — |
| mp3 | 11 (10) | 540 MB | 556 MB | 1,166 MB | — |
| ogg | 13 (12) | 515 MB | 521 MB | 884 MB | — |
| wav | 8 (8) | 381 MB | 415 MB | 951 MB | 951 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,690 MB |
| 15:00 | Stop | 1,302 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 3 (2 waits, longest 14.6 s). "engine: Loading "Ten Minutes Opus" waited 14.6 s for the transition to finish."; "engine: Prepare waited 2.5 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes MP3 320" waited 11.0 s for the transition to finish."

