# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 5909436), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 55 accepted, refused: 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 3 beats, too soon to load another record before it."; 12 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 5,953 samples over 900.0 s of session (largest gap between samples: 964 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 220 MB | ≤ 400 MB | met |
| 95th percentile | 328 MB | | |
| peak | 464 MB at 7:41 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 88 MB median.
Whole app (every Electron process), private bytes: median 783 MB, peak 2,144 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 220 MB | 328 MB | 464 MB |
| decode helper, while one was running or waiting (50.4% of samples) | 25 MB | 500 MB | 1,185 MB |
| whole app | 783 MB | 1,106 MB | 2,144 MB |

Helper isolation: **held**. 17 distinct helper pids over 3,103 samples, none of them the app window's (pid 50504).

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 130 MB |
| Decoder helper | 25 MB | 1,185 MB |
| GPU | 412 MB | 613 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 5,490 samples in which nothing was being decoded or prepared: renderer 259 MB (median), of which audio on the decks 134 MB (median 2 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 139 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 317 MB |
| ledger peak (every change, since the app started) | 384 MB (within the limit) |
| loads admitted | 13 |
| loads that waited | 1 (total 3.0 s, longest 3.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 10 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 3.0 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## What the renderer held at its peak

At 7:41, 464 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **317 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 147 MB |

Against the 88 MB the renderer held before the session, "everything else" is 59 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 4:37: 291 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 64 MB |
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **136 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 156 MB |

Against the 88 MB the renderer held before the session, "everything else" is 67 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

12 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 24 | flac | — | no | yes | 96 MB | 96 MB | 179 MB | 84 MB | 1.8 s | helper | 610 MB |
| 0:01 | Ten Minutes FLAC 16 | flac | — | no | no | 100 MB | 100 MB | 265 MB | 164 MB | 2.7 s | helper | 629 MB |
| 2:50 | Ten Minutes FLAC 16 | flac | — | no | no | 190 MB | 190 MB | 276 MB | 86 MB | 2.5 s | helper | 627 MB |
| 3:00 | Ten Minutes Vorbis | ogg | — | no | no | 273 MB | 200 MB | 200 MB | 0 MB | 2.1 s | helper | 611 MB |
| 3:15 | Ten Minutes MP3 320 | mp3 | — | no | no | 273 MB | 201 MB | 203 MB | 2 MB | 2.2 s | helper | 590 MB |
| 7:16 | Ten Minutes FLAC 16 | flac | — | no | no | 209 MB | 209 MB | 295 MB | 86 MB | 2.5 s | helper | 627 MB |
| 7:30 | Ten Minutes Vorbis | ogg | — | no | yes | 290 MB | 219 MB | 294 MB | 75 MB | 2.9 s | helper | 607 MB |
| 7:45 | Ten Minutes AIFF | aiff | — | no | no | 448 MB | 373 MB | 446 MB | 72 MB | 0.9 s | helper | 292 MB |
| 11:43 | Ten Minutes WAV | wav | — | no | no | 199 MB | 199 MB | 278 MB | 78 MB | 0.9 s | helper | 388 MB |
| 11:45 | Ten Minutes Opus | ogg | — | no | no | 279 MB | 203 MB | 283 MB | 80 MB | 2.5 s | helper | 567 MB |
| 12:00 | Ten Minutes WAV | wav | — | no | no | 282 MB | 210 MB | 282 MB | 72 MB | 0.9 s | helper | 287 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 278 MB | 207 MB | 289 MB | 82 MB | 2.7 s | helper | 578 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (1) | 72 MB | 72 MB | 446 MB | — | 292 MB | 292 MB |
| flac | 4 (3) | 86 MB | 164 MB | 295 MB | — | 627 MB | 629 MB |
| mp3 | 2 (2) | 2 MB | 82 MB | 289 MB | — | 578 MB | 590 MB |
| ogg | 3 (2) | 0 MB | 80 MB | 294 MB | — | 607 MB | 611 MB |
| wav | 2 (2) | 72 MB | 78 MB | 282 MB | — | 287 MB | 388 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| aiff | 1 | 212 MB | 292 MB | 516 MB | 1.38 | 2.44 | -43% | **FLAGGED** |
| flac | 3 | 230 MB | 627 MB | 713 MB | 2.72 | 3.10 | -12% | within 20% |
| mp3 | 2 | 230 MB | 578 MB | 680 MB | 2.51 | 2.95 | -15% | within 20% |
| ogg | 2 | 230 MB | 567 MB | 674 MB | 2.46 | 2.93 | -16% | within 20% |
| wav | 2 | 212 MB | 287 MB | 516 MB | 1.36 | 2.44 | -44% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 464 MB |
| 15:00 | Stop | 141 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 5a5b92478ab8… 2 × 28,800,000 at 48000 Hz | yes | 17d47463bc6e… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 56ac8bde6529… 2 × 28,800,000 at 48000 Hz | yes | 76178ccd555d… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 6e2354a078f8… 2 × 28,800,000 at 48000 Hz | yes | 4e218129388a… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | 3ab29a64c0bc… 2 × 28,800,000 at 48000 Hz | yes | 1ffca13ef726… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | dbddc3a0429a… 2 × 28,800,000 at 48000 Hz | yes | 400917d67dca… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | bf2b281c1882… 2 × 28,800,000 at 48000 Hz | yes | 98b31a62781d… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 6.3 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 3.0 s to load "Ten Minutes M4A" while the set needed the memory."

