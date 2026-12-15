# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 3: main before the change (the step-1 engine), re-measured the same day as the run after it. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 49eb8fc), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 61 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,949 samples over 900.1 s of session (largest gap between samples: 244 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 532 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 850 MB | | |
| peak | 2,058 MB at 7:31 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 86.5% (778.3 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 85 MB median.
Whole app (every Electron process), private bytes: median 1,059 MB, peak 2,506 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 94 MB | 136 MB |
| GPU | 376 MB | 696 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 15,561 samples in which nothing was being decoded or prepared: renderer 522 MB (median), of which audio on the decks 378 MB (median 2 decks; at most 582 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 145 MB.

## What the renderer held at its peak

At 7:31, 2,058 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 181 MB |
| Preparing (decoding, flac) | Ten Minutes FLAC 24 (FLAC 24/48) | 56 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **237 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,821 MB |

Against the 85 MB the renderer held before the session, "everything else" is 1,736 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:01: 1,687 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 192 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 193 MB |
| Preparing (decoding, m4a) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 21 MB |
| **Audio the app holds (sum of the above)** | | **406 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,281 MB |

Against the 85 MB the renderer held before the session, "everything else" is 1,197 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

61 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 93 MB | 93 MB | 856 MB | 764 MB | 2.5 s |
| 0:02 | Ten Minutes M4A | m4a | 230 MB | no | no | 511 MB | 300 MB | 1,444 MB | 1,143 MB | 1.5 s |
| 0:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 499 MB | 330 MB | 870 MB | 540 MB | 2.8 s |
| 0:30 | Ten Minutes WAV | wav | 212 MB | no | no | 507 MB | 336 MB | 718 MB | 382 MB | 1.0 s |
| 0:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 486 MB | 330 MB | 873 MB | 542 MB | 2.4 s |
| 1:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 496 MB | 322 MB | 899 MB | 577 MB | 2.0 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 502 MB | 326 MB | 709 MB | 383 MB | 1.0 s |
| 1:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 488 MB | 332 MB | 892 MB | 560 MB | 1.6 s |
| 1:45 | Ten Minutes Opus | ogg | — | no | no | 504 MB | 322 MB | 840 MB | 518 MB | 1.9 s |
| 2:00 | Ten Minutes WAV | wav | 212 MB | no | no | 501 MB | 324 MB | 712 MB | 388 MB | 1.0 s |
| 2:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 492 MB | 329 MB | 730 MB | 401 MB | 1.2 s |
| 2:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 491 MB | 338 MB | 906 MB | 567 MB | 2.3 s |
| 2:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 503 MB | 335 MB | 875 MB | 539 MB | 3.1 s |
| 3:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 496 MB | 328 MB | 847 MB | 519 MB | 1.8 s |
| 3:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 502 MB | 349 MB | 884 MB | 535 MB | 1.8 s |
| 3:30 | Ten Minutes WAV | wav | 212 MB | no | no | 515 MB | 349 MB | 718 MB | 370 MB | 1.1 s |
| 3:51 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | no | 494 MB | 494 MB | 1,056 MB | 562 MB | 2.6 s |
| 4:01 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 695 MB | 538 MB | 904 MB | 366 MB | 1.1 s |
| 4:15 | Ten Minutes M4A | m4a | 230 MB | yes | no | 678 MB | 547 MB | 1,651 MB | 1,105 MB | 2.0 s |
| 4:30 | Ten Minutes MP3 320 | mp3 | 230 MB | yes | no | 691 MB | 380 MB | 890 MB | 510 MB | 2.3 s |
| 4:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 509 MB | 335 MB | 849 MB | 514 MB | 2.0 s |
| 5:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 509 MB | 351 MB | 910 MB | 558 MB | 1.9 s |
| 5:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 509 MB | 340 MB | 896 MB | 556 MB | 1.6 s |
| 5:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 514 MB | 352 MB | 908 MB | 556 MB | 2.4 s |
| 5:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 512 MB | 330 MB | 881 MB | 551 MB | 2.4 s |
| 6:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 505 MB | 332 MB | 854 MB | 522 MB | 1.9 s |
| 6:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 509 MB | 336 MB | 881 MB | 545 MB | 2.3 s |
| 6:31 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 512 MB | 343 MB | 912 MB | 569 MB | 2.3 s |
| 6:45 | Ten Minutes Opus | ogg | — | no | no | 511 MB | 337 MB | 851 MB | 514 MB | 2.1 s |
| 7:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 508 MB | 331 MB | 911 MB | 580 MB | 2.1 s |
| 7:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 514 MB | 329 MB | 877 MB | 548 MB | 2.3 s |
| 7:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | yes | 512 MB | 351 MB | 2,058 MB | 1,707 MB | 1.7 s |
| 7:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 744 MB | 559 MB | 1,141 MB | 583 MB | 2.2 s |
| 8:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 755 MB | 338 MB | 894 MB | 556 MB | 2.5 s |
| 8:25 | Ten Minutes FLAC 16 | flac | 230 MB | yes | no | 518 MB | 518 MB | 1,117 MB | 600 MB | 2.4 s |
| 8:30 | Ten Minutes M4A | m4a | — | yes | no | 727 MB | 551 MB | 1,665 MB | 1,113 MB | 1.8 s |
| 8:45 | Ten Minutes FLAC 24 | flac | 230 MB | yes | no | 720 MB | 562 MB | 1,110 MB | 548 MB | 1.5 s |
| 9:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | no | 722 MB | 547 MB | 1,091 MB | 543 MB | 2.9 s |
| 9:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 547 MB | 372 MB | 881 MB | 508 MB | 1.9 s |
| 9:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 537 MB | 356 MB | 744 MB | 388 MB | 1.1 s |
| 9:45 | Ten Minutes Opus | ogg | — | no | no | 521 MB | 361 MB | 802 MB | 441 MB | 1.7 s |
| 10:00 | Ten Minutes M4A | m4a | — | no | no | 534 MB | 363 MB | 1,495 MB | 1,131 MB | 1.6 s |
| 10:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 530 MB | 362 MB | 900 MB | 538 MB | 2.6 s |
| 10:30 | Ten Minutes M4A | m4a | — | no | no | 531 MB | 365 MB | 1,489 MB | 1,125 MB | 1.5 s |
| 10:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 533 MB | 358 MB | 871 MB | 513 MB | 1.9 s |
| 11:00 | Ten Minutes M4A | m4a | — | no | no | 536 MB | 356 MB | 1,492 MB | 1,135 MB | 1.9 s |
| 11:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 537 MB | 362 MB | 936 MB | 574 MB | 2.1 s |
| 11:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 539 MB | 362 MB | 903 MB | 541 MB | 2.3 s |
| 11:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 537 MB | 365 MB | 940 MB | 574 MB | 2.3 s |
| 12:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 539 MB | 362 MB | 880 MB | 517 MB | 2.0 s |
| 12:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 537 MB | 352 MB | 742 MB | 390 MB | 1.1 s |
| 12:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 520 MB | 365 MB | 904 MB | 539 MB | 2.4 s |
| 12:52 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 536 MB | 536 MB | 945 MB | 409 MB | 1.0 s |
| 13:00 | Ten Minutes M4A | m4a | 230 MB | yes | no | 723 MB | 568 MB | 1,687 MB | 1,119 MB | 2.5 s |
| 13:15 | Ten Minutes FLAC 16 | flac | 230 MB | yes | no | 739 MB | 585 MB | 1,139 MB | 553 MB | 2.5 s |
| 13:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 554 MB | 374 MB | 936 MB | 562 MB | 1.6 s |
| 13:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 544 MB | 365 MB | 884 MB | 519 MB | 2.2 s |
| 14:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 542 MB | 375 MB | 1,501 MB | 1,126 MB | 1.7 s |
| 14:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 541 MB | 383 MB | 929 MB | 546 MB | 1.7 s |
| 14:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 547 MB | 365 MB | 942 MB | 577 MB | 2.3 s |
| 14:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 545 MB | 390 MB | 878 MB | 488 MB | 1.6 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 6 (6) | 388 MB | 409 MB | 945 MB | 945 MB |
| flac | 20 (19) | 562 MB | 600 MB | 2,058 MB | 1,139 MB |
| m4a | 8 (8) | 1,125 MB | 1,143 MB | 1,687 MB | 1,687 MB |
| mp3 | 13 (13) | 542 MB | 562 MB | 1,091 MB | 1,091 MB |
| ogg | 11 (10) | 514 MB | 522 MB | 884 MB | — |
| wav | 3 (3) | 382 MB | 388 MB | 718 MB | — |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 2,058 MB |
| 15:00 | Stop | 895 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).

