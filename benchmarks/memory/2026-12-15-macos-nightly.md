# Renderer memory, macos, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 69452a3), Electron 45.7.0, built app run hidden
- **Machine:** Apple M1 (Virtual) (3 threads), 7 GiB RAM, darwin 25.6.0
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Cue output:** "Data Source Item 0 (Virtual)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private footprint, 17,932 samples over 900.1 s of session (largest gap between samples: 1148 ms); 1 samples without the private footprint were left out.

| | measured | target (#16) | |
|---|---|---|---|
| median | 294 MB | ≤ 400 MB | met |
| 95th percentile | 376 MB | | |
| peak | 566 MB at 8:07 | ≤ 700 MB | met |
| time above 500 MB | 0.2% (1.9 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 95 MB median.
Whole app (every Electron process), private footprint: median 1,776 MB, peak 3,100 MB.

App renderer, decode helper and whole app side by side (private footprint; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 294 MB | 376 MB | 566 MB |
| decode helper, while one was running or waiting (41.6% of samples) | 88 MB | 680 MB | 1,483 MB |
| whole app | 1,776 MB | 2,232 MB | 3,100 MB |

Helper isolation: **held**. 21 distinct helper pids over 7,625 samples, none of them the app window's (pid 14976).

| other processes | median | peak |
|---|---|---|
| Browser | 253 MB | 268 MB |
| Decoder helper | 88 MB | 1,483 MB |
| GPU | 117 MB | 141 MB |
| Utility: audio.mojom.AudioService | 43 MB | 43 MB |
| Utility: network.mojom.NetworkService | 45 MB | 45 MB |
| Utility: video_capture.mojom.VideoCaptureService | 51 MB | 52 MB |

## Steady state

Over the 17,006 samples in which nothing was being decoded or prepared: renderer 294 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 202 MB.

## Audio-memory ledger

Low tier, limit 405 MB (7 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 385 MB |
| ledger peak (every change, since the app started) | 385 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 1.8 s, longest 1.8 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 12 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 8:07, 566 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **139 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 427 MB |

Against the 95 MB the renderer held before the session, "everything else" is 333 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:18: 393 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 249 MB |

Against the 95 MB the renderer held before the session, "everything else" is 155 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 16 | flac | — | no | yes | 97 MB | 97 MB | 187 MB | 90 MB | 2.5 s | helper | 914 MB |
| 0:02 | Ten Minutes MP3 320 | mp3 | — | no | no | 107 MB | 107 MB | 279 MB | 173 MB | 3.5 s | helper | 945 MB |
| 2:51 | Ten Minutes Vorbis | ogg | — | no | no | 227 MB | 214 MB | 302 MB | 88 MB | 4.0 s | helper | 988 MB |
| 3:00 | Ten Minutes AIFF | aiff | — | no | no | 287 MB | 216 MB | 293 MB | 77 MB | 1.1 s | helper | 475 MB |
| 3:15 | Ten Minutes M4A | m4a | — | no | no | 301 MB | 222 MB | 313 MB | 91 MB | 4.2 s | helper | 1,483 MB |
| 3:30 | Ten Minutes AIFF | aiff | — | no | no | 317 MB | 317 MB | 317 MB | 0 MB | 1.7 s | helper | 391 MB |
| 7:19 | Ten Minutes MP3 320 | mp3 | — | no | no | 277 MB | 257 MB | 336 MB | 79 MB | 3.6 s | helper | 940 MB |
| 7:30 | Ten Minutes FLAC 24 | flac | — | no | yes | 333 MB | 263 MB | 337 MB | 73 MB | 1.8 s | helper | 919 MB |
| 7:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 447 MB | 376 MB | 451 MB | 75 MB | 3.2 s | helper | 847 MB |
| 8:00 | Ten Minutes Opus | ogg | — | no | no | 456 MB | 388 MB | 539 MB | 152 MB | 4.6 s | helper | 823 MB |
| 11:49 | Ten Minutes MP3 V0 | mp3 | — | no | no | 288 MB | 288 MB | 369 MB | 81 MB | 3.8 s | helper | 952 MB |
| 12:00 | Ten Minutes WAV | wav | — | no | no | 365 MB | 295 MB | 368 MB | 73 MB | 1.3 s | helper | 370 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 365 MB | 293 MB | 369 MB | 76 MB | 3.2 s | helper | 847 MB |
| 12:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 367 MB | 286 MB | 372 MB | 85 MB | 4.0 s | helper | 846 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 0 MB | 77 MB | 317 MB | — | 391 MB | 475 MB |
| flac | 2 (0) | — | — | 337 MB | — | 914 MB | 919 MB |
| m4a | 1 (1) | 91 MB | 91 MB | 313 MB | — | 1,483 MB | 1,483 MB |
| mp3 | 6 (6) | 79 MB | 173 MB | 451 MB | — | 847 MB | 952 MB |
| ogg | 2 (2) | 88 MB | 152 MB | 539 MB | — | 823 MB | 988 MB |
| wav | 1 (1) | 73 MB | 73 MB | 368 MB | — | 370 MB | 370 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 498 MB |
| 15:00 | Stop | 294 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 982d184baa1c… 2 × 28,800,000 at 48000 Hz | yes | 6d6b62d2aa3f… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 283dc74a73df… 2 × 28,800,000 at 48000 Hz | yes | 85a2a4f56198… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | f2e2c415b346… 2 × 28,800,000 at 48000 Hz | yes | e16830e3edaf… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | b7ae1b7a086f… 2 × 28,800,000 at 48000 Hz | yes | 02d909369074… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | 0201c96c85d6… 2 × 28,800,000 at 48000 Hz | yes | d1c1ba545b92… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | 1b00640a1643… 2 × 28,800,000 at 48000 Hz | yes | a78e8382b6ca… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 5.3 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 1.8 s to load "Ten Minutes M4A" while the set needed the memory."

