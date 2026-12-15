# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 7d5f54e), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Memory tier:** forced to low (SELECTOR_MEMORY_TIER)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,935 samples over 900.8 s of session (largest gap between samples: 173 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 516 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 759 MB | | |
| peak | 1,682 MB at 7:35 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 86.6% (780.5 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 1,031 MB, peak 2,256 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 81 MB | 138 MB |
| GPU | 383 MB | 797 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 13,360 samples in which nothing was being decoded or prepared: renderer 514 MB (median), of which audio on the decks 376 MB (median 2 decks; at most 558 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 138 MB.

## Audio-memory ledger

Low tier (forced with SELECTOR_MEMORY_TIER), limit 827 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 1,041 MB |
| ledger peak (every change, since the app started) | 1,041 MB (**over the limit**) |
| loads admitted | 55 |
| loads that waited | 3 (total 12.7 s, longest 6.5 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 2 |
| loads through the built-in decoder | 39 |

Lock-in: 2 of 3 upcoming records had their deck ready when they were locked in; not ready: 8:02 (preparing).

## What the renderer held at its peak

At 7:35, 1,682 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 195 MB |
| Deck (scheduled) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 192 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **387 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,295 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,213 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 8:31: 928 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 195 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 181 MB |
| Preparing (stretching, aiff) | Ten Minutes AIFF (AIFF 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **588 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 339 MB |

Against the 82 MB the renderer held before the session, "everything else" is 257 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | yes | 90 MB | 90 MB | 676 MB | 586 MB | 1.6 s |
| 0:01 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 512 MB | 289 MB | 885 MB | 597 MB | 2.6 s |
| 0:16 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 503 MB | 334 MB | 877 MB | 543 MB | 2.7 s |
| 0:30 | Ten Minutes Opus | ogg | — | no | no | 504 MB | 335 MB | 848 MB | 513 MB | 2.3 s |
| 0:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 498 MB | 334 MB | 1,457 MB | 1,123 MB | 2.0 s |
| 1:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 497 MB | 321 MB | 886 MB | 565 MB | 2.6 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 495 MB | 319 MB | 705 MB | 386 MB | 1.5 s |
| 1:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 489 MB | 333 MB | 874 MB | 541 MB | 3.7 s |
| 1:45 | Ten Minutes WAV | wav | 212 MB | no | no | 496 MB | 336 MB | 712 MB | 376 MB | 1.0 s |
| 2:00 | Ten Minutes Opus | ogg | — | no | no | 496 MB | 326 MB | 847 MB | 521 MB | 1.9 s |
| 2:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 501 MB | 326 MB | 1,457 MB | 1,131 MB | 1.9 s |
| 2:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 500 MB | 323 MB | 875 MB | 552 MB | 2.3 s |
| 2:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 496 MB | 315 MB | 904 MB | 589 MB | 6.1 s |
| 3:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 512 MB | 335 MB | 892 MB | 557 MB | 2.5 s |
| 3:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 499 MB | 330 MB | 729 MB | 399 MB | 1.1 s |
| 3:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 498 MB | 335 MB | 850 MB | 515 MB | 1.9 s |
| 3:50 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 508 MB | 508 MB | 907 MB | 399 MB | 1.0 s |
| 4:30 | Ten Minutes WAV | wav | 212 MB | yes | no | 511 MB | 511 MB | 925 MB | 414 MB | 1.1 s |
| 4:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 517 MB | 344 MB | 894 MB | 550 MB | 4.1 s |
| 5:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 522 MB | 348 MB | 1,477 MB | 1,130 MB | 1.9 s |
| 5:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 518 MB | 340 MB | 903 MB | 563 MB | 3.8 s |
| 5:30 | Ten Minutes WAV | wav | 212 MB | no | no | 518 MB | 337 MB | 733 MB | 395 MB | 1.2 s |
| 5:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 512 MB | 357 MB | 922 MB | 565 MB | 2.2 s |
| 6:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 522 MB | 364 MB | 734 MB | 371 MB | 1.2 s |
| 6:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 503 MB | 341 MB | 924 MB | 583 MB | 2.0 s |
| 6:30 | Ten Minutes WAV | wav | 212 MB | no | no | 521 MB | 343 MB | 733 MB | 390 MB | 1.1 s |
| 6:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 513 MB | 356 MB | 925 MB | 569 MB | 2.9 s |
| 7:00 | Ten Minutes WAV | wav | 212 MB | no | no | 521 MB | 352 MB | 732 MB | 380 MB | 1.3 s |
| 7:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 516 MB | 355 MB | 889 MB | 534 MB | 3.0 s |
| 7:30 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 519 MB | 345 MB | 938 MB | 593 MB | 3.2 s |
| 7:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 746 MB | 567 MB | 1,126 MB | 559 MB | 3.5 s |
| 8:00 | Ten Minutes WAV | wav | 212 MB | no | no | 527 MB | 356 MB | 742 MB | 386 MB | 1.9 s |
| 8:30 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 517 MB | 517 MB | 928 MB | 410 MB | 1.4 s |
| 9:02 | Ten Minutes M4A | m4a | — | no | no | 519 MB | 347 MB | 1,476 MB | 1,128 MB | 2.1 s |
| 9:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 509 MB | 331 MB | 886 MB | 555 MB | 3.0 s |
| 9:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 507 MB | 334 MB | 911 MB | 576 MB | 2.7 s |
| 9:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 514 MB | 334 MB | 724 MB | 390 MB | 1.4 s |
| 10:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 500 MB | 336 MB | 895 MB | 559 MB | 3.2 s |
| 10:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 508 MB | 352 MB | 714 MB | 362 MB | 1.5 s |
| 10:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 497 MB | 338 MB | 1,469 MB | 1,131 MB | 2.4 s |
| 10:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 510 MB | 336 MB | 916 MB | 579 MB | 2.8 s |
| 11:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 515 MB | 348 MB | 731 MB | 383 MB | 1.4 s |
| 11:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 497 MB | 343 MB | 886 MB | 543 MB | 2.3 s |
| 11:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 514 MB | 348 MB | 888 MB | 539 MB | 2.7 s |
| 11:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 508 MB | 347 MB | 882 MB | 535 MB | 2.4 s |
| 12:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 514 MB | 344 MB | 902 MB | 558 MB | 2.4 s |
| 12:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 510 MB | 342 MB | 913 MB | 571 MB | 2.1 s |
| 12:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 516 MB | 346 MB | 900 MB | 554 MB | 2.5 s |
| 13:37 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 517 MB | 365 MB | 929 MB | 564 MB | 2.3 s |
| 13:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 534 MB | 369 MB | 738 MB | 369 MB | 1.0 s |
| 14:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 507 MB | 352 MB | 899 MB | 547 MB | 2.6 s |
| 14:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 519 MB | 351 MB | 897 MB | 546 MB | 2.3 s |
| 14:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 525 MB | 357 MB | 898 MB | 541 MB | 2.8 s |
| 14:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 523 MB | 346 MB | 734 MB | 388 MB | 1.0 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 10 (10) | 386 MB | 410 MB | 928 MB | 928 MB |
| flac | 10 (9) | 576 MB | 597 MB | 929 MB | — |
| m4a | 5 (5) | 1,130 MB | 1,131 MB | 1,477 MB | — |
| mp3 | 13 (13) | 543 MB | 559 MB | 1,126 MB | — |
| ogg | 10 (9) | 557 MB | 565 MB | 938 MB | — |
| wav | 6 (6) | 386 MB | 414 MB | 925 MB | 925 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,682 MB |
| 15:00 | Stop | 1,304 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 4 (2 waits, longest 6.5 s). "engine: Prepare waited 3.3 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes MP3 V0" went over the audio-memory budget (1,041 MB of 827 MB): what is held is still needed by the set."; "engine: Loading "Ten Minutes M4A" waited 2.9 s for the transition to finish."; "engine: Loading "Ten Minutes FLAC 16" waited 6.5 s for the transition to finish."

