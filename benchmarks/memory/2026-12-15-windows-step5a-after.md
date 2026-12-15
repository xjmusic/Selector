# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16, step 5a, after: MP3 through the in-house demuxer and WebCodecs, only the playable window. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 9e7e63f), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 56 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,970 samples over 900.1 s of session (largest gap between samples: 254 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 422 MB | ≤ 400 MB | **MISSED** |
| 95th percentile | 639 MB | | |
| peak | 1,567 MB at 7:33 | ≤ 700 MB | **MISSED** |
| time above 500 MB | 13.9% (125.2 s) | ≤ 1.0% | **MISSED** |

Before the session (library imported, records confirmed, nothing loaded): 87 MB median.
Whole app (every Electron process), private bytes: median 840 MB, peak 2,100 MB.

| other processes | median | peak |
|---|---|---|
| Browser | 80 MB | 139 MB |
| GPU | 296 MB | 749 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 14,684 samples in which nothing was being decoded or prepared: renderer 420 MB (median), of which audio on the decks 273 MB (median 2 decks; at most 410 MB), stretched records waiting off the decks 0 MB (at most 0 MB), and everything else 148 MB.

## Audio-memory ledger

Standard tier, limit 1,058 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 757 MB |
| ledger peak (every change, since the app started) | 771 MB (within the limit) |
| loads admitted | 57 |
| loads that waited | 2 (total 16.9 s, longest 14.7 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 29 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:33, 1,567 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 144 MB |
| Prepare audition: decoding now (its memory is in the rest below) |  | 0 MB |
| **Audio the app holds (sum of the above)** | | **276 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 1,291 MB |

Against the 87 MB the renderer held before the session, "everything else" is 1,204 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 9:00: 857 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 132 MB |
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 144 MB |
| Preparing (stretching, wav) | Ten Minutes WAV (WAV 16/44.1) | 212 MB |
| **Audio the app holds (sum of the above)** | | **487 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 370 MB |

Against the 87 MB the renderer held before the session, "everything else" is 283 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

56 preparations ran (5 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took |
|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Vorbis | ogg | 230 MB | no | yes | 94 MB | 94 MB | 764 MB | 670 MB | 2.3 s |
| 0:02 | Ten Minutes M4A | m4a | 230 MB | no | no | 365 MB | 253 MB | 1,393 MB | 1,141 MB | 1.8 s |
| 0:15 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 400 MB | 279 MB | 541 MB | 262 MB | 1.4 s |
| 0:30 | Ten Minutes WAV | wav | 212 MB | no | no | 390 MB | 274 MB | 578 MB | 304 MB | 0.9 s |
| 0:45 | Ten Minutes MP3 320 | mp3 | 131 MB | no | no | 394 MB | 282 MB | 540 MB | 258 MB | 1.7 s |
| 1:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 389 MB | 288 MB | 856 MB | 568 MB | 1.6 s |
| 1:15 | Ten Minutes AIFF | aiff | 212 MB | no | no | 402 MB | 288 MB | 670 MB | 382 MB | 0.7 s |
| 1:30 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 391 MB | 311 MB | 841 MB | 530 MB | 1.1 s |
| 1:45 | Ten Minutes Opus | ogg | 230 MB | no | no | 400 MB | 274 MB | 794 MB | 520 MB | 1.9 s |
| 2:00 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 398 MB | 272 MB | 539 MB | 267 MB | 1.8 s |
| 2:15 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 394 MB | 284 MB | 830 MB | 547 MB | 1.5 s |
| 2:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 402 MB | 277 MB | 797 MB | 520 MB | 1.9 s |
| 2:45 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 401 MB | 348 MB | 538 MB | 190 MB | 1.8 s |
| 3:00 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 391 MB | 292 MB | 855 MB | 564 MB | 1.9 s |
| 3:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 404 MB | 273 MB | 1,408 MB | 1,134 MB | 1.7 s |
| 3:30 | Ten Minutes AIFF | aiff | 212 MB | no | no | 408 MB | 282 MB | 680 MB | 399 MB | 0.9 s |
| 3:51 | Ten Minutes WAV | wav | 212 MB | yes | no | 396 MB | 396 MB | 815 MB | 420 MB | 1.0 s |
| 4:00 | Ten Minutes MP3 V0 | mp3 | 133 MB | yes | no | 532 MB | 423 MB | 685 MB | 262 MB | 1.6 s |
| 4:30 | Ten Minutes Opus | ogg | — | no | no | 404 MB | 306 MB | 423 MB | 117 MB | 0.4 s |
| 4:32 | Ten Minutes MP3 320 | mp3 | 131 MB | no | no | 787 MB | 306 MB | 558 MB | 252 MB | 1.7 s |
| 4:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 401 MB | 296 MB | 1,423 MB | 1,127 MB | 1.8 s |
| 5:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 420 MB | 316 MB | 857 MB | 541 MB | 1.4 s |
| 5:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 411 MB | 303 MB | 863 MB | 561 MB | 2.0 s |
| 5:30 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 412 MB | 283 MB | 554 MB | 271 MB | 1.4 s |
| 5:45 | Ten Minutes WAV | wav | 212 MB | no | no | 410 MB | 294 MB | 618 MB | 325 MB | 0.8 s |
| 6:00 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 405 MB | 289 MB | 554 MB | 264 MB | 1.4 s |
| 6:15 | Ten Minutes M4A | m4a | 230 MB | no | no | 404 MB | 296 MB | 1,422 MB | 1,125 MB | 1.7 s |
| 6:30 | Ten Minutes Opus | ogg | 230 MB | no | no | 412 MB | 287 MB | 802 MB | 515 MB | 1.8 s |
| 6:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 411 MB | 301 MB | 864 MB | 563 MB | 1.9 s |
| 7:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 415 MB | 300 MB | 1,419 MB | 1,120 MB | 1.7 s |
| 7:16 | Ten Minutes WAV | wav | 212 MB | no | no | 412 MB | 301 MB | 586 MB | 285 MB | 1.0 s |
| 7:30 | Ten Minutes Opus | ogg | 230 MB | no | yes | 407 MB | 299 MB | 940 MB | 641 MB | 2.2 s |
| 7:45 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 639 MB | 520 MB | 776 MB | 256 MB | 1.4 s |
| 8:00 | Ten Minutes Opus | ogg | 230 MB | no | no | 643 MB | 304 MB | 815 MB | 512 MB | 2.0 s |
| 8:45 | Ten Minutes MP3 320 | mp3 | 131 MB | yes | no | 430 MB | 430 MB | 707 MB | 278 MB | 1.3 s |
| 9:00 | Ten Minutes WAV | wav | 212 MB | yes | no | 571 MB | 468 MB | 857 MB | 389 MB | 1.1 s |
| 9:15 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 439 MB | 325 MB | 586 MB | 261 MB | 1.5 s |
| 9:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 435 MB | 326 MB | 1,443 MB | 1,118 MB | 1.7 s |
| 9:46 | Ten Minutes MP3 320 | mp3 | 131 MB | no | no | 436 MB | 311 MB | 564 MB | 252 MB | 1.6 s |
| 10:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 422 MB | 308 MB | 877 MB | 569 MB | 1.5 s |
| 10:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 438 MB | 311 MB | 883 MB | 572 MB | 1.9 s |
| 10:30 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 439 MB | 385 MB | 574 MB | 189 MB | 1.4 s |
| 10:45 | Ten Minutes WAV | wav | 212 MB | no | no | 428 MB | 308 MB | 643 MB | 335 MB | 0.9 s |
| 11:00 | Ten Minutes M4A | m4a | 230 MB | no | no | 429 MB | 318 MB | 1,447 MB | 1,129 MB | 1.8 s |
| 11:15 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 438 MB | 327 MB | 884 MB | 557 MB | 2.0 s |
| 11:30 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 434 MB | 305 MB | 586 MB | 282 MB | 1.6 s |
| 11:45 | Ten Minutes FLAC 16 | flac | 230 MB | no | no | 426 MB | 321 MB | 887 MB | 566 MB | 1.9 s |
| 12:00 | Ten Minutes FLAC 24 | flac | 230 MB | no | no | 444 MB | 316 MB | 879 MB | 563 MB | 1.4 s |
| 12:15 | Ten Minutes MP3 320 | mp3 | 131 MB | no | no | 438 MB | 318 MB | 574 MB | 255 MB | 1.4 s |
| 13:15 | Ten Minutes MP3 V0 | mp3 | 133 MB | yes | no | 423 MB | 423 MB | 709 MB | 286 MB | 1.6 s |
| 13:30 | Ten Minutes WAV | wav | 212 MB | no | no | 421 MB | 307 MB | 601 MB | 295 MB | 0.9 s |
| 13:45 | Ten Minutes M4A | m4a | 230 MB | no | no | 417 MB | 312 MB | 1,433 MB | 1,122 MB | 1.7 s |
| 14:00 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 422 MB | 296 MB | 563 MB | 268 MB | 1.8 s |
| 14:15 | Ten Minutes WAV | wav | 212 MB | no | no | 415 MB | 312 MB | 701 MB | 389 MB | 1.7 s |
| 14:30 | Ten Minutes M4A | m4a | 230 MB | no | no | 419 MB | 310 MB | 1,435 MB | 1,126 MB | 1.9 s |
| 14:45 | Ten Minutes MP3 V0 | mp3 | 133 MB | no | no | 422 MB | 300 MB | 565 MB | 265 MB | 2.6 s |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend |
|---|---|---|---|---|---|
| aiff | 2 (2) | 382 MB | 399 MB | 680 MB | — |
| flac | 12 (12) | 563 MB | 572 MB | 887 MB | — |
| m4a | 9 (9) | 1,126 MB | 1,141 MB | 1,447 MB | — |
| mp3 | 18 (18) | 262 MB | 286 MB | 776 MB | 709 MB |
| ogg | 7 (5) | 515 MB | 520 MB | 940 MB | — |
| wav | 8 (8) | 325 MB | 420 MB | 857 MB | 857 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 1,567 MB |
| 15:00 | Stop | 860 MB |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Audio-memory lines in the session log: 2 (1 waits, longest 14.7 s). "engine: Loading "Ten Minutes Opus" waited 14.7 s for the transition to finish."; "engine: Prepare waited 2.1 s to load "Ten Minutes M4A" while the set needed the memory."

