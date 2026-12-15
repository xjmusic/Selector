# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 972c1af), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 53 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,973 samples over 900.9 s of session (largest gap between samples: 244 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 420 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 655 MB | | |
| peak | 1,416 MB at 3:31 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 10.8% (97.3 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 920 MB, peak 1,894 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 80 MB | 146 MB |
| GPU | 369 MB | 814 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 13,457 samples in which nothing was being decoded or prepared: renderer 420 MB (median), of which audio on the decks 275 MB (median 2 decks; at most 410 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 141 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 940 MB |
| ledger peak (every change, since the app started) | 940 MB (within the limit) |
| loads admitted | 54 |
| loads that waited | 4 (total 25.6 s, longest 14.2 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 43 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 3:31, 1,416 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 129 MB |
| Preparing (decoding, m4a) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 21 MB |
| **Audio the app holds (sum of the above)** | | **149 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,266 MB |

Against the 82 MB the renderer held before the session, "everything else" is 1,185 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 8:17: 742 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 144 MB |
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| Preparing (decoding, wav) | Ten Minutes WAV (WAV 16/44.1) | 106 MB |
| **Audio the app holds (sum of the above)** | | **381 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 360 MB |

Against the 82 MB the renderer held before the session, "everything else" is 279 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

53 preparations ran (8 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | yes | 92 MB | 92 MB | 673 MB | 582 MB | 1.5 s |
| 0:01 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 360 MB | 239 MB | 839 MB | 600 MB | 2.1 s |
| 0:16 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 403 MB | 292 MB | 827 MB | 535 MB | 2.1 s |
| 0:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 400 MB | 274 MB | 800 MB | 526 MB | 1.8 s |
| 0:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 397 MB | 270 MB | 1,401 MB | 1,131 MB | 1.8 s |
| 1:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 394 MB | 268 MB | 830 MB | 562 MB | 2.3 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 395 MB | 286 MB | 603 MB | 317 MB | 0.9 s |
| 1:30 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 390 MB | 280 MB | 823 MB | 542 MB | 2.4 s |
| 1:45 | Ten Minutes WAV | wav | 212 MB | no | no | 398 MB | 293 MB | 671 MB | 377 MB | 0.9 s |
| 2:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 394 MB | 273 MB | 857 MB | 584 MB | 1.9 s |
| 2:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 409 MB | 283 MB | 829 MB | 546 MB | 2.2 s |
| 2:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 397 MB | 274 MB | 674 MB | 399 MB | 0.9 s |
| 2:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 392 MB | 307 MB | 1,412 MB | 1,105 MB | 1.8 s |
| 3:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 398 MB | 272 MB | 823 MB | 551 MB | 2.3 s |
| 3:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 395 MB | 281 MB | 853 MB | 572 MB | 2.0 s |
| 3:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 409 MB | 294 MB | 1,416 MB | 1,121 MB | 1.6 s |
| 4:37 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 408 MB | 291 MB | 842 MB | 551 MB | 2.5 s |
| 4:45 | Ten Minutes WAV | wav | 212 MB | no | no | 431 MB | 321 MB | 709 MB | 388 MB | 0.9 s |
| 5:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 412 MB | 292 MB | 693 MB | 401 MB | 0.9 s |
| 5:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 411 MB | 294 MB | 810 MB | 517 MB | 2.1 s |
| 5:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 417 MB | 303 MB | 846 MB | 543 MB | 2.5 s |
| 5:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 420 MB | 296 MB | 872 MB | 576 MB | 2.3 s |
| 6:00 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 420 MB | 294 MB | 842 MB | 547 MB | 2.5 s |
| 6:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 413 MB | 289 MB | 815 MB | 526 MB | 2.0 s |
| 6:30 | Ten Minutes WAV | wav | 212 MB | no | no | 416 MB | 295 MB | 595 MB | 299 MB | 0.9 s |
| 6:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 415 MB | 312 MB | 873 MB | 561 MB | 2.0 s |
| 7:00 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 420 MB | 295 MB | 856 MB | 560 MB | 2.2 s |
| 7:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 415 MB | 302 MB | 841 MB | 539 MB | 2.4 s |
| 7:30 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 419 MB | 301 MB | 865 MB | 564 MB | 2.3 s |
| 7:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 643 MB | 529 MB | 1,048 MB | 519 MB | 1.8 s |
| 8:00 | Ten Minutes AIFF | aiff | 212 MB | no | no | 660 MB | 660 MB | 673 MB | 13 MB | 0.8 s |
| 8:17 | Ten Minutes WAV | wav | 212 MB | yes | no | 418 MB | 418 MB | 742 MB | 324 MB | 0.8 s |
| 9:02 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 415 MB | 293 MB | 850 MB | 557 MB | 2.2 s |
| 9:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 413 MB | 303 MB | 846 MB | 542 MB | 2.0 s |
| 9:30 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 420 MB | 316 MB | 868 MB | 552 MB | 1.7 s |
| 9:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 423 MB | 305 MB | 841 MB | 536 MB | 2.1 s |
| 10:00 | Ten Minutes WAV | wav | 212 MB | no | no | 410 MB | 295 MB | 590 MB | 295 MB | 0.9 s |
| 10:15 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 408 MB | 294 MB | 843 MB | 549 MB | 2.0 s |
| 10:30 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 415 MB | 303 MB | 842 MB | 538 MB | 2.2 s |
| 10:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 411 MB | 296 MB | 838 MB | 542 MB | 2.6 s |
| 11:00 | Ten Minutes WAV | wav | 212 MB | no | no | 420 MB | 301 MB | 691 MB | 390 MB | 1.0 s |
| 11:15 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 409 MB | 297 MB | 838 MB | 541 MB | 2.3 s |
| 11:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 417 MB | 291 MB | 853 MB | 562 MB | 2.2 s |
| 11:45 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 420 MB | 301 MB | 842 MB | 541 MB | 2.3 s |
| 12:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 421 MB | 311 MB | 873 MB | 563 MB | 2.1 s |
| 12:15 | Ten Minutes MP3 320 | mp3 | 230 MB | no | no | 426 MB | 307 MB | 846 MB | 539 MB | 2.1 s |
| 13:29 | Ten Minutes Opus | ogg | — | no | no | 422 MB | 310 MB | 513 MB | 203 MB | 1.0 s |
| 13:31 | Ten Minutes WAV | wav | 212 MB | no | no | 828 MB | 304 MB | 636 MB | 332 MB | 0.8 s |
| 13:45 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 425 MB | 312 MB | 871 MB | 558 MB | 2.0 s |
| 14:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 432 MB | 306 MB | 882 MB | 576 MB | 1.8 s |
| 14:15 | Ten Minutes Opus | ogg | 230 MB | no | no | 432 MB | 304 MB | 823 MB | 520 MB | 2.0 s |
| 14:30 | Ten Minutes Vorbis | ogg | 230 MB | no | no | 433 MB | 303 MB | 862 MB | 559 MB | 2.7 s |
| 14:45 | Ten Minutes MP3 V0 | mp3 | 230 MB | no | no | 434 MB | 308 MB | 846 MB | 537 MB | 2.5 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 4 (4) | 317 MB | 401 MB | 693 MB | — |
| flac | 9 (8) | 572 MB | 600 MB | 882 MB | — |
| m4a | 3 (3) | 1,121 MB | 1,131 MB | 1,416 MB | — |
| mp3 | 16 (16) | 541 MB | 551 MB | 846 MB | — |
| ogg | 14 (13) | 549 MB | 562 MB | 1,048 MB | — |
| wav | 7 (7) | 332 MB | 390 MB | 742 MB | 742 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,048 MB |
| 15:01 | Stop | 829 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 4 (3 waits, longest 14.2 s). "engine: Loading "Ten Minutes MP3 V0" waited 7.0 s for the transition to finish."; "engine: Prepare waited 2.4 s to load "Ten Minutes MP3 V0" while the set needed the memory."; "engine: Loading "Ten Minutes Vorbis" waited 2.0 s for the transition to finish."; "engine: Loading "Ten Minutes Opus" waited 14.2 s for the transition to finish."

