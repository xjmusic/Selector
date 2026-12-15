# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 4: the "before" run (main with steps 1–3). "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit de4c961, main before this step; the script read HEAD when the run ended, after the step-4 commit, and printed 1a88468), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 54 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,969 samples over 900.9 s of session (largest gap between samples: 406 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 428 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 650 MB | | |
| peak | 1,649 MB at 7:46 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 11.7% (105.2 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 85 MB median.
Whole app (every Electron process), private bytes: median 879 MB, peak 2,104 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 80 MB | 136 MB |
| GPU | 309 MB | 689 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 13,454 samples in which nothing was being decoded or prepared: renderer 424 MB (median), of which audio on the decks 278 MB (median 2 decks; at most 395 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 145 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 791 MB |
| ledger peak (every change, since the app started) | 937 MB (within the limit) |
| loads admitted | 55 |
| loads that waited | 4 (total 34.0 s, longest 14.8 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 44 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:46, 1,649 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 135 MB |
| Preparing (decoding, m4a) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 21 MB |
| Prepare audition |  | 230 MB |
| **Audio the app holds (sum of the above)** | | **386 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,263 MB |

Against the 85 MB the renderer held before the session, "everything else" is 1,178 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:00: 858 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 147 MB |
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 144 MB |
| Preparing (stretching, aiff) | Ten Minutes AIFF (AIFF 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **502 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 356 MB |

Against the 85 MB the renderer held before the session, "everything else" is 270 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

54 preparations ran (7 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | yes | 93 MB | 93 MB | 694 MB | 601 MB | 2.0 s |
| 0:02 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 367 MB | 253 MB | 813 MB | 561 MB | 2.2 s |
| 0:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 402 MB | 287 MB | 712 MB | 425 MB | 1.4 s |
| 0:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 417 MB | 294 MB | 1,421 MB | 1,128 MB | 2.1 s |
| 0:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 398 MB | 273 MB | 834 MB | 561 MB | 2.5 s |
| 1:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 398 MB | 279 MB | 792 MB | 513 MB | 1.8 s |
| 1:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 400 MB | 272 MB | 822 MB | 550 MB | 2.2 s |
| 1:30 | Ten Minutes WAV | wav | 212 MB | no | no | 401 MB | 278 MB | 675 MB | 398 MB | 1.0 s |
| 1:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 396 MB | 280 MB | 583 MB | 303 MB | 0.9 s |
| 2:00 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 400 MB | 289 MB | 823 MB | 534 MB | 2.2 s |
| 2:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 401 MB | 278 MB | 836 MB | 559 MB | 2.3 s |
| 2:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 400 MB | 284 MB | 823 MB | 540 MB | 2.0 s |
| 2:45 | Ten Minutes WAV | wav | 212 MB | no | no | 402 MB | 276 MB | 577 MB | 301 MB | 0.8 s |
| 3:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 398 MB | 283 MB | 840 MB | 557 MB | 2.3 s |
| 3:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 400 MB | 278 MB | 1,405 MB | 1,128 MB | 2.0 s |
| 3:30 | Ten Minutes WAV | wav | 212 MB | no | no | 403 MB | 286 MB | 580 MB | 294 MB | 1.0 s |
| 4:00 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 405 MB | 405 MB | 760 MB | 355 MB | 1.1 s |
| 4:37 | Ten Minutes M4A | m4a | 230 MB | no | no | 413 MB | 305 MB | 1,439 MB | 1,135 MB | 1.9 s |
| 4:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 419 MB | 294 MB | 849 MB | 554 MB | 2.8 s |
| 5:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 410 MB | 293 MB | 803 MB | 510 MB | 1.8 s |
| 5:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 410 MB | 304 MB | 829 MB | 525 MB | 1.5 s |
| 5:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 413 MB | 310 MB | 1,419 MB | 1,110 MB | 1.7 s |
| 5:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 412 MB | 284 MB | 802 MB | 518 MB | 2.2 s |
| 6:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 410 MB | 293 MB | 615 MB | 322 MB | 1.0 s |
| 6:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 399 MB | 298 MB | 836 MB | 538 MB | 2.4 s |
| 6:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 411 MB | 293 MB | 846 MB | 552 MB | 1.5 s |
| 6:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 415 MB | 292 MB | 841 MB | 549 MB | 2.4 s |
| 7:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 409 MB | 293 MB | 808 MB | 515 MB | 2.2 s |
| 7:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 411 MB | 295 MB | 1,420 MB | 1,126 MB | 2.1 s |
| 7:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | yes | 412 MB | 290 MB | 855 MB | 565 MB | 1.5 s |
| 7:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 641 MB | 526 MB | 1,649 MB | 1,123 MB | 1.5 s |
| 8:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 653 MB | 304 MB | 854 MB | 551 MB | 1.4 s |
| 9:11 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 424 MB | 325 MB | 872 MB | 547 MB | 2.7 s |
| 9:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 442 MB | 316 MB | 648 MB | 332 MB | 1.0 s |
| 9:31 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 420 MB | 315 MB | 854 MB | 539 MB | 2.3 s |
| 9:45 | Ten Minutes AIFF | aiff | 212 MB | no | no | 437 MB | 313 MB | 711 MB | 398 MB | 0.9 s |
| 10:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 422 MB | 309 MB | 859 MB | 550 MB | 2.3 s |
| 10:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 437 MB | 308 MB | 831 MB | 522 MB | 2.1 s |
| 10:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 439 MB | 319 MB | 874 MB | 555 MB | 2.2 s |
| 10:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 436 MB | 307 MB | 1,446 MB | 1,140 MB | 2.0 s |
| 11:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 440 MB | 320 MB | 828 MB | 508 MB | 2.2 s |
| 11:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 439 MB | 309 MB | 1,446 MB | 1,137 MB | 3.5 s |
| 11:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 439 MB | 308 MB | 712 MB | 404 MB | 1.0 s |
| 11:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 429 MB | 312 MB | 864 MB | 552 MB | 2.4 s |
| 12:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 442 MB | 318 MB | 1,451 MB | 1,133 MB | 1.9 s |
| 12:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 442 MB | 317 MB | 858 MB | 540 MB | 2.3 s |
| 12:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 440 MB | 309 MB | 839 MB | 530 MB | 2.0 s |
| 12:59 | Ten Minutes AIFF | aiff | 212 MB | yes | no | 437 MB | 437 MB | 858 MB | 420 MB | 0.4 s |
| 13:45 | Ten Minutes M4A | m4a | — | no | no | 433 MB | 386 MB | 1,441 MB | 1,055 MB | 0.3 s |
| 13:47 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 854 MB | 312 MB | 858 MB | 546 MB | 2.4 s |
| 14:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 441 MB | 322 MB | 619 MB | 297 MB | 0.9 s |
| 14:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 431 MB | 329 MB | 861 MB | 532 MB | 2.3 s |
| 14:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 440 MB | 323 MB | 855 MB | 532 MB | 2.3 s |
| 14:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 442 MB | 320 MB | 860 MB | 539 MB | 2.1 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 8 (8) | 332 MB | 420 MB | 858 MB | 858 MB |
| flac | 6 (4) | 525 MB | 552 MB | 855 MB | — |
| m4a | 10 (10) | 1,128 MB | 1,140 MB | 1,649 MB | — |
| mp3 | 13 (13) | 540 MB | 561 MB | 861 MB | — |
| ogg | 14 (14) | 530 MB | 561 MB | 874 MB | — |
| wav | 3 (3) | 301 MB | 398 MB | 675 MB | — |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,649 MB |
| 15:00 | Stop | 850 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 4 (3 waits, longest 14.8 s). "engine: Loading "Ten Minutes M4A" waited 6.9 s for the transition to finish."; "engine: Prepare waited 1.6 s to load "Ten Minutes MP3 320" while the set needed the memory."; "engine: Loading "Ten Minutes Vorbis" waited 10.7 s for the transition to finish."; "engine: Loading "Ten Minutes M4A" waited 14.8 s for the transition to finish."

