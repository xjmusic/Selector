# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 1. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 49eb8fc), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 61 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,941 samples over 900.3 s of session (largest gap between samples: 266 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 524 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 857 MB | | |
| peak | 1,666 MB at 13:16 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 89.9% (809.4 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 84 MB median.
Whole app (every Electron process), private bytes: median 1,066 MB, peak 2,281 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 140 MB |
| GPU | 338 MB | 819 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 15 MB |

## Steady state

Over the 15,524 samples in which nothing was being decoded or prepared: renderer 522 MB (median), of which audio on the decks 375 MB (median 2 decks; at most 574 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 146 MB.

## What the renderer held at its peak

At 13:16, 1,666 MB (during a blend; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 178 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 181 MB |
| Preparing (decoding, m4a) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 21 MB |
| **Audio the app holds (sum of the above)** | | **379 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,287 MB |

Against the 84 MB the renderer held before the session, "everything else" is 1,203 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

61 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | yes | 91 MB | 91 MB | 687 MB | 596 MB | 2.4 s |
| 0:02 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 510 MB | 305 MB | 860 MB | 555 MB | 2.5 s |
| 0:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 495 MB | 363 MB | 892 MB | 529 MB | 1.7 s |
| 0:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 514 MB | 335 MB | 1,468 MB | 1,133 MB | 1.7 s |
| 0:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 500 MB | 327 MB | 886 MB | 559 MB | 2.7 s |
| 1:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 494 MB | 323 MB | 843 MB | 520 MB | 2.1 s |
| 1:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 502 MB | 327 MB | 860 MB | 532 MB | 2.3 s |
| 1:30 | Ten Minutes WAV | wav | 212 MB | no | no | 499 MB | 333 MB | 713 MB | 380 MB | 1.0 s |
| 1:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 496 MB | 361 MB | 710 MB | 349 MB | 1.0 s |
| 2:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 491 MB | 332 MB | 852 MB | 520 MB | 2.0 s |
| 2:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 502 MB | 333 MB | 889 MB | 556 MB | 2.7 s |
| 2:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 501 MB | 340 MB | 1,452 MB | 1,112 MB | 1.7 s |
| 2:46 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 504 MB | 329 MB | 877 MB | 548 MB | 2.4 s |
| 3:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 503 MB | 332 MB | 718 MB | 386 MB | 1.1 s |
| 3:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 486 MB | 331 MB | 868 MB | 537 MB | 2.7 s |
| 3:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 504 MB | 332 MB | 891 MB | 559 MB | 1.7 s |
| 3:51 | Ten Minutes MP3 320 | mp3 | 230 MB | yes | no | 510 MB | 510 MB | 1,083 MB | 573 MB | 2.3 s |
| 4:00 | Ten Minutes Opus | ogg | 230 MB | yes | no | 715 MB | 540 MB | 1,063 MB | 523 MB | 1.9 s |
| 4:15 | Ten Minutes M4A | m4a | — | yes | no | 711 MB | 543 MB | 1,666 MB | 1,123 MB | 1.7 s |
| 4:30 | Ten Minutes Vorbis | ogg | 230 MB | yes | no | 711 MB | 534 MB | 1,096 MB | 562 MB | 2.6 s |
| 4:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 533 MB | 379 MB | 741 MB | 362 MB | 1.0 s |
| 5:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 510 MB | 349 MB | 899 MB | 550 MB | 2.5 s |
| 5:15 | Ten Minutes WAV | wav | 212 MB | no | no | 524 MB | 359 MB | 739 MB | 380 MB | 1.0 s |
| 5:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 520 MB | 360 MB | 1,489 MB | 1,129 MB | 1.6 s |
| 5:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 526 MB | 356 MB | 903 MB | 547 MB | 3.1 s |
| 6:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 527 MB | 353 MB | 904 MB | 551 MB | 2.4 s |
| 6:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 525 MB | 359 MB | 903 MB | 544 MB | 2.4 s |
| 6:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 523 MB | 374 MB | 1,481 MB | 1,108 MB | 1.6 s |
| 6:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 529 MB | 351 MB | 737 MB | 386 MB | 1.0 s |
| 7:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 515 MB | 362 MB | 905 MB | 543 MB | 2.7 s |
| 7:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 524 MB | 369 MB | 1,483 MB | 1,114 MB | 1.6 s |
| 7:30 | Ten Minutes WAV | wav | 212 MB | no | yes | 532 MB | 379 MB | 1,299 MB | 920 MB | 1.1 s |
| 7:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 743 MB | 583 MB | 1,099 MB | 516 MB | 2.1 s |
| 8:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 769 MB | 362 MB | 739 MB | 377 MB | 1.1 s |
| 8:25 | Ten Minutes WAV | wav | 212 MB | yes | no | 519 MB | 519 MB | 934 MB | 415 MB | 1.2 s |
| 8:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | no | 710 MB | 552 MB | 1,092 MB | 540 MB | 2.5 s |
| 8:45 | Ten Minutes Opus | ogg | — | yes | no | 724 MB | 554 MB | 1,072 MB | 518 MB | 2.0 s |
| 9:00 | Ten Minutes Vorbis | ogg | 230 MB | yes | no | 728 MB | 555 MB | 1,110 MB | 555 MB | 2.3 s |
| 9:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 518 MB | 352 MB | 893 MB | 541 MB | 2.3 s |
| 9:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 514 MB | 347 MB | 1,472 MB | 1,125 MB | 1.9 s |
| 9:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 521 MB | 346 MB | 883 MB | 537 MB | 3.4 s |
| 10:00 | Ten Minutes M4A | m4a | — | no | no | 517 MB | 345 MB | 1,473 MB | 1,127 MB | 2.0 s |
| 10:15 | Ten Minutes Opus | ogg | — | no | no | 519 MB | 350 MB | 866 MB | 516 MB | 2.0 s |
| 10:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 524 MB | 355 MB | 890 MB | 535 MB | 2.8 s |
| 10:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 520 MB | 343 MB | 903 MB | 560 MB | 2.4 s |
| 11:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 522 MB | 347 MB | 868 MB | 520 MB | 2.1 s |
| 11:15 | Ten Minutes WAV | wav | 212 MB | no | no | 525 MB | 354 MB | 722 MB | 369 MB | 1.2 s |
| 11:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 505 MB | 341 MB | 899 MB | 558 MB | 2.3 s |
| 11:45 | Ten Minutes WAV | wav | 212 MB | no | no | 513 MB | 345 MB | 730 MB | 385 MB | 1.0 s |
| 12:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 506 MB | 349 MB | 892 MB | 543 MB | 2.5 s |
| 12:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 520 MB | 349 MB | 888 MB | 539 MB | 2.2 s |
| 12:30 | Ten Minutes WAV | wav | 212 MB | no | no | 524 MB | 354 MB | 728 MB | 374 MB | 1.0 s |
| 12:52 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | no | 508 MB | 508 MB | 1,075 MB | 568 MB | 2.2 s |
| 13:00 | Ten Minutes Vorbis | ogg | 230 MB | yes | no | 711 MB | 532 MB | 1,093 MB | 561 MB | 2.2 s |
| 13:15 | Ten Minutes M4A | m4a | 230 MB | yes | no | 707 MB | 533 MB | 1,666 MB | 1,134 MB | 1.6 s |
| 13:30 | Ten Minutes MP3 320 | mp3 | 230 MB | yes | no | 718 MB | 546 MB | 1,083 MB | 538 MB | 2.0 s |
| 13:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 525 MB | 353 MB | 871 MB | 518 MB | 1.7 s |
| 14:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 522 MB | 358 MB | 897 MB | 539 MB | 2.1 s |
| 14:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 527 MB | 371 MB | 1,484 MB | 1,113 MB | 1.5 s |
| 14:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 530 MB | 359 MB | 874 MB | 515 MB | 1.9 s |
| 14:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 530 MB | 339 MB | 903 MB | 564 MB | 2.3 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 5 (5) | 377 MB | 386 MB | 741 MB | — |
| flac | 3 (2) | 529 MB | 559 MB | 892 MB | — |
| m4a | 10 (10) | 1,123 MB | 1,134 MB | 1,666 MB | 1,666 MB |
| mp3 | 18 (18) | 541 MB | 573 MB | 1,092 MB | 1,092 MB |
| ogg | 18 (18) | 523 MB | 564 MB | 1,110 MB | 1,110 MB |
| wav | 7 (6) | 380 MB | 415 MB | 1,299 MB | 934 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,299 MB |
| 15:00 | Stop | 1,314 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).

