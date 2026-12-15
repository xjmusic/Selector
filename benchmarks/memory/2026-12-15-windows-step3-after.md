# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 3: decks hold only the playable window. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 17ef8ce), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 61 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,958 samples over 900.6 s of session (largest gap between samples: 142 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 440 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 660 MB | | |
| peak | 1,798 MB at 7:31 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 25.1% (225.7 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 957 MB, peak 2,418 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 144 MB |
| GPU | 323 MB | 761 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 15 MB |

## Steady state

Over the 15,565 samples in which nothing was being decoded or prepared: renderer 439 MB (median), of which audio on the decks 281 MB (median 2 decks; at most 434 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 147 MB.

## What the renderer held at its peak

At 7:31, 1,798 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| Preparing (decoding, mp3) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 20 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **152 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,647 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,564 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 12:46: 1,066 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 147 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 141 MB |
| Preparing (decoding, wav) | Ten Minutes WAV (WAV 16/44.1) | 106 MB |
| **Audio the app holds (sum of the above)** | | **393 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 673 MB |

Against the 82 MB the renderer held before the session, "everything else" is 590 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

61 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes M4A | m4a | 230 MB | no | yes | 91 MB | 91 MB | 1,247 MB | 1,156 MB | 1.8 s |
| 0:01 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 525 MB | 242 MB | 824 MB | 582 MB | 2.4 s |
| 0:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 397 MB | 284 MB | 825 MB | 541 MB | 2.4 s |
| 0:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 405 MB | 299 MB | 857 MB | 558 MB | 2.0 s |
| 0:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 400 MB | 276 MB | 816 MB | 540 MB | 2.3 s |
| 1:00 | Ten Minutes WAV | wav | 212 MB | no | no | 399 MB | 297 MB | 575 MB | 277 MB | 1.0 s |
| 1:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 398 MB | 276 MB | 769 MB | 493 MB | 1.4 s |
| 1:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 401 MB | 278 MB | 574 MB | 296 MB | 0.9 s |
| 1:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 396 MB | 287 MB | 734 MB | 448 MB | 1.8 s |
| 2:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 398 MB | 272 MB | 826 MB | 554 MB | 2.2 s |
| 2:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 399 MB | 273 MB | 834 MB | 561 MB | 2.3 s |
| 2:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 400 MB | 277 MB | 838 MB | 561 MB | 1.6 s |
| 2:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 402 MB | 285 MB | 823 MB | 538 MB | 2.3 s |
| 3:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 401 MB | 277 MB | 836 MB | 560 MB | 2.2 s |
| 3:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 402 MB | 296 MB | 603 MB | 307 MB | 0.9 s |
| 3:43 | Ten Minutes WAV | wav | 212 MB | yes | no | 393 MB | 393 MB | 721 MB | 328 MB | 0.9 s |
| 3:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | no | 537 MB | 415 MB | 963 MB | 549 MB | 2.1 s |
| 4:00 | Ten Minutes Opus | ogg | 230 MB | yes | no | 540 MB | 422 MB | 931 MB | 509 MB | 1.9 s |
| 4:15 | Ten Minutes Vorbis | ogg | 230 MB | yes | no | 539 MB | 419 MB | 975 MB | 557 MB | 2.4 s |
| 4:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 409 MB | 283 MB | 835 MB | 552 MB | 2.3 s |
| 4:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 409 MB | 297 MB | 849 MB | 552 MB | 1.6 s |
| 5:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 411 MB | 296 MB | 864 MB | 568 MB | 2.2 s |
| 5:16 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 412 MB | 300 MB | 848 MB | 548 MB | 1.5 s |
| 5:30 | Ten Minutes WAV | wav | 212 MB | no | no | 413 MB | 295 MB | 585 MB | 290 MB | 0.8 s |
| 5:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 400 MB | 296 MB | 836 MB | 540 MB | 2.3 s |
| 6:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 405 MB | 288 MB | 843 MB | 555 MB | 2.2 s |
| 6:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 409 MB | 296 MB | 832 MB | 536 MB | 2.2 s |
| 6:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 406 MB | 296 MB | 849 MB | 553 MB | 1.4 s |
| 6:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 414 MB | 289 MB | 860 MB | 571 MB | 2.1 s |
| 7:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 413 MB | 288 MB | 805 MB | 517 MB | 2.0 s |
| 7:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 408 MB | 285 MB | 838 MB | 552 MB | 2.4 s |
| 7:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | yes | 409 MB | 314 MB | 1,798 MB | 1,484 MB | 2.6 s |
| 7:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 638 MB | 528 MB | 1,092 MB | 564 MB | 2.0 s |
| 8:09 | Ten Minutes MP3 320 | mp3 | 230 MB | yes | no | 666 MB | 474 MB | 999 MB | 525 MB | 2.3 s |
| 8:15 | Ten Minutes FLAC 24 | flac | 230 MB | yes | no | 582 MB | 468 MB | 1,008 MB | 540 MB | 1.5 s |
| 8:30 | Ten Minutes Vorbis | ogg | 230 MB | yes | no | 583 MB | 454 MB | 1,017 MB | 563 MB | 2.7 s |
| 8:45 | Ten Minutes Opus | ogg | 230 MB | yes | no | 576 MB | 461 MB | 979 MB | 518 MB | 2.0 s |
| 9:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 456 MB | 327 MB | 865 MB | 538 MB | 2.4 s |
| 9:15 | Ten Minutes WAV | wav | 212 MB | no | no | 456 MB | 332 MB | 720 MB | 388 MB | 0.9 s |
| 9:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 427 MB | 314 MB | 834 MB | 520 MB | 1.9 s |
| 9:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 441 MB | 315 MB | 868 MB | 554 MB | 1.4 s |
| 10:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 441 MB | 319 MB | 858 MB | 539 MB | 2.4 s |
| 10:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 444 MB | 317 MB | 824 MB | 507 MB | 1.9 s |
| 10:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 442 MB | 323 MB | 880 MB | 557 MB | 1.4 s |
| 10:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 442 MB | 315 MB | 872 MB | 556 MB | 2.4 s |
| 11:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 437 MB | 313 MB | 832 MB | 520 MB | 2.3 s |
| 11:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 445 MB | 316 MB | 874 MB | 558 MB | 2.4 s |
| 11:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 439 MB | 325 MB | 865 MB | 541 MB | 2.4 s |
| 11:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 437 MB | 315 MB | 827 MB | 512 MB | 2.1 s |
| 12:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 445 MB | 328 MB | 865 MB | 537 MB | 2.4 s |
| 12:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 439 MB | 314 MB | 876 MB | 561 MB | 2.4 s |
| 12:44 | Ten Minutes MP3 V0 | mp3 | 230 MB | yes | yes | 438 MB | 438 MB | 1,066 MB | 628 MB | 1.8 s |
| 12:45 | Ten Minutes WAV | wav | 212 MB | yes | no | 682 MB | 682 MB | 1,066 MB | 383 MB | 0.9 s |
| 13:00 | Ten Minutes MP3 320 | mp3 | 230 MB | yes | no | 581 MB | 472 MB | 1,018 MB | 547 MB | 2.3 s |
| 13:15 | Ten Minutes FLAC 24 | flac | 230 MB | yes | no | 586 MB | 469 MB | 1,030 MB | 561 MB | 1.4 s |
| 13:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 451 MB | 318 MB | 836 MB | 518 MB | 2.0 s |
| 13:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 441 MB | 329 MB | 882 MB | 554 MB | 1.4 s |
| 14:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 445 MB | 313 MB | 858 MB | 545 MB | 2.4 s |
| 14:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 443 MB | 321 MB | 826 MB | 505 MB | 2.9 s |
| 14:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 439 MB | 337 MB | 880 MB | 542 MB | 2.0 s |
| 14:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 445 MB | 318 MB | 853 MB | 535 MB | 2.8 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 2 (2) | 296 MB | 307 MB | 603 MB | — |
| flac | 15 (15) | 554 MB | 571 MB | 1,092 MB | 1,030 MB |
| m4a | 1 (0) | — | — | 1,247 MB | — |
| mp3 | 19 (17) | 540 MB | 554 MB | 1,798 MB | 1,066 MB |
| ogg | 19 (19) | 520 MB | 582 MB | 1,017 MB | 1,017 MB |
| wav | 5 (5) | 328 MB | 388 MB | 1,066 MB | 1,066 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,798 MB |
| 15:00 | Stop | 728 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).

