# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit de4c961), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 53 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,942 samples over 900.5 s of session (largest gap between samples: 261 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 437 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 673 MB | | |
| peak | 1,576 MB at 7:32 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 15.1% (136.3 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 81 MB median.
Whole app (every Electron process), private bytes: median 857 MB, peak 2,261 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 82 MB | 141 MB |
| GPU | 300 MB | 707 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 13,550 samples in which nothing was being decoded or prepared: renderer 434 MB (median), of which audio on the decks 287 MB (median 2 decks; at most 422 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 143 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 803 MB |
| ledger peak (every change, since the app started) | 938 MB (within the limit) |
| loads admitted | 54 |
| loads that waited | 3 (total 24.6 s, longest 14.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 44 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:32, 1,576 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 144 MB |
| Deck (scheduled) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **278 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,298 MB |

Against the 81 MB the renderer held before the session, "everything else" is 1,217 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:01: 790 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 147 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 141 MB |
| Preparing (stretching, wav) | Ten Minutes WAV (WAV 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **499 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 292 MB |

Against the 81 MB the renderer held before the session, "everything else" is 211 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

53 preparations ran (8 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes AIFF | aiff | 212 MB | no | yes | 90 MB | 90 MB | 550 MB | 460 MB | 1.0 s |
| 0:01 | Ten Minutes WAV | wav | 212 MB | no | no | 338 MB | 225 MB | 648 MB | 423 MB | 1.1 s |
| 0:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 376 MB | 264 MB | 809 MB | 545 MB | 2.9 s |
| 0:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 387 MB | 259 MB | 773 MB | 514 MB | 2.1 s |
| 0:46 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 380 MB | 255 MB | 820 MB | 564 MB | 4.4 s |
| 1:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 379 MB | 260 MB | 802 MB | 542 MB | 2.7 s |
| 1:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 378 MB | 262 MB | 1,389 MB | 1,127 MB | 2.2 s |
| 1:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 381 MB | 276 MB | 821 MB | 545 MB | 1.5 s |
| 1:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 389 MB | 256 MB | 831 MB | 575 MB | 2.4 s |
| 2:01 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 387 MB | 253 MB | 822 MB | 569 MB | 1.7 s |
| 2:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 384 MB | 271 MB | 1,391 MB | 1,120 MB | 1.9 s |
| 2:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 384 MB | 269 MB | 805 MB | 535 MB | 2.7 s |
| 2:45 | Ten Minutes WAV | wav | 212 MB | no | no | 381 MB | 278 MB | 657 MB | 380 MB | 0.9 s |
| 3:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 383 MB | 263 MB | 810 MB | 547 MB | 2.4 s |
| 3:16 | Ten Minutes Opus | ogg | 230 MB | no | no | 386 MB | 262 MB | 783 MB | 521 MB | 2.3 s |
| 4:15 | Ten Minutes WAV | wav | 212 MB | yes | no | 397 MB | 397 MB | 722 MB | 324 MB | 1.0 s |
| 4:31 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 427 MB | 316 MB | 850 MB | 534 MB | 2.8 s |
| 4:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 420 MB | 302 MB | 1,422 MB | 1,120 MB | 2.3 s |
| 5:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 418 MB | 295 MB | 855 MB | 560 MB | 2.7 s |
| 5:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 413 MB | 313 MB | 856 MB | 544 MB | 1.5 s |
| 5:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 420 MB | 289 MB | 846 MB | 557 MB | 2.9 s |
| 5:46 | Ten Minutes M4A | m4a | 230 MB | no | no | 416 MB | 292 MB | 1,420 MB | 1,128 MB | 1.8 s |
| 6:00 | Ten Minutes WAV | wav | 212 MB | no | no | 418 MB | 298 MB | 595 MB | 297 MB | 1.0 s |
| 6:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 409 MB | 297 MB | 842 MB | 544 MB | 2.3 s |
| 6:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 418 MB | 302 MB | 1,425 MB | 1,123 MB | 1.8 s |
| 6:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 418 MB | 302 MB | 855 MB | 552 MB | 1.5 s |
| 7:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 421 MB | 300 MB | 840 MB | 540 MB | 2.2 s |
| 7:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 418 MB | 301 MB | 842 MB | 542 MB | 2.4 s |
| 7:30 | Ten Minutes WAV | wav | 212 MB | no | yes | 416 MB | 296 MB | 852 MB | 556 MB | 0.9 s |
| 7:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 636 MB | 518 MB | 1,085 MB | 568 MB | 1.6 s |
| 8:54 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 441 MB | 321 MB | 876 MB | 554 MB | 2.4 s |
| 9:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 447 MB | 331 MB | 871 MB | 540 MB | 2.3 s |
| 9:15 | Ten Minutes WAV | wav | 212 MB | no | no | 442 MB | 321 MB | 622 MB | 301 MB | 0.9 s |
| 9:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 438 MB | 326 MB | 1,454 MB | 1,128 MB | 2.1 s |
| 9:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 438 MB | 320 MB | 861 MB | 540 MB | 2.3 s |
| 10:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 436 MB | 313 MB | 886 MB | 574 MB | 2.3 s |
| 10:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 442 MB | 323 MB | 861 MB | 537 MB | 2.6 s |
| 10:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 443 MB | 324 MB | 880 MB | 557 MB | 2.5 s |
| 10:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 438 MB | 350 MB | 1,445 MB | 1,095 MB | 1.8 s |
| 11:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 442 MB | 317 MB | 880 MB | 564 MB | 2.4 s |
| 11:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 438 MB | 319 MB | 863 MB | 544 MB | 2.6 s |
| 11:30 | Ten Minutes WAV | wav | 212 MB | no | no | 445 MB | 314 MB | 649 MB | 334 MB | 1.0 s |
| 11:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 438 MB | 318 MB | 876 MB | 559 MB | 2.4 s |
| 12:00 | Ten Minutes WAV | wav | 212 MB | no | no | 444 MB | 329 MB | 622 MB | 293 MB | 0.9 s |
| 12:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 435 MB | 322 MB | 878 MB | 557 MB | 2.5 s |
| 13:00 | Ten Minutes WAV | wav | 212 MB | yes | no | 437 MB | 437 MB | 790 MB | 354 MB | 0.9 s |
| 13:29 | Ten Minutes MP3 320 | mp3 | — | no | no | 442 MB | 320 MB | 860 MB | 540 MB | 1.1 s |
| 13:31 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 849 MB | 306 MB | 888 MB | 582 MB | 2.1 s |
| 13:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 444 MB | 322 MB | 861 MB | 539 MB | 2.4 s |
| 14:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 436 MB | 313 MB | 1,446 MB | 1,133 MB | 1.9 s |
| 14:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 434 MB | 327 MB | 886 MB | 559 MB | 2.2 s |
| 14:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 439 MB | 318 MB | 855 MB | 537 MB | 2.2 s |
| 14:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 438 MB | 316 MB | 887 MB | 570 MB | 2.1 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 1 (0) | — | — | 550 MB | — |
| flac | 10 (10) | 568 MB | 582 MB | 1,085 MB | — |
| m4a | 8 (8) | 1,123 MB | 1,133 MB | 1,454 MB | — |
| mp3 | 16 (16) | 540 MB | 557 MB | 871 MB | — |
| ogg | 9 (9) | 557 MB | 564 MB | 880 MB | — |
| wav | 9 (8) | 324 MB | 423 MB | 852 MB | 790 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,576 MB |
| 15:00 | Stop | 1,311 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 3 (2 waits, longest 14.0 s). "engine: Prepare waited 1.0 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes Vorbis" waited 9.5 s for the transition to finish."; "engine: Loading "Ten Minutes MP3 320" waited 14.0 s for the transition to finish."

