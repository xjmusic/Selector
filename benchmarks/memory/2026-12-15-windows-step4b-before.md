# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit de4c961), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,968 samples over 900.8 s of session (largest gap between samples: 177 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 434 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 660 MB | | |
| peak | 1,560 MB at 7:32 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 13.0% (117.5 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 939 MB, peak 2,238 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 146 MB |
| GPU | 389 MB | 718 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 15 MB |

## Steady state

Over the 13,550 samples in which nothing was being decoded or prepared: renderer 427 MB (median), of which audio on the decks 287 MB (median 2 decks; at most 425 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 141 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 799 MB |
| ledger peak (every change, since the app started) | 933 MB (within the limit) |
| loads admitted | 55 |
| loads that waited | 4 (total 29.9 s, longest 13.8 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 46 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:32, 1,560 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 141 MB |
| Deck (scheduled) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **275 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,285 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,203 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 12:43: 858 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 147 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 144 MB |
| Preparing (stretching, wav) | Ten Minutes WAV (WAV 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **502 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 356 MB |

Against the 82 MB the renderer held before the session, "everything else" is 275 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes AIFF | aiff | 212 MB | no | yes | 92 MB | 92 MB | 550 MB | 458 MB | 1.1 s | renderer | — |
| 0:01 | Ten Minutes WAV | wav | 212 MB | no | no | 344 MB | 225 MB | 550 MB | 325 MB | 1.0 s | renderer | — |
| 0:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 377 MB | 268 MB | 808 MB | 540 MB | 2.2 s | renderer | — |
| 0:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 381 MB | 246 MB | 778 MB | 531 MB | 2.2 s | renderer | — |
| 0:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 381 MB | 260 MB | 811 MB | 550 MB | 2.6 s | renderer | — |
| 1:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 376 MB | 256 MB | 806 MB | 550 MB | 2.4 s | renderer | — |
| 1:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 377 MB | 264 MB | 1,389 MB | 1,125 MB | 2.0 s | renderer | — |
| 1:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 382 MB | 268 MB | 815 MB | 547 MB | 1.4 s | renderer | — |
| 1:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 386 MB | 256 MB | 835 MB | 579 MB | 3.1 s | renderer | — |
| 2:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 382 MB | 257 MB | 779 MB | 522 MB | 2.4 s | renderer | — |
| 2:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 381 MB | 273 MB | 820 MB | 547 MB | 1.7 s | renderer | — |
| 2:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 385 MB | 263 MB | 802 MB | 540 MB | 2.6 s | renderer | — |
| 2:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 383 MB | 260 MB | 1,389 MB | 1,129 MB | 2.6 s | renderer | — |
| 3:00 | Ten Minutes WAV | wav | 212 MB | no | no | 382 MB | 263 MB | 589 MB | 325 MB | 0.9 s | renderer | — |
| 3:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 388 MB | 269 MB | 833 MB | 564 MB | 3.3 s | renderer | — |
| 4:00 | Ten Minutes WAV | wav | 212 MB | yes | no | 395 MB | 395 MB | 720 MB | 325 MB | 1.2 s | renderer | — |
| 4:29 | Ten Minutes MP3 320 | mp3 | — | no | no | 407 MB | 300 MB | 854 MB | 554 MB | 1.8 s | renderer | — |
| 4:31 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 718 MB | 299 MB | 876 MB | 577 MB | 2.1 s | renderer | — |
| 4:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 417 MB | 306 MB | 853 MB | 547 MB | 1.5 s | renderer | — |
| 5:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 418 MB | 287 MB | 804 MB | 517 MB | 2.1 s | renderer | — |
| 5:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 413 MB | 280 MB | 865 MB | 585 MB | 2.6 s | renderer | — |
| 5:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 416 MB | 307 MB | 1,420 MB | 1,113 MB | 2.0 s | renderer | — |
| 5:46 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 415 MB | 304 MB | 855 MB | 551 MB | 1.7 s | renderer | — |
| 6:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 416 MB | 291 MB | 805 MB | 514 MB | 2.4 s | renderer | — |
| 6:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 412 MB | 293 MB | 1,421 MB | 1,128 MB | 2.0 s | renderer | — |
| 6:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 417 MB | 295 MB | 817 MB | 522 MB | 3.2 s | renderer | — |
| 6:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 413 MB | 295 MB | 834 MB | 539 MB | 2.7 s | renderer | — |
| 7:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 409 MB | 301 MB | 867 MB | 565 MB | 2.4 s | renderer | — |
| 7:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 418 MB | 302 MB | 849 MB | 547 MB | 1.5 s | renderer | — |
| 7:30 | Ten Minutes WAV | wav | 212 MB | no | yes | 418 MB | 287 MB | 820 MB | 533 MB | 1.1 s | renderer | — |
| 7:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 633 MB | 523 MB | 1,097 MB | 574 MB | 2.4 s | renderer | — |
| 8:47 | Ten Minutes Opus | ogg | 230 MB | no | no | 440 MB | 315 MB | 835 MB | 520 MB | 2.2 s | renderer | — |
| 9:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 438 MB | 313 MB | 856 MB | 543 MB | 2.4 s | renderer | — |
| 9:15 | Ten Minutes WAV | wav | 212 MB | no | no | 430 MB | 309 MB | 608 MB | 299 MB | 0.9 s | renderer | — |
| 9:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 432 MB | 326 MB | 878 MB | 552 MB | 1.5 s | renderer | — |
| 9:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 437 MB | 311 MB | 830 MB | 519 MB | 2.3 s | renderer | — |
| 10:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 437 MB | 311 MB | 865 MB | 554 MB | 1.7 s | renderer | — |
| 10:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 439 MB | 314 MB | 824 MB | 510 MB | 2.2 s | renderer | — |
| 10:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 438 MB | 321 MB | 877 MB | 556 MB | 1.7 s | renderer | — |
| 10:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 437 MB | 314 MB | 1,435 MB | 1,121 MB | 1.9 s | renderer | — |
| 11:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 438 MB | 313 MB | 860 MB | 547 MB | 2.7 s | renderer | — |
| 11:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 431 MB | 309 MB | 1,441 MB | 1,132 MB | 2.2 s | renderer | — |
| 11:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 437 MB | 307 MB | 834 MB | 527 MB | 2.0 s | renderer | — |
| 11:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 438 MB | 315 MB | 876 MB | 561 MB | 1.5 s | renderer | — |
| 12:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 440 MB | 319 MB | 1,447 MB | 1,128 MB | 1.9 s | renderer | — |
| 12:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 435 MB | 314 MB | 859 MB | 546 MB | 2.3 s | renderer | — |
| 12:43 | Ten Minutes WAV | wav | 212 MB | yes | no | 437 MB | 437 MB | 858 MB | 422 MB | 1.0 s | renderer | — |
| 13:29 | Ten Minutes FLAC 24 | flac | 230 MB | no | yes | 436 MB | 307 MB | 872 MB | 565 MB | 1.3 s | renderer | — |
| 13:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 529 MB | 340 MB | 837 MB | 498 MB | 2.2 s | renderer | — |
| 13:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 440 MB | 312 MB | 1,448 MB | 1,136 MB | 1.9 s | renderer | — |
| 14:00 | Ten Minutes WAV | wav | 212 MB | no | no | 439 MB | 311 MB | 616 MB | 305 MB | 0.9 s | renderer | — |
| 14:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 425 MB | 323 MB | 1,443 MB | 1,119 MB | 2.1 s | renderer | — |
| 14:30 | Ten Minutes WAV | wav | 212 MB | no | no | 437 MB | 307 MB | 613 MB | 307 MB | 1.0 s | renderer | — |
| 14:45 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 426 MB | 315 MB | 867 MB | 552 MB | 1.5 s | renderer | — |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (0) | — | — | 550 MB | — | — | — |
| flac | 16 (15) | 554 MB | 585 MB | 1,097 MB | — | — | — |
| m4a | 9 (9) | 1,128 MB | 1,136 MB | 1,448 MB | — | — | — |
| mp3 | 8 (8) | 543 MB | 554 MB | 860 MB | — | — | — |
| ogg | 12 (12) | 520 MB | 564 MB | 837 MB | — | — | — |
| wav | 8 (7) | 325 MB | 422 MB | 858 MB | 858 MB | — | — |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,560 MB |
| 15:00 | Stop | 720 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 4 (3 waits, longest 13.8 s). "engine: Loading "Ten Minutes MP3 320" waited 13.3 s for the transition to finish."; "engine: Prepare waited 1.1 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes Opus" waited 1.6 s for the transition to finish."; "engine: Loading "Ten Minutes FLAC 24" waited 13.8 s for the transition to finish."

