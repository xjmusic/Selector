# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 4: windowed WAV/AIFF decode via range reads. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 1a88468), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,979 samples over 900.9 s of session (largest gap between samples: 262 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 425 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 635 MB | | |
| peak | 1,598 MB at 7:32 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 12.8% (115.2 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 931 MB, peak 2,331 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 82 MB | 128 MB |
| GPU | 348 MB | 650 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 14,067 samples in which nothing was being decoded or prepared: renderer 425 MB (median), of which audio on the decks 278 MB (median 2 decks; at most 416 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 144 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 874 MB |
| ledger peak (every change, since the app started) | 874 MB (within the limit) |
| loads admitted | 55 |
| loads that waited | 3 (total 22.0 s, longest 14.5 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 46 |

Lock-in: 2 of 3 upcoming records had their deck ready when they were locked in; not ready: 8:02 (preparing).

## What the renderer held at its peak

At 7:32, 1,598 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Deck (scheduled) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **267 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,332 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,250 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 12:45: 755 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 141 MB |
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 144 MB |
| Preparing (stretching, aiff) | Ten Minutes AIFF (AIFF 16/44.1) | 133 MB |
| **Audio the app holds (sum of the above)** | | **417 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 337 MB |

Against the 82 MB the renderer held before the session, "everything else" is 256 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes M4A | m4a | 230 MB | no | yes | 92 MB | 92 MB | 1,246 MB | 1,154 MB | 1.8 s |
| 0:02 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 454 MB | 236 MB | 816 MB | 580 MB | 2.4 s |
| 0:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 398 MB | 275 MB | 828 MB | 553 MB | 2.4 s |
| 0:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 396 MB | 273 MB | 845 MB | 572 MB | 1.9 s |
| 0:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 399 MB | 266 MB | 820 MB | 554 MB | 2.2 s |
| 1:00 | Ten Minutes WAV | wav | 134 MB | no | no | 396 MB | 396 MB | 564 MB | 168 MB | 0.7 s |
| 1:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 393 MB | 276 MB | 840 MB | 564 MB | 1.6 s |
| 1:30 | Ten Minutes AIFF | aiff | 133 MB | no | no | 400 MB | 398 MB | 562 MB | 163 MB | 0.6 s |
| 1:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 393 MB | 283 MB | 793 MB | 510 MB | 2.0 s |
| 2:00 | Ten Minutes WAV | wav | 134 MB | no | no | 396 MB | 396 MB | 566 MB | 170 MB | 0.6 s |
| 2:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 389 MB | 269 MB | 832 MB | 563 MB | 2.2 s |
| 2:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 397 MB | 269 MB | 833 MB | 564 MB | 1.6 s |
| 2:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 401 MB | 280 MB | 820 MB | 540 MB | 2.3 s |
| 3:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 398 MB | 285 MB | 825 MB | 541 MB | 2.5 s |
| 3:15 | Ten Minutes WAV | wav | 134 MB | no | no | 399 MB | 399 MB | 575 MB | 176 MB | 0.7 s |
| 3:45 | Ten Minutes AIFF | aiff | 133 MB | yes | no | 397 MB | 397 MB | 704 MB | 306 MB | 0.8 s |
| 4:29 | Ten Minutes MP3 320 | mp3 | — | no | no | 406 MB | 290 MB | 824 MB | 534 MB | 0.6 s |
| 4:31 | Ten Minutes Opus | ogg | 230 MB | no | no | 716 MB | 300 MB | 829 MB | 529 MB | 1.9 s |
| 4:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 414 MB | 297 MB | 865 MB | 568 MB | 1.9 s |
| 5:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 412 MB | 300 MB | 848 MB | 548 MB | 1.4 s |
| 5:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 415 MB | 293 MB | 834 MB | 541 MB | 2.2 s |
| 5:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 415 MB | 308 MB | 840 MB | 533 MB | 1.8 s |
| 5:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 409 MB | 323 MB | 863 MB | 541 MB | 1.6 s |
| 6:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 413 MB | 293 MB | 834 MB | 541 MB | 1.8 s |
| 6:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 410 MB | 292 MB | 836 MB | 545 MB | 2.5 s |
| 6:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 409 MB | 288 MB | 805 MB | 517 MB | 2.2 s |
| 6:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 411 MB | 293 MB | 834 MB | 541 MB | 2.1 s |
| 7:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 409 MB | 276 MB | 843 MB | 567 MB | 2.1 s |
| 7:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 408 MB | 306 MB | 851 MB | 545 MB | 1.5 s |
| 7:30 | Ten Minutes AIFF | aiff | 133 MB | no | yes | 415 MB | 415 MB | 1,044 MB | 629 MB | 0.7 s |
| 7:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 628 MB | 526 MB | 1,095 MB | 569 MB | 1.9 s |
| 8:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 656 MB | 299 MB | 856 MB | 557 MB | 2.3 s |
| 9:00 | Ten Minutes AIFF | aiff | 133 MB | yes | no | 420 MB | 420 MB | 731 MB | 310 MB | 0.8 s |
| 9:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 428 MB | 321 MB | 869 MB | 547 MB | 1.7 s |
| 9:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 443 MB | 315 MB | 823 MB | 509 MB | 2.0 s |
| 9:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 429 MB | 318 MB | 866 MB | 548 MB | 1.4 s |
| 10:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 426 MB | 296 MB | 846 MB | 549 MB | 2.3 s |
| 10:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 426 MB | 303 MB | 823 MB | 520 MB | 1.8 s |
| 10:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 427 MB | 309 MB | 851 MB | 542 MB | 2.3 s |
| 10:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 427 MB | 304 MB | 820 MB | 515 MB | 2.0 s |
| 11:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 432 MB | 312 MB | 848 MB | 536 MB | 2.0 s |
| 11:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 427 MB | 302 MB | 853 MB | 551 MB | 2.2 s |
| 11:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 432 MB | 311 MB | 847 MB | 536 MB | 2.1 s |
| 11:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 431 MB | 312 MB | 882 MB | 571 MB | 2.2 s |
| 12:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 437 MB | 310 MB | 873 MB | 562 MB | 1.5 s |
| 12:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 438 MB | 314 MB | 822 MB | 508 MB | 2.2 s |
| 12:45 | Ten Minutes AIFF | aiff | 133 MB | yes | no | 429 MB | 429 MB | 755 MB | 326 MB | 0.7 s |
| 13:22 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 432 MB | 297 MB | 860 MB | 564 MB | 3.0 s |
| 13:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 433 MB | 314 MB | 855 MB | 541 MB | 2.4 s |
| 13:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 439 MB | 333 MB | 873 MB | 540 MB | 1.5 s |
| 14:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 442 MB | 313 MB | 859 MB | 546 MB | 2.3 s |
| 14:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 436 MB | 328 MB | 886 MB | 558 MB | 2.0 s |
| 14:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 440 MB | 327 MB | 875 MB | 549 MB | 1.5 s |
| 14:45 | Ten Minutes AIFF | aiff | 133 MB | no | no | 439 MB | 435 MB | 596 MB | 161 MB | 0.7 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 6 (5) | 306 MB | 326 MB | 1,044 MB | 755 MB |
| flac | 15 (15) | 558 MB | 572 MB | 1,095 MB | — |
| m4a | 1 (0) | — | — | 1,246 MB | — |
| mp3 | 17 (17) | 541 MB | 564 MB | 860 MB | — |
| ogg | 12 (12) | 520 MB | 580 MB | 856 MB | — |
| wav | 3 (3) | 170 MB | 176 MB | 575 MB | — |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,598 MB |
| 15:00 | Stop | 850 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 3 (2 waits, longest 14.5 s). "engine: Loading "Ten Minutes MP3 320" waited 14.5 s for the transition to finish."; "engine: Prepare waited 0.7 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes MP3 320" waited 6.8 s for the transition to finish."

